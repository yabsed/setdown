import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { pdfFixture } from '../../support/media/pdf-fixture';

import { fixture, evaluatePage } from '../../support/browser/browser-fixture';
import { nativeInput } from '../../support/electron/native-input';

test('terminal addresses navigate through web and files while sessions stay alive and the tab keeps one zoom for each program', async () => {
  const f = await fixture();
  const first = path.join(f.root, 'first.ts'), second = path.join(f.root, 'second.ts');
  await writeFile(first, 'const first = 1;'); await writeFile(second, 'const second = 2;');
  try {
    await f.page.locator('.new-terminal-tab-button').click();
    await expect(f.page.getByRole('tab', { name: /Terminal 1/ })).toHaveAttribute('aria-selected', 'true');
    const address = f.page.getByRole('textbox', { name: 'Address or file path', exact: true });
    const location = await address.inputValue(); expect(location).toMatch(/^terminal:\/\/[\da-f-]+$/);
    const input = () => f.page.locator('.terminal-content:not(.inactive) .xterm-helper-textarea');
    await input().pressSequentially('export SETDOWN_SESSION=retained'); await input().press('Enter');
    await f.page.getByRole('button', { name: 'Zoom terminal in', exact: true }).click({ clickCount: 2 });
    await expect(f.page.getByRole('button', { name: 'Reset terminal zoom', exact: true })).toHaveText('120%');
    const id = await f.page.locator('.document-tab[aria-selected="true"]').getAttribute('data-tab-id');
    const go = async (url: string) => { await address.fill(url); await address.press('Enter'); };
    // A page is another program than the terminal: the tab's 120 % for the terminal is not the page's.
    // (Until 2026-12-02 a tab had one zoom for whatever it showed, and the page opened at 120 %.)
    const pageFactor = () => f.app.evaluate(({ webContents }, origin) => webContents.getAllWebContents()
      .find(wc => wc.getURL() === `${origin}/first`)?.getZoomFactor(), f.origin);
    await go(`${f.origin}/first`);
    await expect(f.page.locator('.document-tab[aria-selected="true"]')).toContainText('Research page');
    await expect(f.page.getByRole('button', { name: 'Reset website zoom', exact: true })).toHaveText('100%');
    await expect.poll(pageFactor).toBeCloseTo(1, 4);
    await f.page.getByRole('button', { name: 'Zoom website in', exact: true }).click({ clickCount: 3 });
    await expect(f.page.getByRole('button', { name: 'Reset website zoom', exact: true })).toHaveText('130%');
    await expect.poll(pageFactor).toBeCloseTo(1.3, 4);
    // Text is a third program. Within it the tab keeps its zoom from file to file, as it always did.
    const fontSize = () => f.page.locator('.monaco-editor:visible .view-line').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    await go(pathToFileURL(first).href);
    await expect(f.page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('100%');
    await expect.poll(fontSize).toBeCloseTo(14, 1);
    await f.page.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect(f.page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('110%');
    await expect.poll(fontSize).toBeCloseTo(15.4, 1);
    await expect(f.page.locator('.document-tab[aria-selected="true"]')).toHaveAttribute('data-tab-id', id!);
    await go(pathToFileURL(second).href);
    await expect(f.page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('110%');
    await expect.poll(fontSize).toBeCloseTo(15.4, 1);
    await expect(f.page.locator('.document-tab[aria-selected="true"]')).toHaveAttribute('data-tab-id', id!);
    await go(pathToFileURL(path.join(f.root, 'notes.md')).href);
    await expect(f.page.locator('.document-tab[aria-selected="true"]')).toContainText('notes.md');
    await expect(address).toHaveValue(/^file:\/\//);
    await expect(f.page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('110%');
    for (const file of [second, first]) {
      await f.page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(address).toHaveValue(pathToFileURL(file).href);
      await expect(f.page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('110%');
    }
    // Back at the page and then at the terminal, each has the zoom the tab gave it.
    await f.page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(address).toHaveValue(`${f.origin}/first`);
    await expect(f.page.getByRole('button', { name: 'Reset website zoom', exact: true })).toHaveText('130%');
    await expect.poll(pageFactor).toBeCloseTo(1.3, 4);
    await f.page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(address).toHaveValue(location);
    await expect.poll(() => f.page.locator('.terminal-instance .xterm-rows').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(16 * 1.2, 1);
    await expect(f.page.getByRole('button', { name: 'Reset terminal zoom', exact: true })).toHaveText('120%');
    await input().pressSequentially(`printf "$SETDOWN_SESSION" > '${f.root}/retained.txt'`); await input().press('Enter');
    await expect.poll(() => readFile(path.join(f.root, 'retained.txt'), 'utf8').catch(() => '')).toBe('retained');
    await f.page.getByRole('button', { name: 'Forward', exact: true }).click();
    await expect(address).toHaveValue(`${f.origin}/first`);
    await expect(f.page.getByRole('button', { name: 'Reset website zoom', exact: true })).toHaveText('130%');
    await f.page.getByRole('button', { name: 'Toggle Folder Tools', exact: true }).click();
    await f.page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await f.page.locator('.terminal-list .select').filter({ hasText: 'Terminal 1' }).click();
    await expect(address).toHaveValue(location);
    await f.page.locator('.new-terminal-tab-button').click();
    await expect(f.page.getByRole('tab', { name: /Terminal 2/ })).toHaveAttribute('aria-selected', 'true');
    await expect(f.page.getByRole('button', { name: 'Reset terminal zoom', exact: true })).toHaveText('100%');
    await f.page.getByRole('tab', { name: /Terminal 1/ }).click();
    await expect(f.page.getByRole('button', { name: 'Reset terminal zoom', exact: true })).toHaveText('120%');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('web pages share document tabs, retain live state, navigate, bookmark, and split', async () => {
  test.setTimeout(90_000);
  const f = await fixture();
  await f.page.evaluate(() => {
    const events: unknown[] = []; (globalThis as any).navigationDragEvents = events;
    window.marktex.onTabDragState(state => events.push({ at: Date.now(), type: 'shared', ...state }));
    for (const type of ['pointerdown', 'pointercancel', 'pointerup', 'mousedown', 'mousemove', 'mouseup', 'focus', 'blur', 'dragstart', 'dragenter', 'dragover', 'dragleave', 'drop', 'dragend']) window.addEventListener(type, event => {
      const e = event as DragEvent;
      events.push({ at: Date.now(), type, target: (e.target as Element | null)?.className, x: e.clientX, y: e.clientY,
        screenX: e.screenX, screenY: e.screenY, effect: e.dataTransfer?.dropEffect, prevented: e.defaultPrevented, detail: e.detail, buttons: e.buttons,
        active: document.activeElement?.className, draggable: (e.target as Element | null)?.closest?.('[draggable]')?.getAttribute('draggable') });
    }, true);
  });
  try {
    await expect(f.page.getByRole('tab', { name: /notes.md/ })).toBeVisible();
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/first`);
    const webTab = f.page.getByRole('tab', { name: /Research page/ });
    await expect(webTab).toHaveAttribute('aria-selected', 'true');
    await expect(f.page.locator('.shell')).toHaveAttribute('data-surface', 'web');
    await expect(f.page.getByRole('textbox', { name: 'Address or file path' })).toHaveValue(`${f.origin}/first`);
    const identity = await f.app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().find(wc => wc.getURL() === `${origin}/first`)!.id, f.origin);
    await evaluatePage(f.app, f.origin, 'document.querySelector("#draft").value="unsent notes";window.keptObject={value:42};true');
    const requestCount = f.requests.filter(url => url === '/first').length;
    await f.page.getByRole('tab', { name: /notes.md/ }).click();
    await expect(f.page.locator('.shell')).toHaveAttribute('data-surface', 'viewer');
    await webTab.click();
    expect(await evaluatePage(f.app, f.origin, '({draft:document.querySelector("#draft").value,value:window.keptObject.value,node:typeof require,desktop:typeof window.marktex})'))
      .toEqual({ draft: 'unsent notes', value: 42, node: 'undefined', desktop: 'undefined' });
    expect(f.requests.filter(url => url === '/first').length).toBe(requestCount);
    await f.page.getByRole('button', { name: 'Bookmark page', exact: true }).click();
    await f.page.getByRole('button', { name: 'Toggle Folder Tools' }).click();
    await f.page.getByRole('button', { name: 'Browser', exact: true }).click();
    await expect(f.page.locator('.browser-sidebar .place-title')).toContainText(['Research page']);
    await f.page.getByRole('textbox', { name: 'Address or file path' }).fill(`${f.origin}/second`);
    await f.page.getByRole('textbox', { name: 'Address or file path' }).press('Enter');
    await expect(f.page.getByRole('tab', { name: /Second page/ })).toBeVisible();
    await f.page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(f.page.getByRole('textbox', { name: 'Address or file path' })).toHaveValue(`${f.origin}/first`);
    const body = f.page.locator('.group-body').first(), box = (await body.boundingBox())!;
    const tabBox = (await webTab.boundingBox())!;
    await f.page.mouse.move(tabBox.x + 30, tabBox.y + tabBox.height / 2);
    await f.page.mouse.down();
    await f.page.mouse.move(tabBox.x + 45, tabBox.y + tabBox.height / 2, { steps: 3 });
    await expect.poll(() => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v.getVisible()).length)).toBe(0);
    await f.page.evaluate(point => window.dispatchEvent(new DragEvent('dragleave', {
      bubbles: true, cancelable: true, relatedTarget: null, clientX: point.x, clientY: point.y,
    })), { x: tabBox.x + 45, y: tabBox.y + tabBox.height / 2 });
    await expect(f.page.locator('.shell')).toHaveClass(/is-tab-dragging/);
    await f.page.mouse.move(box.x + box.width * .96, box.y + box.height / 2, { steps: 12 });
    await expect(f.page.locator('.group-drop-overlay')).toBeVisible();
    await f.page.mouse.up();
    await expect(f.page.locator('.editor-group')).toHaveCount(2);
    await expect.poll(() => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v.getVisible()).length)).toBe(2);
    expect(await f.app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), identity)).toBe(`${f.origin}/first`);
    await f.page.screenshot({ path: 'test-results/browser-split.png' });
    await evaluatePage(f.app, f.origin, 'document.querySelector("#draft").value="strip move draft";window.stripIdentity={value:73};true');
    const strip = f.page.locator('.tab-strip').first(), stripBox = (await strip.boundingBox())!;
    // CDP mouse.down does not press the OS button. Hiding a native child can
    // then inject a real buttons=0 mousemove at the X11 cursor, canceling that
    // synthetic press before dragstart. Keep this fast return gesture native,
    // with no pointer pacing or readiness wait, so both input streams agree.
    const nativeWindow = await f.app.browserWindow(f.page), movingBox = (await webTab.boundingBox())!;
    const points = await nativeWindow.evaluate((window, { movingBox, stripBox }) => {
      const b = window.getContentBounds(), z = window.webContents.getZoomFactor();
      return { from: { x: b.x + (movingBox.x + movingBox.width / 2) * z, y: b.y + (movingBox.y + movingBox.height / 2) * z },
        to: { x: b.x + (stripBox.x + stripBox.width - 16) * z, y: b.y + (stripBox.y + 2) * z } };
    }, { movingBox, stripBox });
    await nativeInput({ pointer: [points.from], button: 'down', pointerIntervalMs: 0 });
    await nativeInput({ pointer: [{ x: points.from.x + 12, y: points.from.y }], pointerIntervalMs: 0 });
    await nativeInput({ pointer: [points.to], pointerIntervalMs: 0 });
    await nativeInput({ button: 'up' });
    await nativeWindow.dispose();
    await expect(f.page.locator('.editor-group')).toHaveCount(1);
    await expect(f.page.locator('.tab-name')).toHaveText(['notes.md', 'Research page']);
    await expect.poll(() => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v.getVisible()).length)).toBe(1);
    expect(await f.app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), identity)).toBe(`${f.origin}/first`);
    expect(await evaluatePage(f.app, f.origin, '({draft:document.querySelector("#draft").value,identity:window.stripIdentity.value})'))
      .toEqual({ draft: 'strip move draft', identity: 73 });

    expect(f.errors).toEqual([]);
  } finally {
    await writeFile(test.info().outputPath('navigation-drag.json'), JSON.stringify(await f.page.evaluate(() => (globalThis as any).navigationDragEvents ?? null), null, 2));
    await f.page.screenshot({ path: test.info().outputPath('navigation-final.png') });
    await f.dispose();
  }
});

test('the first web page opens from a fresh empty workspace and popups preserve their opener', async () => {
  const f = await fixture(false);
  try {
    await f.page.getByRole('button', { name: 'Open Web Page', exact: true }).click();
    const address = f.page.getByRole('textbox', { name: 'Address or file path' });
    await expect(address).not.toBeFocused();
    await expect(address).toHaveValue('https://www.google.com/');
    expect(await address.evaluate(input => (input as HTMLInputElement).selectionStart === (input as HTMLInputElement).selectionEnd)).toBe(true);
    await address.fill(`${f.origin}/first`);
    await address.press('Enter');
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toBeVisible();
    await evaluatePage(f.app, f.origin, `window.child=window.open('about:blank');child.document.title='Live popup';child.document.body.innerHTML='<p>Popup content</p>';true`);
    await expect(f.page.getByRole('tab', { name: /Live popup/ })).toBeVisible();
    expect(await evaluatePage(f.app, f.origin, 'child.opener===window')).toBe(true);
    await expect(f.page.getByRole('tab', { name: /Live popup/ })).toHaveAttribute('aria-selected', 'true');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('closing an opener preserves child and descendant tabs with their live state', async () => {
  const f = await fixture();
  try {
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/first`);
    const parent = f.page.getByRole('tab', { name: /Research page/ });
    await expect(parent).toBeVisible();
    await evaluatePage(f.app, f.origin, `
      window.child = window.open('about:blank');
      child.document.title = 'Independent child';
      child.document.body.innerHTML = '<input id="draft">';
      child.document.querySelector('#draft').value = 'Unsent child draft';
      child.keptObject = { value: 42 };
      true;
    `);
    const child = f.page.getByRole('tab', { name: /Independent child/ });
    await expect(child).toBeVisible();
    const childId = await f.app.evaluate(({ webContents }) => webContents.getAllWebContents().find(wc => wc.getTitle() === 'Independent child')!.id);
    await f.app.evaluate(async ({ webContents }, id) => webContents.fromId(id)!.executeJavaScript(`
      window.child = window.open('about:blank');
      child.document.title = 'Independent grandchild';
      child.document.body.innerHTML = '<input id="draft">';
      child.document.querySelector('#draft').value = 'Unsent grandchild draft';
      child.keptObject = { value: 73 };
      true;
    `), childId);
    const grandchild = f.page.getByRole('tab', { name: /Independent grandchild/ });
    await expect(grandchild).toBeVisible();
    const grandchildId = await f.app.evaluate(({ webContents }) => webContents.getAllWebContents().find(wc => wc.getTitle() === 'Independent grandchild')!.id);
    expect(await evaluatePage(f.app, f.origin, 'child.opener === window && child.child.opener === child')).toBe(true);
    const state = (id: number) => f.app.evaluate(async ({ webContents }, id) => {
      const wc = webContents.fromId(id);
      return wc ? wc.executeJavaScript('({ draft: document.querySelector("#draft").value, value: keptObject.value, openerDetached: opener === null })') : null;
    }, id);

    await parent.locator('.tab-close').click();
    await expect(parent).toHaveCount(0);
    await expect(child).toBeVisible();
    await expect(grandchild).toBeVisible();
    expect(await state(childId)).toEqual({ draft: 'Unsent child draft', value: 42, openerDetached: true });
    expect(await state(grandchildId)).toEqual({ draft: 'Unsent grandchild draft', value: 73, openerDetached: false });
    await child.click();
    await expect(child).toHaveAttribute('aria-selected', 'true');
    await child.locator('.tab-close').click();
    await expect(child).toHaveCount(0);
    await expect.poll(() => state(childId)).toBeNull();
    await expect(grandchild).toBeVisible();
    expect(await state(grandchildId)).toEqual({ draft: 'Unsent grandchild draft', value: 73, openerDetached: true });
    await grandchild.locator('.tab-close').click();
    await expect(grandchild).toHaveCount(0);
    await expect.poll(() => state(grandchildId)).toBeNull();
    await expect(f.page.getByRole('tab', { name: /notes.md/ })).toBeVisible();
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('file URLs and web addresses replace the current tab, including PDFs outside the project', async () => {
  const f = await fixture();
  const downloads = await mkdtemp(path.join(os.tmpdir(), 'setdown-downloads-'));
  const pdf = path.join(downloads, "'26년 하반기 서울대 JD_게시용 # %20.pdf");
  await writeFile(pdf, pdfFixture(2));
  const image = path.join(downloads, 'original.svg');
  await writeFile(image, '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1800"><rect width="2400" height="1800" fill="skyblue"/></svg>');
  try {
    const selected = f.page.locator('.document-tab[aria-selected="true"]');
    await expect(selected).toContainText('notes.md');
    const id = (await selected.getAttribute('data-tab-id'))!;
    const address = f.page.getByRole('textbox', { name: 'Address or file path' });
    const original = path.join(f.root, 'notes.md');
    await expect(address).toHaveValue(pathToFileURL(original).href);
    const go = async (value: string) => { await address.fill(value); await address.press('Enter'); };
    await f.page.getByRole('button', { name: 'Zoom text in', exact: true }).click({ clickCount: 2 });
    // The tab keeps a zoom for each program: the text's 120 % is not the page's, which gets its own 130 %.
    await go(`${f.origin}/first`);
    await expect(f.page.getByRole('button', { name: 'Reset website zoom', exact: true })).toHaveText('100%');
    await expect(selected).toContainText('Research page');
    await f.page.getByRole('button', { name: 'Zoom website in', exact: true }).click({ clickCount: 3 });
    await expect(f.page.getByRole('button', { name: 'Reset website zoom', exact: true })).toHaveText('130%');
    const contentsId = await f.app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().find(wc => wc.getURL() === `${origin}/first`)!.id, f.origin);
    await go(pathToFileURL(pdf).href);
    await expect(selected).toContainText(path.basename(pdf));
    // The address reads like the file name; only `#` and `%` keep their escapes.
    await expect(address).toHaveValue(`file://${downloads}/'26년 하반기 서울대 JD_게시용 %23 %2520.pdf`);
    const reader = f.page.getByRole('region', { name: 'PDF reader', exact: true });
    await expect(reader).toHaveAttribute('data-pdf-pages', '2');
    // A PDF is a program the tab has not shown: original size, not the page's 130 % or the text's 120 %.
    await expect(reader.getByRole('combobox', { name: 'PDF zoom' })).toHaveValue('1');
    await expect(f.page.getByRole('button', { name: 'Reset PDF zoom', exact: true })).toHaveText('100%');
    await expect(reader.locator('[data-page-number="1"] .textLayer')).toContainText('PDF page 1');
    await expect.poll(() => f.app.evaluate(({ webContents }, id) => !!webContents.fromId(id), contentsId)).toBe(false);
    await go(pathToFileURL(image).href);
    const imageReader = f.page.getByRole('region', { name: 'Image reader', exact: true });
    await expect(imageReader).toHaveAttribute('data-image-ready', 'true');
    // A picture never seen opens fitted, and the location bar reads the scale it is seen at.
    // The tab keeps its 130% for the page that follows, and its 120% for the text after that.
    await expect(imageReader.getByRole('combobox', { name: 'Image zoom' })).toHaveValue('fit');
    await expect.poll(async () => {
      const width = await imageReader.locator('img').evaluate(node => node.getBoundingClientRect().width);
      const shown = await f.page.getByRole('button', { name: 'Reset image zoom', exact: true }).textContent();
      return width > 0 && width < 2400 && shown === `${Math.round(width / 24)}%`;
    }).toBe(true);
    await go(`${f.origin}/second`);
    await expect(f.page.getByRole('button', { name: 'Reset website zoom', exact: true })).toHaveText('130%');
    await expect(selected).toContainText('Second page');
    await expect(f.page.locator('.pdf-surface')).toHaveCount(0);
    await go(original); // Absolute paths remain accepted too.
    await expect(selected).toContainText('notes.md');
    await expect(f.page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('120%');
    await expect(f.page.locator('.shell')).toHaveAttribute('data-surface', 'viewer');
    await expect(address).toHaveValue(pathToFileURL(original).href);
    await expect.poll(() => f.app.evaluate(async ({ BrowserWindow }) => {
      const views = BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v.getVisible());
      if (views.length !== 1) return '';
      return (views[0] as import('electron').WebContentsView).webContents.executeJavaScript('document.body.innerText');
    })).toContain('Keep the reader intact.');
    await go(pathToFileURL(path.join(downloads, 'missing.pdf')).href);
    await expect(f.page.locator('.location-error[role="alert"]')).toContainText('ENOENT');
    await expect(selected).toContainText('notes.md');
    await expect(selected).toHaveAttribute('data-tab-id', id);
    await expect(f.page.locator('.document-tab')).toHaveCount(1);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); await rm(downloads, { recursive: true, force: true }); }
});

test('a tab keeps one zoom for each program: a picture, a page and a folder each return to their own', async () => {
  const f = await fixture();
  const pictures = path.join(f.root, 'pictures');
  await mkdir(pictures, { recursive: true });
  const svg = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1800"><rect width="2400" height="1800" fill="${fill}"/></svg>`;
  const first = path.join(pictures, 'first.svg'), second = path.join(pictures, 'second.svg'), third = path.join(pictures, 'third.svg');
  await writeFile(first, svg('skyblue')); await writeFile(second, svg('salmon')); await writeFile(third, svg('khaki'));
  try {
    // The case the rule was decided on (2026-12-02): a picture at 60 %, a page, then a picture again. Before it,
    // the tab had one zoom: the page opened at the picture's, the picture came back at the page's or at one from
    // long ago, and a folder after a picture at 40 % was at 40 %.
    const selected = f.page.locator('.document-tab[aria-selected="true"]');
    const id = (await selected.getAttribute('data-tab-id'))!;
    const address = f.page.getByRole('textbox', { name: 'Address or file path' });
    const go = async (value: string) => { await address.fill(value); await address.press('Enter'); };
    const reset = (name: string) => f.page.getByRole('button', { name: `Reset ${name} zoom`, exact: true });
    const picture = f.page.getByRole('region', { name: 'Image reader', exact: true });
    const zoomOfPicture = picture.getByRole('combobox', { name: 'Image zoom' });
    // Every state the zoom control is ever in, drawn or not: a program must never be shown, however briefly,
    // with the number of the program before it. Main hears of a tab's program after the shell shows it.
    await f.page.evaluate(() => {
      const states: string[] = []; (window as unknown as { zoomStates: string[] }).zoomStates = states;
      const note = () => {
        const button = document.querySelector('.page-zoom .zoom-percent');
        const state = button ? `${button.getAttribute('aria-label')}=${button.textContent}` : '';
        if (state && states.at(-1) !== state) states.push(state);
      };
      new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label'] });
      note();
    });
    await go(pathToFileURL(first).href);
    await expect(picture).toHaveAttribute('data-image-ready', 'true');
    await expect(zoomOfPicture).toHaveValue('fit');
    // An explicit zoom is the tab's zoom for pictures.
    await zoomOfPicture.selectOption('0.5');
    await expect(reset('image')).toHaveText('50%');
    await f.page.getByRole('button', { name: 'Zoom image in', exact: true }).click();
    await expect(reset('image')).toHaveText('60%');
    await expect(zoomOfPicture).toHaveValue('0.6');
    // A page: its own zoom, not the picture's.
    await go(`${f.origin}/first`);
    await expect(selected).toContainText('Research page');
    await expect(reset('website')).toHaveText('100%');
    await f.page.getByRole('button', { name: 'Zoom website in', exact: true }).click({ clickCount: 3 });
    await expect(reset('website')).toHaveText('130%');
    // A folder: its own again. A folder tab hands the keyboard to its list once it is shown; an address typed
    // before that loses the field to the list, so the next address waits for it.
    const list = f.page.getByRole('listbox', { name: 'Contents of pictures', exact: true });
    await go(pathToFileURL(pictures).href);
    await expect(selected).toContainText('pictures');
    await expect(list).toBeFocused();
    await expect(reset('folder')).toHaveText('100%');
    await f.page.getByRole('button', { name: 'Zoom folder out', exact: true }).click();
    await expect(reset('folder')).toHaveText('90%');
    // A picture the tab has never shown: the zoom the tab last showed a picture at.
    await go(pathToFileURL(second).href);
    await expect(picture).toHaveAttribute('data-image-ready', 'true');
    await expect(selected).toContainText('second.svg');
    await expect(reset('image')).toHaveText('60%');
    await expect(zoomOfPicture).toHaveValue('0.6');
    await expect.poll(() => picture.locator('img').evaluate(node => Math.round(node.getBoundingClientRect().width))).toBe(1440);
    // The tab last fitted a picture: the next one is fitted, also after another program.
    await zoomOfPicture.selectOption('fit');
    await go(`${f.origin}/second`);
    await expect(selected).toContainText('Second page');
    await expect(reset('website')).toHaveText('130%');
    await go(pathToFileURL(third).href);
    await expect(picture).toHaveAttribute('data-image-ready', 'true');
    await expect(selected).toContainText('third.svg');
    await expect(zoomOfPicture).toHaveValue('fit');
    // Back through the tab's history: every program as the tab left it.
    await go(pathToFileURL(pictures).href);
    await expect(list).toBeFocused();
    await expect(reset('folder')).toHaveText('90%');
    await go(`${f.origin}/first`);
    await expect(reset('website')).toHaveText('130%');
    await expect.poll(() => f.app.evaluate(({ webContents }, origin) => webContents.getAllWebContents()
      .find(wc => wc.getURL() === `${origin}/first`)?.getZoomFactor(), f.origin)).toBeCloseTo(1.3, 4);
    await expect(selected).toHaveAttribute('data-tab-id', id);
    await expect(f.page.locator('.document-tab')).toHaveCount(1);
    const states = await f.page.evaluate(() => (window as unknown as { zoomStates: string[] }).zoomStates);
    const numbers = (name: string) => [...new Set(states.filter(state => state.startsWith(`Reset ${name} zoom=`)).map(state => state.split('=')[1]))].sort();
    expect(numbers('website')).toEqual(['100%', '110%', '120%', '130%']);
    expect(numbers('folder')).toEqual(['100%', '90%']);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('address navigation asks to save edited files and cancellation preserves the current tab', async () => {
  const f = await fixture();
  const file = path.join(f.root, 'edited.txt');
  await writeFile(file, 'Original text\n');
  try {
    const selected = f.page.locator('.document-tab[aria-selected="true"]');
    await expect(selected).toContainText('notes.md');
    const id = (await selected.getAttribute('data-tab-id'))!;
    const address = f.page.getByRole('textbox', { name: 'Address or file path' });
    await address.fill(pathToFileURL(file).href); await address.press('Enter');
    await expect(selected).toContainText('edited.txt');
    const editor = f.page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await editor.pressSequentially('unsaved marker');
    await expect(selected.getByLabel('Unsaved changes')).toBeVisible();
    await address.fill(`${f.origin}/first`); await address.press('Enter');
    const prompt = f.page.getByRole('dialog', { name: 'Save Changes' });
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Cancel', exact: true }).last().click();
    await expect(prompt).toHaveCount(0);
    await expect(selected).toContainText('edited.txt');
    await expect(selected.getByLabel('Unsaved changes')).toBeVisible();
    await expect(address).toHaveValue(pathToFileURL(file).href);
    expect(await readFile(file, 'utf8')).not.toContain('unsaved marker');
    await address.fill(`${f.origin}/first`); await address.press('Enter');
    await prompt.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(selected).toContainText('Research page');
    expect(await readFile(file, 'utf8')).toContain('unsaved marker');
    await expect(selected).toHaveAttribute('data-tab-id', id);
    await expect(f.page.locator('.document-tab')).toHaveCount(1);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('Back and Forward traverse file and web boundaries while restoring the native web stack', async () => {
  const f = await fixture();
  const pdf = path.join(f.root, 'history.pdf');
  await writeFile(pdf, pdfFixture(2));
  try {
    const selected = f.page.locator('.document-tab[aria-selected="true"]');
    await expect(selected).toContainText('notes.md');
    const id = await selected.getAttribute('data-tab-id');
    const address = f.page.getByRole('textbox', { name: 'Address or file path' });
    const back = f.page.getByRole('button', { name: 'Back', exact: true });
    const forward = f.page.getByRole('button', { name: 'Forward', exact: true });
    await expect(back).toBeDisabled();
    await address.fill(`${f.origin}/first`); await address.press('Enter');
    await expect(selected).toContainText('Research page');
    await evaluatePage(f.app, f.origin, 'document.querySelector("a").click();true');
    await expect(address).toHaveValue(`${f.origin}/second`);
    await address.fill(pathToFileURL(pdf).href); await address.press('Enter');
    await expect(f.page.getByRole('region', { name: 'PDF reader', exact: true })).toHaveAttribute('data-pdf-pages', '2');
    await back.click();
    await expect(address).toHaveValue(`${f.origin}/second`);
    await expect.poll(() => evaluatePage(f.app, f.origin, 'location.pathname')).toBe('/second');
    await back.click();
    await expect(address).toHaveValue(`${f.origin}/first`);
    // Input in the native page must also cross the last web entry into a file.
    await f.app.evaluate(({ webContents }, origin) => {
      const page = webContents.getAllWebContents().find(wc => wc.getURL() === `${origin}/first`)!;
      page.focus(); page.sendInputEvent({ type: 'keyDown', keyCode: 'Left', modifiers: ['alt'] });
      page.sendInputEvent({ type: 'keyUp', keyCode: 'Left', modifiers: ['alt'] });
    }, f.origin);
    await expect(selected).toContainText('notes.md');
    await expect(address).toHaveValue(pathToFileURL(path.join(f.root, 'notes.md')).href);
    await expect(back).toBeDisabled();
    await forward.click(); await expect(address).toHaveValue(`${f.origin}/first`);
    await expect.poll(() => evaluatePage(f.app, f.origin, 'location.pathname')).toBe('/first');
    await forward.click(); await expect(address).toHaveValue(`${f.origin}/second`);
    await forward.click(); await expect(selected).toContainText('history.pdf');
    await back.click(); await expect(address).toHaveValue(`${f.origin}/second`);
    await address.fill(`${f.origin}/new-branch`); await address.press('Enter');
    await expect.poll(() => evaluatePage(f.app, f.origin, 'location.pathname')).toBe('/new-branch');
    await expect(forward).toBeDisabled();
    await expect(selected).toHaveAttribute('data-tab-id', id!);
    await expect(f.page.locator('.document-tab')).toHaveCount(1);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});


test('the address bar shows a file name readably and reopens the same file from that text', async () => {
  const f = await fixture();
  const file = path.join(f.root, '[붙임1] 컴퓨터공학부 지침 #2 copy (3).txt');
  await writeFile(file, '한글 이름의 문서\n');
  try {
    const selected = f.page.locator('.document-tab[aria-selected="true"]');
    await expect(selected).toContainText('notes.md');
    const address = f.page.getByRole('textbox', { name: 'Address or file path' });
    await address.fill(pathToFileURL(file).href); await address.press('Enter');
    await expect(selected).toContainText('컴퓨터공학부');
    // Hangul, spaces and brackets are literal; `#` would start a fragment, so it stays escaped.
    const shown = `file://${f.root}/[붙임1] 컴퓨터공학부 지침 %232 copy (3).txt`;
    await expect(address).toHaveValue(shown);
    // The field has no tooltip: it covered the address being read (removed 2026-12-02).
    expect(await address.getAttribute('title')).toBeNull();
    await address.fill(pathToFileURL(path.join(f.root, 'notes.md')).href); await address.press('Enter');
    await expect(selected).toContainText('notes.md');
    // The shown text is a working address, not only a label.
    await address.fill(shown); await address.press('Enter');
    await expect(selected).toContainText('컴퓨터공학부');
    await expect(f.page.locator('.editor-surface .view-line').first()).toContainText('한글 이름의 문서');
    await expect(address).toHaveValue(shown);
    await f.page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(selected).toContainText('notes.md');
    await f.page.getByRole('button', { name: 'Forward', exact: true }).click();
    await expect(address).toHaveValue(shown);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});
