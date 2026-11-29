import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { fixture, evaluatePage } from '../../support/browser/browser-fixture';
import { openApplicationMenu } from '../../support/electron/application-menu';

/** A small font file of this system, for a page's `@font-face`. */
async function systemFont(): Promise<string> {
  const { stdout } = await promisify(execFile)('fc-list', [':', 'file']);
  const files = stdout.split('\n').map(line => line.replace(/:\s*$/, '').trim()).filter(file => /\.(ttf|otf)$/i.test(file));
  const sized = (await Promise.all(files.slice(0, 400).map(async file => ({ file, size: (await stat(file).catch(() => null))?.size ?? 0 })))).filter(item => item.size > 2000);
  sized.sort((a, b) => a.size - b.size);
  if (!sized.length) throw Error('This system lists no .ttf or .otf font.');
  return sized[0].file;
}

test('a web page file opens as a document; its viewer is the page itself, which shows the files beside it and reads none', async () => {
  test.setTimeout(150_000);
  const font = await systemFont(), fontName = `probe${path.extname(font).toLowerCase()}`;
  const prepare = async (root: string) => {
    const site = path.join(root, 'my site');
    await mkdir(path.join(site, 'images'), { recursive: true });
    await writeFile(path.join(site, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Local page</title>
<link rel="stylesheet" href="style.css">
<h1 id="heading">Local heading</h1>
<img id="picture" src="images/dot.svg" width="20" height="20">
<a id="next" href="other.html?x=1#part">Other page</a> <a id="up" href="../outside.html">Outside page</a>
<iframe id="frame" src="frame.html"></iframe>
<script src="script.js"></script>
<script type="module" src="module.mjs"></script>
`);
    await writeFile(path.join(site, 'style.css'), `@font-face { font-family: Probe; src: url(${fontName}); }\n#heading { color: rgb(1, 2, 3); font-family: Probe, serif; }\n`);
    await writeFile(path.join(site, 'script.js'), 'window.scriptRan = true;\n');
    await writeFile(path.join(site, 'module.mjs'), 'window.moduleRan = true;\n');
    await writeFile(path.join(site, 'data.json'), '{"secret":"neighbour"}');
    await writeFile(path.join(site, 'images', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#0a0"/></svg>');
    await writeFile(path.join(site, 'frame.html'), '<!doctype html><title>Frame</title><p id="framed">Framed text</p>');
    await writeFile(path.join(site, 'other.html'), '<!doctype html><title>Other page</title><h1 id="part">Other</h1><script>window.query = location.search + location.hash;</script>');
    await writeFile(path.join(root, 'outside.html'), '<!doctype html><title>Outside page</title><h1>Outside</h1>');
    await copyFile(font, path.join(site, fontName));
    // A page saved as a web archive: Chromium shows it with scripts off.
    await writeFile(path.join(root, 'saved.mhtml'), ['From: <Saved by Blink>', 'Snapshot-Content-Location: http://archive.example/page', 'Subject: Saved archive', 'MIME-Version: 1.0',
      'Content-Type: multipart/related; type="text/html"; boundary="----Boundary"', '', '------Boundary', 'Content-Type: text/html', 'Content-Transfer-Encoding: 8bit',
      'Content-Location: http://archive.example/page', '', '<!doctype html><html><head><title>Saved archive</title></head><body><p id="kept">Archived text</p><script>document.title = "script ran";</script></body></html>',
      '------Boundary--', ''].join('\r\n'));
  };
  const f = await fixture(true, undefined, { prepare });
  try {
    const site = path.join(f.root, 'my site'), file = path.join(site, 'index.html');
    const fileAddress = (target: string) => `file://${target.split('/').map(encodeURIComponent).join('/')}`;
    const pageAddress = (target: string) => `view-page:${fileAddress(target)}`;
    const address = f.page.getByRole('textbox', { name: 'Address or file path', exact: true });
    const type = async (text: string) => { await address.fill(text); await address.press('Enter'); };
    const local = <T>(script: string) => evaluatePage<T>(f.app, 'setdown-local://', script);
    const pageTab = f.page.getByRole('tab', { name: /Local page/ }), sourceTab = f.page.getByRole('tab', { name: /index\.html/ });
    const pressInPage = (key: string) => f.app.evaluate(({ webContents }, key) => {
      const wc = webContents.getAllWebContents().find(item => item.getURL().startsWith('setdown-local://'))!;
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: ['control'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: ['control'] });
    }, key);

    // The file's path is its document: it opens in the editor, as every other text file does.
    await type(file);
    await expect(sourceTab).toHaveAttribute('aria-selected', 'true');
    await expect(f.page.locator('.editor-surface .monaco-editor:visible .view-lines')).toContainText('id="heading"');
    expect(await f.app.evaluate(({ webContents }) => webContents.getAllWebContents().some(wc => wc.getURL().startsWith('setdown-local://')))).toBe(false);

    // View > Toggle Viewer / Editor shows the page in the same tab, under an address that says so.
    // The menu paints in the shell while a document is shown, and in its own layer over a web page.
    await openApplicationMenu(f.page, 'View');
    const layers = () => [f.page, ...f.app.windows().filter(layer => layer.url().includes('menu-overlay=1'))];
    const row = (layer: Page) => layer.locator('[data-menu-item-id="menu-toggle-surface"]');
    await expect.poll(async () => (await Promise.all(layers().map(layer => row(layer).isVisible().catch(() => false)))).includes(true)).toBe(true);
    for (const layer of layers()) if (await row(layer).isVisible().catch(() => false)) {
      await expect(row(layer)).toContainText('Toggle Viewer / Editor'); await expect(row(layer)).toBeEnabled(); await row(layer).click(); break;
    }
    await expect(pageTab).toHaveAttribute('aria-selected', 'true');
    await expect(address).toHaveValue(pageAddress(file));
    await expect(sourceTab).toHaveCount(0);
    await expect.poll(() => local('document.readyState')).toBe('complete');
    // What a page file uses from its folder works: style sheet, script, image, font, frame.
    expect(await local('getComputedStyle(document.getElementById("heading")).color')).toBe('rgb(1, 2, 3)');
    expect(await local('window.scriptRan')).toBe(true);
    expect(await local('document.getElementById("picture").naturalWidth')).toBe(20);
    expect(await local('document.fonts.load("16px Probe").then(list => list.length, error => String(error))')).toBe(1);
    expect(await f.app.evaluate(({ webContents }) => {
      const wc = webContents.getAllWebContents().find(item => item.getURL().startsWith('setdown-local://'))!;
      return wc.mainFrame.frames[0].executeJavaScript('document.getElementById("framed").textContent');
    })).toBe('Framed text');
    // What Chrome refuses a page opened from a file is refused: it reads no other file.
    expect(await local('fetch("data.json").then(() => "read", () => "blocked")')).toBe('blocked');
    expect(await local('new Promise(resolve => { const request = new XMLHttpRequest(); request.open("GET", "data.json"); request.onload = () => resolve("read"); request.onerror = () => resolve("blocked"); request.send(); })')).toBe('blocked');
    expect(await local(`(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 4; const context = canvas.getContext('2d');
      context.drawImage(document.getElementById('picture'), 0, 0); try { context.getImageData(0, 0, 1, 1); return 'read'; } catch { return 'blocked'; } })()`)).toBe('blocked');
    expect(await local('(() => { try { return document.getElementById("frame").contentDocument ? "read" : "blocked"; } catch { return "blocked"; } })()')).toBe('blocked');
    expect(await local('fetch("file://" + location.pathname).then(() => "read", () => "blocked")')).toBe('blocked');
    // Neither by the address a neighbouring file loads from, nor by naming a file anywhere else.
    const read = (target: string) => local<string>(`new Promise(resolve => { const request = new XMLHttpRequest(); request.open('GET', ${JSON.stringify(target)});
      request.onload = () => resolve('read ' + request.responseText.length); request.onerror = () => resolve('blocked'); request.send(); })`);
    expect(await read('/etc/hostname')).toBe('blocked');
    expect(await read('script.js')).toBe('blocked');
    expect(await read('frame.html')).toBe('blocked');
    expect(await local('window.moduleRan === undefined')).toBe(true);
    // The page's own address is not the file's: the page cannot name the user's folders from it.
    const internal = await local<string>('location.href');
    expect(internal).toMatch(/^setdown-local:\/\/k[0-9a-f]{40}\//);

    // Links lead to the pages beside it, also outside its folder, and history returns.
    await local('document.getElementById("next").click(); true');
    await expect(f.page.getByRole('tab', { name: /Other page/ })).toHaveAttribute('aria-selected', 'true');
    await expect(address).toHaveValue(`${pageAddress(path.join(site, 'other.html'))}?x=1#part`);
    await expect.poll(() => local('window.query')).toBe('?x=1#part');
    await f.page.locator('.editor-group.focused .location-back').click();
    await expect(pageTab).toHaveAttribute('aria-selected', 'true');
    await expect(address).toHaveValue(pageAddress(file));
    await expect.poll(() => local('document.readyState === "complete" && !!document.getElementById("up")')).toBe(true);
    await local('document.getElementById("up").click(); true');
    await expect(f.page.getByRole('tab', { name: /Outside page/ })).toHaveAttribute('aria-selected', 'true');
    await expect(address).toHaveValue(pageAddress(path.join(f.root, 'outside.html')));
    await f.page.locator('.editor-group.focused .location-back').click();
    await expect(pageTab).toHaveAttribute('aria-selected', 'true');

    // The same command returns to the source, from the page's keyboard too, and back again from the editor's.
    await expect.poll(() => local('document.readyState')).toBe('complete');
    await pressInPage('e');
    await expect(sourceTab).toHaveAttribute('aria-selected', 'true');
    await expect(f.page.locator('.editor-surface .monaco-editor:visible .view-lines')).toContainText('id="heading"');
    await expect(address).not.toHaveValue(/^view-page:/);
    await f.page.locator('.editor-surface .monaco-editor:visible .view-lines').click();
    // The key as the window receives it from the system: the menu's accelerator answers it.
    await f.app.evaluate(({ BrowserWindow }) => {
      const shell = BrowserWindow.getAllWindows()[0].webContents;
      shell.sendInputEvent({ type: 'keyDown', keyCode: 'e', modifiers: ['control'] }); shell.sendInputEvent({ type: 'keyUp', keyCode: 'e', modifiers: ['control'] });
    });
    await expect(pageTab).toHaveAttribute('aria-selected', 'true');
    await expect(address).toHaveValue(pageAddress(file));

    // The address can be typed, and the file's own address copied from a link stays its document.
    await type(pageAddress(path.join(f.root, 'outside.html')));
    await expect(f.page.getByRole('tab', { name: /Outside page/ })).toHaveAttribute('aria-selected', 'true');
    await type(pageAddress(path.join(f.root, 'notes.md')));
    await expect(f.page.locator('.app-error, [role="alert"]').filter({ hasText: 'Only a web page file' })).toBeVisible();

    // A web archive is shown as Chromium shows it: content kept, scripts off.
    await type(pageAddress(path.join(f.root, 'saved.mhtml')));
    await expect(f.page.getByRole('tab', { name: /Saved archive/ })).toHaveAttribute('aria-selected', 'true');
    await expect(address).toHaveValue(pageAddress(path.join(f.root, 'saved.mhtml')));
    // The archive's own script did not run (it would have renamed the page); the page is read from a world of its own.
    expect(await f.app.evaluate(({ webContents }) => webContents.getAllWebContents().find(wc => /saved\.mhtml$/.test(wc.getURL()))!
      .executeJavaScriptInIsolatedWorld(990, [{ code: '[document.getElementById("kept").textContent, document.title]' }]))).toEqual(['Archived text', 'Saved archive']);

    // A website cannot reach a page file, even when it has learned the address the file loads from.
    const web = `${f.origin}/first`;
    await type(web);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => evaluatePage(f.app, web, 'document.readyState')).toBe('complete');
    expect(await evaluatePage(f.app, web, `fetch(${JSON.stringify(internal)}).then(() => 'read', () => 'blocked')`)).toBe('blocked');
    expect(await evaluatePage(f.app, web, `fetch(${JSON.stringify(fileAddress(file))}).then(() => 'read', () => 'blocked')`)).toBe('blocked');
    await evaluatePage(f.app, web, `(() => { for (const src of ${JSON.stringify([internal, fileAddress(file)])}) { const frame = document.createElement('iframe'); frame.className = 'probe'; frame.src = src; document.body.append(frame); } return true; })()`);
    await f.page.waitForTimeout(1500);
    expect(await f.app.evaluate(({ webContents }, web) => webContents.getAllWebContents().find(wc => wc.getURL() === web)!
      .mainFrame.framesInSubtree.map(frame => frame.url).filter(url => /^(setdown-local|file):/.test(url)), web)).toEqual([]);
    await evaluatePage(f.app, web, `location.href = ${JSON.stringify(internal)}; true`);
    await evaluatePage(f.app, web, `setTimeout(() => { location.href = ${JSON.stringify(fileAddress(file))}; }, 300); true`);
    await f.page.waitForTimeout(1500);
    await expect(address).toHaveValue(web);
    expect(await evaluatePage(f.app, web, 'document.title')).toBe('Research page');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});
