import { expect, test } from '@playwright/test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { fixture, evaluatePage, captureNativeMenus, chooseNativeMenu, pageContextMenu } from '../../support/browser/browser-fixture';
import type { TestApplication } from '../../support/electron/electron-app';

const html = (res: ServerResponse, text: string) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(text); return true; };
/** One second of silence as a WAV file: a real media file without a codec to install. */
function wav(): Buffer {
  const rate = 8000, data = Buffer.alloc(rate * 2), header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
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
const clickInPage = (app: TestApplication, start: string, selector: string) => app.evaluate(async ({ webContents }, { start, selector }) => {
  const wc = webContents.getAllWebContents().find(item => item.getURL().startsWith(start) && item.getType() !== 'backgroundPage')!;
  const point = await wc.executeJavaScript(`(() => { const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }; })()`);
  wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point }); wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
}, { start, selector });

test('a link to an installed application asks first and names the application; an address nothing handles does nothing', async () => {
  test.setTimeout(120_000);
  const respond = (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/links') return html(res, `<!doctype html><title>Links page</title><p><a id="meet" href="setdownprobe://join/room-1">Join the meeting</a></p>
      <p><a id="none" href="setdownnothing://x">Nothing handles this</a></p>`);
    if (req.url === '/to-app') { res.writeHead(302, { location: 'setdownprobe://join/room-2' }); res.end(); return true; }
    return false;
  };
  // An application of this test's own, registered the way a package registers one: a desktop entry and the default for its links.
  const prepare = async (root: string) => {
    await mkdir(path.join(root, 'data', 'applications'), { recursive: true }); await mkdir(path.join(root, 'config'), { recursive: true });
    await writeFile(path.join(root, 'data', 'applications', 'setdown-probe.desktop'),
      '[Desktop Entry]\nType=Application\nName=Probe Meetings\nName[ko]=프로브 회의\nExec=/bin/true %u\nMimeType=x-scheme-handler/setdownprobe;\nNoDisplay=true\n');
    await writeFile(path.join(root, 'config', 'mimeapps.list'), '[Default Applications]\nx-scheme-handler/setdownprobe=setdown-probe.desktop\n');
  };
  const f = await fixture(false, undefined, { respond, prepare, env: root => ({ XDG_DATA_HOME: path.join(root, 'data') }) });
  try {
    const boxes = await captureMessageBoxes(f.app);
    await f.app.evaluate(({ shell }) => {
      const opened: string[] = []; (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async url => { opened.push(url); };
    });
    const opened = () => f.app.evaluate(() => (globalThis as { opened?: string[] }).opened!);
    const url = `${f.origin}/links`;
    await f.page.evaluate(url => window.marktex.openLink(url), url);
    await expect(f.page.getByRole('tab', { name: /Links page/ })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => evaluatePage(f.app, url, 'document.readyState')).toBe('complete');

    // No application is registered for this address: the click does nothing, as in Chrome.
    await clickInPage(f.app, url, '#none');
    await f.page.waitForTimeout(800);
    expect(await boxes.asked()).toEqual([]);
    // A registered application: the question names it, the site and the address.
    await clickInPage(f.app, url, '#meet');
    await expect.poll(async () => (await boxes.asked()).length).toBe(1);
    const asked = (await boxes.asked())[0];
    expect(asked.message).toMatch(/^Open (Probe Meetings|프로브 회의)\?$/);
    expect(asked.detail).toContain(url); expect(asked.detail).toContain('setdownprobe://join/room-1');
    expect(asked.buttons).toEqual(['Cancel', 'Open']);
    await f.page.waitForTimeout(300);
    expect(await opened()).toEqual([]);
    await boxes.answer(1);
    await clickInPage(f.app, url, '#meet');
    await expect.poll(opened).toEqual(['setdownprobe://join/room-1']);
    // The page stays where it was.
    expect(await evaluatePage(f.app, url, 'document.title')).toBe('Links page');

    // A site that answers with an application's address (a "join" link that redirects) hands over the same way.
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/first`);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => evaluatePage(f.app, `${f.origin}/first`, 'document.readyState')).toBe('complete');
    await evaluatePage(f.app, `${f.origin}/first`, 'location.href = "/to-app"; true');
    await expect.poll(opened).toEqual(['setdownprobe://join/room-1', 'setdownprobe://join/room-2']);
    expect((await boxes.asked()).map(box => box.message)).toHaveLength(3);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('the menu on a player and on a link: loop, controls, copy the address, and "Save … As" to the place the user picks', async () => {
  test.setTimeout(120_000);
  const sound = wav();
  let film = Buffer.alloc(0);
  const respond = (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/film.webm' && req.method === 'PUT') {
      const parts: Buffer[] = [];
      req.on('data', part => parts.push(part)); req.on('end', () => { film = Buffer.concat(parts); res.writeHead(204); res.end(); });
      return true;
    }
    if (req.url === '/film.webm') { res.setHeader('content-type', 'video/webm'); res.setHeader('content-length', film.length); res.end(film); return true; }
    if (req.url === '/player') return html(res, `<!doctype html><title>Player page</title><style>audio { display: block; width: 320px; height: 60px; margin: 12px } video { display: block; width: 320px; height: 240px; margin: 12px }</style>
      <audio id="sound" controls src="/sound.wav"></audio><video id="film" controls muted></video><p><a id="file" href="/sound.wav">The recording</a></p>`);
    if (req.url === '/sound.wav') { res.setHeader('content-type', 'audio/wav'); res.setHeader('content-length', sound.length); res.end(sound); return true; }
    return false;
  };
  const f = await fixture(false, undefined, { respond, env: () => ({ SETDOWN_NATIVE_DIALOGS: '1' }) });
  try {
    await captureNativeMenus(f.app);
    const url = `${f.origin}/player`, address = `${f.origin}/sound.wav`;
    await f.app.evaluate(({ dialog }, root) => {
      const state = globalThis as { saves?: string[]; saveName?: string };
      state.saves = [];
      dialog.showSaveDialog = (async (_owner: unknown, options: Electron.SaveDialogOptions) => {
        state.saves!.push(String(options.defaultPath).split('/').pop()!);
        return { canceled: false, filePath: `${root}/${state.saveName}` };
      }) as typeof dialog.showSaveDialog;
    }, f.root);
    const saveAs = (name: string) => f.app.evaluate((_electron, name) => { (globalThis as { saveName?: string }).saveName = name; }, name);
    await f.page.evaluate(url => window.marktex.openLink(url), url);
    await expect(f.page.getByRole('tab', { name: /Player page/ })).toHaveAttribute('aria-selected', 'true');
    const run = <T>(script: string) => evaluatePage<T>(f.app, url, script);
    await expect.poll(() => run('document.getElementById("sound").readyState >= 1')).toBe(true);
    // A real film, recorded by the page itself from a canvas, so that no codec or tool has to be installed for this test.
    expect(await run<number>(`new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 120;
      const context = canvas.getContext('2d'); let frame = 0;
      const paint = setInterval(() => { context.fillStyle = frame++ % 2 ? '#136' : '#631'; context.fillRect(0, 0, 160, 120); }, 40);
      const recorder = new MediaRecorder(canvas.captureStream(25), { mimeType: 'video/webm' }), parts = [];
      recorder.ondataavailable = event => parts.push(event.data);
      recorder.onerror = () => reject(new Error('recording failed'));
      recorder.onstop = () => { clearInterval(paint); const film = new Blob(parts, { type: 'video/webm' });
        fetch('/film.webm', { method: 'PUT', body: film }).then(() => resolve(film.size), reject); };
      recorder.start(); setTimeout(() => recorder.stop(), 1200);
    })`)).toBeGreaterThan(500);
    await run('document.getElementById("film").src = "/film.webm"; true');
    await expect.poll(() => run('document.getElementById("film").videoWidth')).toBe(160);

    await pageContextMenu(f.app, url, '#sound');
    await chooseNativeMenu(f.app, ['Loop']);
    await expect.poll(() => run('document.getElementById("sound").loop')).toBe(true);
    // The menu shows the element's state, and the same row turns it off again.
    await pageContextMenu(f.app, url, '#sound');
    await chooseNativeMenu(f.app, ['Loop']);
    await expect.poll(() => run('document.getElementById("sound").loop')).toBe(false);
    await pageContextMenu(f.app, url, '#film');
    await chooseNativeMenu(f.app, ['Show Controls']);
    await expect.poll(() => run('document.getElementById("film").controls')).toBe(false);
    // The film leaves the page for a window of its own, and returns from the same menu.
    await pageContextMenu(f.app, url, '#film');
    await chooseNativeMenu(f.app, ['Picture in Picture']);
    await expect.poll(() => run('document.pictureInPictureElement === document.getElementById("film")')).toBe(true);
    await pageContextMenu(f.app, url, '#film');
    await chooseNativeMenu(f.app, ['Exit Picture in Picture']);
    await expect.poll(() => run('document.pictureInPictureElement')).toBeNull();
    await saveAs('kept film.webm');
    await pageContextMenu(f.app, url, '#film');
    await chooseNativeMenu(f.app, ['Save Video As…']);
    await expect.poll(() => readFile(path.join(f.root, 'kept film.webm')).then(file => file.length, () => 0)).toBe(film.length);
    await pageContextMenu(f.app, url, '#sound');
    await chooseNativeMenu(f.app, ['Copy Audio Address']);
    await expect.poll(() => f.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(address);

    // "Save … As" asks where first, suggests the file's name, and saves there.
    await saveAs('kept sound.wav');
    await pageContextMenu(f.app, url, '#sound');
    await chooseNativeMenu(f.app, ['Save Audio As…']);
    await expect.poll(() => readFile(path.join(f.root, 'kept sound.wav')).then(file => file.length, () => 0)).toBe(sound.length);
    await saveAs('linked.wav');
    await pageContextMenu(f.app, url, '#file');
    await chooseNativeMenu(f.app, ['Save Link As…']);
    await expect.poll(() => readFile(path.join(f.root, 'linked.wav')).then(file => file.length, () => 0)).toBe(sound.length);
    expect(await f.app.evaluate(() => (globalThis as { saves?: string[] }).saves)).toEqual(['film.webm', 'sound.wav', 'sound.wav']);
    // The page did not leave for the file.
    expect(await run('document.title')).toBe('Player page');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('allowing a page its location never ends the application, also where no position can be found', async () => {
  test.setTimeout(90_000);
  // No position override here, unlike the permission tests: the real location source runs. Its network service is
  // pointed at a closed local port, so that nothing about this machine leaves it.
  const f = await fixture(false, undefined, { switches: () => ['--host-resolver-rules=MAP www.googleapis.com 127.0.0.1:9'] });
  try {
    await captureNativeMenus(f.app);
    const url = `${f.origin}/first`;
    await f.page.evaluate(url => window.marktex.openLink(url), url);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => evaluatePage(f.app, url, 'document.readyState')).toBe('complete');
    await evaluatePage(f.app, url, `navigator.geolocation.getCurrentPosition(() => { window.located = 'position'; }, error => { window.located = 'error ' + error.code; }, { timeout: 20000 }); true`);
    await f.page.getByRole('button', { name: 'Review permissions: Location', exact: true }).click();
    await chooseNativeMenu(f.app, [`Location · ${f.origin}`, 'Allow for This Page']);
    // The page is answered: a position, or the standard "position unavailable" (2) where the system offers none.
    await expect.poll(() => evaluatePage(f.app, url, 'window.located'), { timeout: 30_000 }).toMatch(/^(position|error 2)$/);
    expect(await f.app.evaluate(({ app }) => app.isReady())).toBe(true);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    expect(await evaluatePage(f.app, url, 'navigator.permissions.query({ name: "geolocation" }).then(status => status.state)')).toBe('granted');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a site waiting for a security key says so and can be cancelled; requests and spelling follow the user’s languages', async () => {
  test.setTimeout(120_000);
  const f = await fixture(false);
  try {
    await captureNativeMenus(f.app);
    // A passkey belongs to a site's name: the page is opened by name, not by number.
    const url = `http://localhost:${new URL(f.origin).port}/first`;
    await f.page.evaluate(url => window.marktex.openLink(url), url);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => evaluatePage(f.app, url, 'document.readyState')).toBe('complete');
    const run = <T>(script: string) => evaluatePage<T>(f.app, url, script);

    // What the site receives says which languages the user reads, most wanted first, as Chrome sends it.
    const languages = await f.app.evaluate(({ app }) => app.getPreferredSystemLanguages());
    const sent = String(f.headers.get('/first')!['accept-language']);
    expect(sent.split(',')[0]).toBe(languages[0]);
    expect(sent).toMatch(languages.length > 1 || languages[0].includes('-') ? /^[\w-]+(,[\w-]+;q=0\.\d)+$/ : /^[\w-]+$/);
    // The page's own script reads the same language first (Electron takes its list from the system, without the region when the system gives none).
    expect((await run<string>('navigator.language')).split('-')[0]).toBe(languages[0].split('-')[0]);
    // Spelling is checked in each of those languages that has a dictionary, and always in English:
    // Electron alone checks only the interface language, so English went unchecked on a Korean system.
    const spelling = await f.app.evaluate(({ session }) => {
      const profile = session.fromPartition('persist:setdown-browser');
      return { checked: profile.getSpellCheckerLanguages(), available: profile.availableSpellCheckerLanguages };
    });
    expect(spelling.checked).toContain('en-US');
    for (const base of new Set(languages.map(tag => tag.split('-')[0].toLowerCase()))) {
      if (spelling.available.some(item => item.split('-')[0].toLowerCase() === base))
        expect(spelling.checked.some(item => item.split('-')[0].toLowerCase() === base), `spelling in ${base}`).toBe(true);
    }

    const waiting = f.page.getByRole('button', { name: 'Waiting for your security key', exact: true });
    await expect(waiting).toHaveCount(0);
    await run(`(() => {
      const bytes = n => crypto.getRandomValues(new Uint8Array(n));
      window.registered = 'pending';
      navigator.credentials.create({ publicKey: { challenge: bytes(32), rp: { name: 'Fixture' }, user: { id: bytes(16), name: 'ada', displayName: 'Ada' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { authenticatorAttachment: 'cross-platform' }, timeout: 120000 } })
        .then(() => { window.registered = 'created'; }, error => { window.registered = error.name + ': ' + error.message; });
      return true;
    })()`);
    // Electron shows nothing while the site waits for the key; the address bar says what is going on.
    await expect(waiting).toBeVisible();
    expect(await run('window.registered')).toBe('pending');
    await waiting.click();
    await chooseNativeMenu(f.app, ['Cancel']);
    await expect.poll(() => run('window.registered')).toBe('NotAllowedError: The operation either timed out or was not allowed.');
    await expect(waiting).toHaveCount(0);
    // A request the site gives up by itself ends the notice too.
    await run(`(() => {
      const bytes = n => crypto.getRandomValues(new Uint8Array(n));
      window.abort = new AbortController(); window.signedIn = 'pending';
      navigator.credentials.get({ publicKey: { challenge: bytes(32), allowCredentials: [{ type: 'public-key', id: bytes(32), transports: ['usb'] }], timeout: 120000 }, signal: window.abort.signal })
        .then(() => { window.signedIn = 'done'; }, error => { window.signedIn = error.name; });
      return true;
    })()`);
    await expect(waiting).toBeVisible();
    await run('window.abort.abort(); true');
    await expect.poll(() => run('window.signedIn')).toBe('AbortError');
    await expect(waiting).toHaveCount(0);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});
