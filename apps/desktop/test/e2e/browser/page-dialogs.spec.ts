import { expect, test, type Page } from '@playwright/test';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { fixture, evaluatePage, captureNativeMenus, chooseNativeMenu } from '../../support/browser/browser-fixture';
import { openApplicationMenu } from '../../support/electron/application-menu';
import type { TestApplication } from '../../support/electron/electron-app';

const html = (res: ServerResponse, text: string) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(text); return true; };
/** Run a script in the frame of a page whose address starts with `frame`. */
async function evaluateFrame<T>(app: TestApplication, top: string, frame: string, script: string): Promise<T> {
  return app.evaluate(async ({ webContents }, { top, frame, script }) => {
    const page = webContents.getAllWebContents().find(wc => wc.getURL().startsWith(top) && wc.getType() !== 'backgroundPage');
    const target = page?.mainFrame.framesInSubtree.find(item => item !== page.mainFrame && item.url.startsWith(frame));
    if (!target) throw Error('Frame not found');
    return target.executeJavaScript(script, true) as Promise<T>;
  }, { top, frame, script });
}
/** Record what the application asks in a message box, and answer with `globalThis.boxAnswer`. */
async function captureMessageBoxes(app: TestApplication) {
  await app.evaluate(({ dialog }) => {
    const state = globalThis as { boxes?: Array<{ message: string; detail?: string; buttons?: string[] }>; boxAnswer?: number };
    state.boxes = []; state.boxAnswer = 0;
    dialog.showMessageBox = (async (_owner: unknown, options: Electron.MessageBoxOptions) => {
      state.boxes!.push({ message: options.message, detail: options.detail, buttons: options.buttons });
      return { response: state.boxAnswer!, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  return {
    answer: (response: number) => app.evaluate((_electron, response) => { (globalThis as { boxAnswer?: number }).boxAnswer = response; }, response),
    asked: () => app.evaluate(() => (globalThis as { boxes?: Array<{ message: string; detail?: string; buttons?: string[] }> }).boxes!),
  };
}

test('a page’s alert, confirm and prompt wait in its tab for the user’s answer', async () => {
  test.setTimeout(120_000);
  const respond = (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/dialogs') return html(res, `<!doctype html><title>Dialog page</title><h1>Dialogs</h1>
      <iframe id="same" src="/dialog-frame"></iframe><iframe id="other" src="http://localhost:${req.socket.localPort}/dialog-frame"></iframe>`);
    if (req.url === '/dialog-frame') return html(res, '<!doctype html><title>Frame</title><p>frame</p>');
    return false;
  };
  const f = await fixture(false, undefined, { respond });
  try {
    // A test driver dismisses a page's dialog by itself unless something listens for it; here the application answers.
    f.app.context().on('dialog', () => {});
    const url = `${f.origin}/dialogs`, host = new URL(f.origin).host;
    await f.page.evaluate(url => window.marktex.openLink(url), url);
    const tab = f.page.getByRole('tab', { name: /Dialog page/ });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => evaluatePage(f.app, url, 'document.readyState')).toBe('complete');
    const run = <T>(script: string) => evaluatePage<T>(f.app, url, script);
    // The element carries its kind only while a question is open.
    const dialog = f.page.locator('dialog[data-page-dialog]');
    const heading = dialog.getByRole('heading'), mute = dialog.getByRole('checkbox', { name: 'Don’t let this page show more dialogs' });

    // prompt(): the site is named, the default answer is selected, and the page's script receives what was typed.
    const name = run<string | null>('prompt("Your name?", "Ada")');
    await expect(dialog).toHaveAttribute('data-page-dialog', 'prompt');
    await expect(heading).toHaveText(`${host} says`);
    await expect(dialog.locator('.message')).toHaveText('Your name?');
    const field = dialog.getByRole('textbox', { name: 'Answer' });
    await expect(field).toHaveValue('Ada'); await expect(field).toBeFocused();
    // The first dialog of a document cannot be used to silence it.
    await expect(mute).toHaveCount(0);
    // The page stays in view behind the question, as a picture: its script is waiting.
    await expect(f.page.locator('[data-browser-frozen="true"]')).toHaveCount(1);
    await f.page.keyboard.type('한글 이름'); await f.page.keyboard.press('Enter');
    expect(await name).toBe('한글 이름');
    await expect(dialog).toHaveCount(0);

    // confirm(): Cancel and Escape answer false, OK answers true.
    const refused = run<boolean>('confirm("Delete the draft?")');
    await expect(dialog).toHaveAttribute('data-page-dialog', 'confirm');
    await expect(dialog.locator('.message')).toHaveText('Delete the draft?');
    await expect(mute).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await refused).toBe(false);
    const escaped = run<boolean>('confirm("Second question")');
    await expect(dialog.locator('.message')).toHaveText('Second question');
    await f.page.keyboard.press('Escape');
    expect(await escaped).toBe(false);
    const agreed = run<boolean>('confirm("Third question")');
    await expect(dialog.locator('.message')).toHaveText('Third question');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    expect(await agreed).toBe(true);
    const cancelled = run<string | null>('prompt("Skip?")');
    await expect(dialog).toHaveAttribute('data-page-dialog', 'prompt');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await cancelled).toBeNull();

    // alert(): one button, and the script continues after it.
    const alerted = run<string>('(alert("Saved"), "continued")');
    await expect(dialog).toHaveAttribute('data-page-dialog', 'alert');
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    expect(await alerted).toBe('continued');

    // A frame of the page's own site asks under its own name; a frame of another site cannot stop the page.
    const framed = evaluateFrame<boolean>(f.app, url, `${f.origin}/dialog-frame`, 'confirm("From the frame")');
    await expect(heading).toHaveText(`An embedded page at ${host} says`);
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    expect(await framed).toBe(true);
    expect(await evaluateFrame(f.app, url, 'http://localhost', '[confirm("Other site"), prompt("Other site", "x"), (alert("Other site"), "ran")]')).toEqual([false, null, 'ran']);
    await expect(dialog).toHaveCount(0);

    // A tab in the background does not interrupt: its question is asked when the tab is shown.
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/second`);
    await expect(f.page.getByRole('tab', { name: /Second page/ })).toHaveAttribute('aria-selected', 'true');
    const waiting = run<boolean>('new Promise(resolve => setTimeout(() => resolve(confirm("While you were away")), 0))');
    await f.page.waitForTimeout(700);
    await expect(dialog).toHaveCount(0);
    await tab.click();
    await expect(dialog.locator('.message')).toHaveText('While you were away');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    expect(await waiting).toBe(true);
    // The answer returns the keyboard to the page.
    await expect.poll(() => run('document.hasFocus()')).toBe(true);

    // "Don't let this page show more dialogs" holds until the page's next document.
    const last = run<boolean>('confirm("Again?")');
    await expect(dialog.locator('.message')).toHaveText('Again?');
    await mute.check(); await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    expect(await last).toBe(true);
    expect(await run('[confirm("Muted"), prompt("Muted", "x"), (alert("Muted"), "ran")]')).toEqual([false, null, 'ran']);
    await expect(dialog).toHaveCount(0);
    await run('window.stale = true; location.reload(); true');
    await expect.poll(() => run('document.readyState === "complete" && !window.stale')).toBe(true);
    const fresh = run<boolean>('confirm("New document")');
    await expect(dialog.locator('.message')).toHaveText('New document');
    await expect(mute).toHaveCount(0);

    // Leaving the page answers its open question as dismissed, and the question goes away.
    await f.app.evaluate(({ webContents }, { from, to }) => { void webContents.getAllWebContents().find(wc => wc.getURL() === from)!.loadURL(to); }, { from: url, to: `${f.origin}/first` });
    expect(await fresh).toBe(false);
    await expect(dialog).toHaveCount(0);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a page reads "prompt" for a permission the user has not answered, and the answer when it is given', async () => {
  test.setTimeout(90_000);
  const f = await fixture(false);
  try {
    await captureNativeMenus(f.app);
    const url = `${f.origin}/first`;
    await f.page.evaluate(url => window.marktex.openLink(url), url);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toBeVisible();
    await expect.poll(() => evaluatePage(f.app, url, 'document.readyState')).toBe('complete');
    const run = <T>(script: string) => evaluatePage<T>(f.app, url, script);
    const states = (names: string[]) => run<Record<string, string>>(`Promise.all(${JSON.stringify(names)}.map(name => navigator.permissions.query({ name }).then(status => [name, status.state], () => [name, 'unsupported']))).then(Object.fromEntries)`);
    // Before any answer a site sees what it sees in Chrome, and so goes on to ask.
    expect(await states(['geolocation', 'notifications', 'camera', 'microphone', 'clipboard-read', 'midi']))
      .toEqual({ geolocation: 'prompt', notifications: 'prompt', camera: 'prompt', microphone: 'prompt', 'clipboard-read': 'prompt', midi: 'prompt' });
    expect(await run('Notification.permission')).toBe('default');
    // What Chrome allows without a question is allowed, while the page is in view.
    expect(await run('navigator.wakeLock.request("screen").then(lock => lock.release().then(() => "held"), error => error.name)')).toBe('held');
    expect(await run('navigator.storage.persist()')).toBe(true);
    expect((await states(['screen-wake-lock', 'persistent-storage']))).toEqual({ 'screen-wake-lock': 'granted', 'persistent-storage': 'granted' });

    // The page watches a permission; the user's answer reaches it as a change.
    await run(`navigator.permissions.query({ name: 'notifications' }).then(status => { window.watched = status; window.changes = []; status.onchange = () => window.changes.push(status.state); }); true`);
    await run('Notification.requestPermission().then(result => { window.asked = result; }); true');
    await f.page.getByRole('button', { name: 'Review permissions: Notifications', exact: true }).click();
    await chooseNativeMenu(f.app, [`Notifications · ${f.origin}`, 'Deny']);
    await expect.poll(() => run('window.asked')).toBe('denied');
    await expect.poll(() => run('window.changes')).toEqual(['denied']);
    expect(await run('[window.watched.state, Notification.permission]')).toEqual(['denied', 'denied']);
    expect((await states(['notifications', 'geolocation'])).notifications).toBe('denied');

    // A fixed position: no location service is consulted.
    await f.app.evaluate(async ({ webContents }, url) => {
      const page = webContents.getAllWebContents().find(wc => wc.getURL() === url)!;
      page.debugger.attach('1.3');
      await page.debugger.sendCommand('Emulation.setGeolocationOverride', { latitude: 37.5, longitude: 127, accuracy: 10 });
    }, url);
    await run('navigator.geolocation.getCurrentPosition(() => { window.located = "position"; }, error => { window.located = "error " + error.code; }, { timeout: 1500 }); true');
    await f.page.getByRole('button', { name: 'Review permissions: Location', exact: true }).click();
    await chooseNativeMenu(f.app, [`Location · ${f.origin}`, 'Allow for This Page']);
    await expect.poll(() => states(['geolocation']).then(result => result.geolocation)).toBe('granted');
    // The other permissions are still unanswered.
    expect((await states(['camera'])).camera).toBe('prompt');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('Print and View Source reach the page first, then the application; a submitted form is not sent again without asking', async () => {
  test.setTimeout(120_000);
  let posts = 0;
  const respond = (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/form') return html(res, '<!doctype html><title>Form page</title><form method="post" action="/post"><input name="a" value="1"><button id="send">Send</button></form>');
    if (req.url === '/post') { if (req.method === 'POST') posts++; return html(res, `<!doctype html><title>Posted ${posts}</title><h1 id="result">${req.method} ${posts}</h1>`); }
    if (req.url === '/editor') return html(res, `<!doctype html><title>Online editor</title><h1>Editor</h1>
      <script>window.own = []; addEventListener('keydown', event => { if (event.ctrlKey && ['p', 'u'].includes(event.key)) { event.preventDefault(); window.own.push(event.key); } });</script>`);
    return false;
  };
  const f = await fixture(false, undefined, { respond });
  try {
    const boxes = await captureMessageBoxes(f.app);
    const first = `${f.origin}/first`;
    await f.page.evaluate(url => window.marktex.openLink(url), first);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => evaluatePage(f.app, first, 'document.readyState')).toBe('complete');
    // The system's print dialog is not opened by this test: count the requests for it instead.
    const watchPrinting = (start: string) => f.app.evaluate(({ webContents }, start) => {
      const state = globalThis as { printed?: number };
      state.printed ??= 0;
      const wc = webContents.getAllWebContents().find(item => item.getURL().startsWith(start) && item.getType() !== 'backgroundPage')!;
      wc.print = (() => { state.printed!++; }) as typeof wc.print;
    }, start);
    const printed = () => f.app.evaluate(() => (globalThis as { printed?: number }).printed ?? 0);
    const press = (start: string, key: string) => f.app.evaluate(({ webContents }, { start, key }) => {
      const wc = webContents.getAllWebContents().find(item => item.getURL().startsWith(start) && item.getType() !== 'backgroundPage')!;
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: ['control'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: ['control'] });
    }, { start, key });
    await watchPrinting(first);
    await press(first, 'p');
    await expect.poll(printed).toBe(1);
    // File > Print Web Page… is the same command for a pointer.
    await openApplicationMenu(f.page, 'File');
    const row = (layer: Page) => layer.locator('[data-menu-item-id="menu-print-web"]');
    const layers = () => [f.page, ...f.app.windows().filter(layer => layer.url().includes('menu-overlay=1'))];
    await expect.poll(async () => (await Promise.all(layers().map(layer => row(layer).isVisible().catch(() => false)))).includes(true)).toBe(true);
    for (const layer of layers()) if (await row(layer).isVisible().catch(() => false)) { await expect(row(layer)).toContainText('Print Web Page…'); await row(layer).click(); break; }
    await expect.poll(printed).toBe(2);

    // Ctrl+U opens the page's source beside it, under the address Chrome uses.
    await press(first, 'u');
    const address = f.page.getByRole('textbox', { name: 'Address or file path', exact: true });
    await expect(address).toHaveValue(`view-source:${first}`);
    await expect.poll(() => f.app.evaluate(({ webContents }, first) => webContents.getAllWebContents().some(wc => wc.getURL() === `view-source:${first}`), first)).toBe(true);
    await expect.poll(() => f.app.evaluate(({ webContents }, first) => webContents.getAllWebContents().find(wc => wc.getURL() === `view-source:${first}`)!
      .executeJavaScript('document.body.innerText.includes("<title>Research page</title>")'), first)).toBe(true);
    // The source is typed the same way, and a typed address without a scheme is completed.
    await address.fill(`view-source:${new URL(f.origin).host}/second`); await address.press('Enter');
    await expect(address).toHaveValue(`view-source:${f.origin}/second`);
    await f.page.locator('.document-tab[aria-selected="true"]').getByTitle('Close tab', { exact: true }).click();
    await expect(address).toHaveValue(first);

    // An online editor that prints its own document keeps the keys.
    const editor = `${f.origin}/editor`;
    await address.fill(editor); await address.press('Enter');
    await expect(f.page.getByRole('tab', { name: /Online editor/ })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => evaluatePage(f.app, editor, 'document.readyState')).toBe('complete');
    await watchPrinting(editor);
    await press(editor, 'p'); await press(editor, 'u');
    await expect.poll(() => evaluatePage(f.app, editor, 'window.own')).toEqual(['p', 'u']);
    await f.page.waitForTimeout(500);
    expect(await printed()).toBe(2);
    await expect(address).toHaveValue(editor);

    // The answer to a submitted form: reloading it would send the form again.
    await address.fill(`${f.origin}/form`); await address.press('Enter');
    await expect(f.page.getByRole('tab', { name: /Form page/ })).toHaveAttribute('aria-selected', 'true');
    await evaluatePage(f.app, `${f.origin}/form`, 'document.getElementById("send").click(); true');
    await expect(f.page.getByRole('tab', { name: 'Posted 1' })).toHaveAttribute('aria-selected', 'true');
    expect(posts).toBe(1);
    const reload = f.page.locator('.editor-group.focused .location-reload');
    await reload.click();
    await expect.poll(async () => (await boxes.asked()).length).toBe(1);
    expect((await boxes.asked())[0]).toMatchObject({ message: 'Send this form again?', buttons: ['Cancel', 'Send Again'] });
    await f.page.waitForTimeout(500);
    expect(posts).toBe(1);
    await expect(f.page.getByRole('tab', { name: 'Posted 1' })).toBeVisible();
    await boxes.answer(1);
    await reload.click();
    await expect(f.page.getByRole('tab', { name: 'Posted 2' })).toBeVisible();
    expect(posts).toBe(2);
    // The keyboard asks the same question.
    await press(`${f.origin}/post`, 'r');
    await expect(f.page.getByRole('tab', { name: 'Posted 3' })).toBeVisible();
    expect((await boxes.asked()).map(box => box.message)).toEqual(['Send this form again?', 'Send this form again?', 'Send this form again?']);
    // An ordinary page reloads without a question.
    await address.fill(first); await address.press('Enter');
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    await evaluatePage(f.app, first, 'window.stale = true');
    await reload.click();
    await expect.poll(() => evaluatePage(f.app, first, 'document.readyState === "complete" && !window.stale')).toBe(true);
    expect(await boxes.asked()).toHaveLength(3);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});
