import { electron } from '../../support/electron/electron-app';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { disposeApplication, focusApplication, type TestApplication } from '../../support/electron/electron-app';
import { pngFixture } from '../../support/media/png-fixture';
import { openApplicationMenu } from '../../support/electron/application-menu';
import { nativeInput } from '../../support/electron/native-input';
import { carryFile, releaseFile, screenPoint } from '../../support/electron/native-file-drag';
import { FIRST_WEB_PAGE } from '../../support/browser/first-web-page';

const entry = (page: Page, name: string) => page.getByRole('treeitem', { name, exact: true });
const selected = (page: Page) => page.locator('.explorer-row[aria-selected="true"]');
const selectedNames = (page: Page) => selected(page).locator('.explorer-entry-name');
const within = async (locator: Locator, x = .5, y = .5) => { const box = (await locator.boundingBox())!; return { x: box.x + box.width * x, y: box.y + box.height * y }; };
/**
 * Explorer rows drag as OS file drags (file-drag.ts), which only the display's real pointer starts and carries.
 * Press on a row and carry it to a point of the window; the caller asserts the hover feedback, then releases.
 */
async function carry(app: TestApplication, page: Page, from: Locator, to: { x: number; y: number }) {
  const target = await screenPoint(app, page, to);
  return carryFile(await screenPoint(app, page, await within(from, .6)), target);
}
async function nativeFileDrag(page: Page, paths: string[], selector: string, drop = true) {
  await page.evaluate(() => {
    document.querySelector('#native-file-input')?.remove();
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'native-file-input' });
    input.hidden = true; document.body.append(input);
  });
  await page.locator('#native-file-input').setInputFiles(paths);
  expect(await page.evaluate(() => [...document.querySelector<HTMLInputElement>('#native-file-input')!.files!]
    .map(file => window.marktex.pathForFile(file)))).toEqual(paths);
  await page.locator(selector).evaluate((target, drop) => {
    const transfer = new DataTransfer();
    for (const file of document.querySelector<HTMLInputElement>('#native-file-input')!.files!) transfer.items.add(file);
    target.dispatchEvent(new DragEvent('dragover', { dataTransfer: transfer, bubbles: true, cancelable: true }));
    if (drop) target.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, drop);
}

test('external files import into the target folder and editor drops open every file without a covering overlay', async () => {
  const { root, app, page } = await launch();
  const external = await mkdtemp(path.join(os.tmpdir(), 'setdown-native-drop-'));
  const paths = ['first.txt', '한글 이름.txt'].map(name => path.join(external, name));
  for (const file of paths) await writeFile(file, path.basename(file));
  try {
    await nativeFileDrag(page, paths, '.editor-surface', false);
    const feedback = await page.locator('.shell').evaluate(shell => {
      const style = getComputedStyle(shell, '::after'); return { text: style.content, height: parseFloat(style.height) };
    });
    expect(feedback.text).toContain('Open files or folder'); expect(feedback.height).toBeLessThan(100);
    await nativeFileDrag(page, paths, '.explorer-row[data-path$="/destination"]');
    await expect.poll(() => readdir(path.join(root, 'destination'))).toEqual(paths.map(file => path.basename(file)).sort());
    await expect(page.locator('.shell')).not.toHaveClass(/is-folder-drop-target/);
    for (const file of paths) expect(await readFile(file, 'utf8')).toBe(path.basename(file));
    await nativeFileDrag(page, paths, '.editor-surface');
    for (const file of paths) await expect(page.locator('.document-tab').filter({ hasText: path.basename(file) })).toBeVisible();
    await expect(page.locator('.shell')).not.toHaveClass(/is-folder-drop-target/);
    await expect(page.locator('.tab-dirty')).toHaveCount(0);
    await nativeFileDrag(page, paths, '.editor-surface', false);
    await page.keyboard.press('Escape');
    await expect(page.locator('.shell')).not.toHaveClass(/is-folder-drop-target/);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); await rm(external, { recursive: true, force: true }); }
});
async function launch() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-selection-'));
  await mkdir(path.join(root, 'destination'));
  for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) await writeFile(path.join(root, name), `${name} original\n`);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', path.join(root, 'a.txt')], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  try {
  const page = await app.firstWindow();
  await page.evaluate(folder => window.marktex.restoreProjectFolder(folder), root);
  await page.reload();
  await page.getByRole('button', { name: 'Toggle Folder Tools' }).click();
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await expect(entry(page, 'a.txt')).toBeVisible();
  await focusApplication(app);
  return { root, app, page };
  } catch (error) { await disposeApplication(app); await rm(root, { recursive: true, force: true }); throw error; }
}

test('Explorer clipboard shortcuts, Edit menu, duplicate and cut use real files and invalidate on text copy', async () => {
  const { root, app, page } = await launch();
  try {
    await entry(page, 'a.txt').click({ modifiers: ['Control'] });
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a.txt']);
    await entry(page, 'a.txt').press('Control+c');
    await expect.poll(() => page.evaluate(() => window.marktex.explorer.clipboard())).toEqual({ paths: [path.join(root, 'a.txt')], cut: false });
    await entry(page, 'destination').click();
    await entry(page, 'destination').press('Control+v');
    await expect.poll(() => readdir(path.join(root, 'destination'))).toEqual(['a.txt']);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('a.txt original\n');

    // Main Edit-menu execution must use the tree target even after its button takes focus.
    await expect(selected(page)).toHaveAttribute('data-path', path.join(root, 'destination', 'a.txt'));
    await selected(page).focus();
    await openApplicationMenu(page, 'Edit');
    await page.getByRole('menuitem', { name: /^Copy\b/ }).click();
    await openApplicationMenu(page, 'Edit');
    await page.getByRole('menuitem', { name: /^Paste\b/ }).click();
    await expect.poll(() => readdir(path.join(root, 'destination'))).toEqual(['a copy.txt', 'a.txt']);
    await entry(page, 'a copy.txt').press('Control+d');
    await expect.poll(() => readdir(path.join(root, 'destination'))).toEqual(['a copy copy.txt', 'a copy.txt', 'a.txt']);
    await expect.poll(() => page.evaluate(() => window.marktex.explorer.clipboard())).toEqual({ paths: [path.join(root, 'destination', 'a.txt')], cut: false });
    await page.evaluate(() => window.marktex.explorer.clearClipboard());
    await expect.poll(() => page.evaluate(() => window.marktex.explorer.clipboard())).toEqual({ paths: [path.join(root, 'destination', 'a.txt')], cut: false });

    await entry(page, 'b.txt').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Cut\b/ }).click();
    await expect(entry(page, 'b.txt')).toHaveClass(/is-cut/);
    await app.evaluate(async ({ clipboard }) => { await clipboard.writeText('ordinary text'); });
    await expect.poll(() => page.evaluate(() => window.marktex.explorer.clipboard())).toBeNull();
    await entry(page, 'b.txt').click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: /^Paste\b/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    expect(await readFile(path.join(root, 'b.txt'), 'utf8')).toContain('original');

    await entry(page, 'b.txt').press('Control+x');
    await expect(entry(page, 'b.txt')).toHaveClass(/is-cut/);
    await entry(page, 'destination').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Paste\b/ }).click();
    await expect.poll(() => readdir(path.join(root, 'destination'))).toContain('b.txt');
    expect(await readdir(root)).not.toContain('b.txt');
    await expect.poll(() => page.evaluate(() => window.marktex.explorer.clipboard())).toBeNull();
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

/** What “Copy image” in a browser leaves on the clipboard: pixels, optionally the tag they came from, and no file. */
const copyImage = (app: TestApplication, png: Buffer, html?: string) => app.evaluate(async ({ clipboard, ClipboardItem }, { bytes, html }) => {
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([Buffer.from(bytes, 'base64')], { type: 'image/png' }), ...(html ? { 'text/html': html } : {}) })]);
}, { bytes: png.toString('base64'), html });
const pngSize = (bytes: Buffer) => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : null;

test('an image copied from a web page pastes into the Explorer as a new file, never over another, and Undo removes it', async () => {
  const { root, app, page } = await launch();
  const destination = path.join(root, 'destination');
  try {
    await app.evaluate(({ shell }) => {
      const { rm } = process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises');
      shell.trashItem = async file => { await rm(file, { recursive: true }); };
    });
    await copyImage(app, pngFixture(6, 4, [200, 40, 40]), '<meta charset="utf-8"><img src="https://example.com/media/cat%20photo.jpg?w=640" alt="A cat">');
    await expect.poll(() => page.evaluate(() => window.marktex.explorer.clipboard())).toEqual({ paths: [], cut: false, image: true });
    // The menu offers Paste for image data as it does for copied files.
    await entry(page, 'destination').click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: /^Paste\b/ })).toBeEnabled();
    await page.getByRole('menuitem', { name: /^Paste\b/ }).click();
    await expect.poll(() => readdir(destination)).toEqual(['cat photo.png']);
    expect(pngSize(await readFile(path.join(destination, 'cat photo.png')))).toEqual([6, 4]);
    await expect(selected(page)).toHaveAttribute('data-path', path.join(destination, 'cat photo.png'));
    await expect(page.locator('.project-error')).toHaveCount(0);

    // The same image again takes the next name; the first file is untouched.
    await writeFile(path.join(destination, 'cat photo.png'), 'KEEP');
    await entry(page, 'destination').click();
    await entry(page, 'destination').press('Control+v');
    await expect.poll(() => readdir(destination)).toEqual(['cat photo 2.png', 'cat photo.png']);
    expect(await readFile(path.join(destination, 'cat photo.png'), 'utf8')).toBe('KEEP');

    // A screenshot has no source name. Pasting onto a file targets that file's folder.
    await copyImage(app, pngFixture(3, 5, [40, 40, 200]));
    await entry(page, 'cat photo.png').click();
    await entry(page, 'cat photo.png').press('Control+v');
    await expect.poll(() => readdir(destination)).toEqual(['Pasted image.png', 'cat photo 2.png', 'cat photo.png']);
    expect(pngSize(await readFile(path.join(destination, 'Pasted image.png')))).toEqual([3, 5]);
    await expect(selected(page)).toHaveAttribute('data-path', path.join(destination, 'Pasted image.png'));

    await page.locator('.project-sidebar').getByRole('button', { name: 'More Actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Undo File Operation', exact: true }).click();
    await expect.poll(() => readdir(destination)).toEqual(['cat photo 2.png', 'cat photo.png']);

    // Text is neither files nor an image: the sidebar says what Paste needs, without IPC plumbing.
    await app.evaluate(async ({ clipboard }) => { await clipboard.writeText('ordinary text'); });
    await entry(page, 'destination').click();
    await entry(page, 'destination').press('Control+v');
    await expect(page.locator('.project-error')).toHaveText('Nothing to paste. Copy files or an image first.');
    expect(await readdir(destination)).toEqual(['cat photo 2.png', 'cat photo.png']);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('Explorer paste conflicts keep both explicitly and preserve existing destination contents', async () => {
  const { root, app, page } = await launch();
  try {
    await writeFile(path.join(root, 'destination', 'a.txt'), 'KEEP');
    await entry(page, 'a.txt').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Copy\b/ }).first().click();
    await entry(page, 'destination').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Paste\b/ }).click();
    await expect(page.getByRole('alertdialog')).toContainText('Some names already exist');
    await page.getByRole('button', { name: 'Keep Both', exact: true }).click();
    await expect.poll(() => readdir(path.join(root, 'destination'))).toEqual(['a copy.txt', 'a.txt']);
    expect(await readFile(path.join(root, 'destination', 'a.txt'), 'utf8')).toBe('KEEP');
    expect(await readFile(path.join(root, 'destination', 'a copy.txt'), 'utf8')).toContain('original');
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a copy.txt']);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('Explorer rename selects basename, respects composition, and retains selection across sidebar switches and refresh', async () => {
  const { root, app, page } = await launch();
  try {
    await entry(page, 'a.txt').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Rename\b/ }).click();
    const input = page.getByRole('textbox', { name: 'Rename entry', exact: true });
    await expect(input).toBeFocused();
    expect(await input.evaluate(node => [(node as HTMLInputElement).selectionStart, (node as HTMLInputElement).selectionEnd])).toEqual([0, 1]);
    await input.evaluate(node => {
      node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '가' }));
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
    });
    await expect(input).toBeVisible();
    await input.evaluate(node => node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '가' })));
    await input.pressSequentially('zeta'); await input.press('Enter');
    await expect(entry(page, 'zeta.txt')).toBeVisible();
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['zeta.txt']);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['zeta.txt']);
    await writeFile(path.join(root, 'external.txt'), 'external');
    await expect(entry(page, 'external.txt')).toBeVisible();
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['zeta.txt']);
    await entry(page, 'zeta.txt').press('b');
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['b.txt']);

    // A real input owns Copy; it must not replace the pending file clipboard.
    await entry(page, 'b.txt').press('F2');
    const rename = page.getByRole('textbox', { name: 'Rename entry' });
    await rename.fill('plain-text.txt'); await rename.press('Control+a'); await rename.press('Control+c');
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('plain-text.txt');
    await expect.poll(() => page.evaluate(() => window.marktex.explorer.clipboard())).toBeNull();
    await rename.press('Escape');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('a failed OS trash operation keeps the unsaved tab, text and selection', async () => {
  const { root, app, page } = await launch();
  try {
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await editor.pressSequentially('KEEP_UNSAVED');
    await app.evaluate(({ shell }) => { shell.trashItem = async () => { throw new Error('Simulated OS trash failure'); }; });
    await entry(page, 'a.txt').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Move to Trash/ }).click();
    await page.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await page.getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(page.locator('.project-error')).toContainText('Simulated OS trash failure');
    await expect(page.getByRole('tab', { name: /a\.txt/ })).toBeVisible();
    await expect(page.locator('.view-lines')).toContainText('KEEP_UNSAVED');
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a.txt']);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('a.txt original\n');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('Explorer modifier and keyboard selection, context actions, and a real multi-file folder drop preserve dirty text', async () => {
  const { root, app, page } = await launch();
  try {
    await expect(page.getByRole('tree')).toHaveAttribute('aria-multiselectable', 'true');
    await entry(page, 'b.txt').click();
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['b.txt']);
    await entry(page, 'a.txt').click();
    await entry(page, 'c.txt').click({ modifiers: ['Control'] });
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a.txt', 'c.txt']);
    // A click only selects, with a modifier or without one; it opens nothing.
    await expect(page.locator('.tab-name')).toHaveText(['a.txt']);
    await entry(page, 'b.txt').click({ modifiers: ['Shift'] });
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['b.txt', 'c.txt']);
    await entry(page, 'd.txt').click({ modifiers: ['Shift'] });
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['c.txt', 'd.txt']);
    await entry(page, 'c.txt').click({ modifiers: ['Control'] });
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['d.txt']);
    await entry(page, 'b.txt').press('Home');
    await page.keyboard.press('Control+a');
    await expect(selected(page)).toHaveCount(await page.locator('.explorer-row').count());
    await page.keyboard.press('Escape'); await expect(selected(page)).toHaveCount(0);
    await entry(page, 'a.txt').press('Space');
    await entry(page, 'a.txt').press('Shift+ArrowDown');
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a.txt', 'b.txt']);
    await entry(page, 'b.txt').click({ button: 'right' });
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a.txt', 'b.txt']);
    await expect(page.getByRole('menuitem', { name: /^Rename/ })).toHaveCount(0);
    await page.getByRole('menuitem', { name: /^Move to Trash/ }).click();
    await expect(page.getByRole('alertdialog')).toContainText('2 items');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a.txt', 'b.txt']);
    await entry(page, 'a.txt').press('Enter');
    await expect(page.locator('.tab-name')).toHaveText(['a.txt', 'b.txt']);
    await page.getByRole('tab', { name: /a\.txt/ }).click();
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await editor.pressSequentially('UNSAVED_SELECTION');
    // A press on one of the selected rows carries them all; the folder under the pointer shows that it takes them.
    const over = await carry(app, page, entry(page, 'b.txt'), await within(entry(page, 'destination')));
    await expect(entry(page, 'destination')).toHaveClass(/is-drop-target/);
    await releaseFile(over);
    await expect.poll(() => readdir(path.join(root, 'destination'))).toEqual(['a.txt', 'b.txt']);
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a.txt', 'b.txt']);
    await expect(entry(page, 'destination')).not.toHaveClass(/is-drop-target/);
    await expect(page.getByRole('tab', { name: /a\.txt/ })).toHaveAttribute('title', path.join(root, 'destination', 'a.txt'));
    await expect(page.locator('.view-lines')).toContainText('UNSAVED_SELECTION');
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (...args: unknown[]) => {
        (globalThis as typeof globalThis & { moveSaveDialog: unknown }).moveSaveDialog = args.at(-1);
        return { response: 0, checkboxChecked: false };
      };
    });
    await editor.press('Control+s');
    await expect.poll(() => readFile(path.join(root, 'destination', 'a.txt'), 'utf8')).toContain('UNSAVED_SELECTION');
    expect(await app.evaluate(() => (globalThis as typeof globalThis & { moveSaveDialog: unknown }).moveSaveDialog)).toBeUndefined();
    expect((await readdir(root)).includes('a.txt')).toBe(false);
    await page.screenshot({ path: test.info().outputPath('selection-moved.png') });
  } finally { await nativeInput({ button: 'up' }).catch(() => {}); await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('Explorer batch conflicts leave all sources and destination contents intact', async () => {
  const { root, app, page } = await launch();
  try {
    await writeFile(path.join(root, 'destination', 'b.txt'), 'DO NOT OVERWRITE');
    await entry(page, 'a.txt').click(); await entry(page, 'b.txt').click({ modifiers: ['Control'] });
    const over = await carry(app, page, entry(page, 'b.txt'), await within(entry(page, 'destination')));
    await expect(entry(page, 'destination')).toHaveClass(/is-drop-target/);
    await releaseFile(over);
    await expect(page.locator('.project-error')).toContainText('already exists');
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('a.txt original\n');
    expect(await readFile(path.join(root, 'b.txt'), 'utf8')).toBe('b.txt original\n');
    expect(await readFile(path.join(root, 'destination', 'b.txt'), 'utf8')).toBe('DO NOT OVERWRITE');
    expect(await readdir(path.join(root, 'destination'))).toEqual(['b.txt']);
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['a.txt', 'b.txt']);
  } finally { await nativeInput({ button: 'up' }).catch(() => {}); await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('dropping selected files on tab-strip padding opens every file in order as a pinned tab', async () => {
  const { root, app, page } = await launch();
  try {
    await entry(page, 'b.txt').click({ modifiers: ['Control'] });
    await entry(page, 'd.txt').click({ modifiers: ['Shift'] });
    await expect(selected(page).locator('.explorer-entry-name')).toHaveText(['b.txt', 'c.txt', 'd.txt']);
    const strip = page.locator('.tab-strip');
    const box = (await strip.boundingBox())!;
    expect(await strip.evaluate(node => getComputedStyle(node).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
    // Past the only tab the strip is unused space: a drop there inserts like a drop on a tab.
    const lastTab = (await page.locator('.document-tab').last().boundingBox())!;
    expect(box.x + box.width / 2).toBeGreaterThan(lastTab.x + lastTab.width + 20);
    const over = await carry(app, page, entry(page, 'c.txt'), { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await expect(page.locator('.tab-drop-indicator')).toBeVisible();
    await releaseFile(over);
    await expect(page.locator('.tab-name')).toHaveText(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
    await expect(page.locator('.document-tab[data-preview="true"]')).toHaveCount(0);
    await expect(page.locator('.editor-group')).toHaveCount(1);
    await expect(page.locator('.tab-drop-indicator')).toBeHidden();
    await expect(page.locator('.shell')).not.toHaveClass(/is-tab-dragging/);
    // The files were opened, not moved or copied.
    expect((await readdir(root)).filter(name => name.endsWith('.txt'))).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
  } finally { await nativeInput({ button: 'up' }).catch(() => {}); await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('one click selects a file and a double click opens it; choosing single-click opening brings the preview tab back', async () => {
  const { root, app, page } = await launch();
  try {
    const tabs = page.locator('.tab-name');
    await entry(page, 'b.txt').click();
    await expect(selectedNames(page)).toHaveText(['b.txt']);
    await expect(entry(page, 'b.txt')).toBeFocused();
    await entry(page, 'c.txt').click();
    await expect(selectedNames(page)).toHaveText(['c.txt']);
    await expect(tabs).toHaveText(['a.txt']);
    // The second click of a double click opens the file in a tab that stays; so do Enter and a middle click.
    await entry(page, 'c.txt').dblclick();
    await expect(tabs).toHaveText(['a.txt', 'c.txt']);
    await expect(page.getByRole('tab', { name: /c\.txt/ })).toHaveAttribute('aria-selected', 'true');
    await entry(page, 'b.txt').click();
    await expect(page.getByRole('tab', { name: /c\.txt/ })).toHaveAttribute('aria-selected', 'true');
    await entry(page, 'b.txt').press('Enter');
    await expect(tabs).toHaveText(['a.txt', 'c.txt', 'b.txt']);
    await entry(page, 'd.txt').click({ button: 'middle' });
    await expect(tabs).toHaveText(['a.txt', 'c.txt', 'b.txt', 'd.txt']);
    await expect(page.locator('.document-tab[data-preview="true"]')).toHaveCount(0);

    // A folder opens and closes on one click and is selected by it. Its arrow opens and closes it and leaves the selection alone.
    await writeFile(path.join(root, 'destination', 'inner.txt'), 'inner\n');
    const folder = entry(page, 'destination');
    await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    await expect(entry(page, 'inner.txt')).toBeVisible();
    await expect(selectedNames(page)).toHaveText(['destination']);
    await entry(page, 'a.txt').click();
    const arrow = folder.locator('.tree-chevron');
    // The arrow stands in the indentation, to the left of the row it belongs to.
    expect((await arrow.boundingBox())!.x + (await arrow.boundingBox())!.width / 2).toBeLessThan((await folder.boundingBox())!.x);
    await arrow.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await expect(selectedNames(page)).toHaveText(['a.txt']);
    await arrow.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    await expect(selectedNames(page)).toHaveText(['a.txt']);

    // The other click policy (as file managers offer it): the first click shows the file in the replaceable preview tab.
    await page.locator('.project-sidebar').getByRole('button', { name: 'More Actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open Files with a Single Click', exact: true }).click();
    await entry(page, 'inner.txt').click();
    await expect(page.getByRole('tab', { name: /inner\.txt/ })).toHaveAttribute('data-preview', 'true');
    await expect(tabs).toHaveText(['a.txt', 'c.txt', 'b.txt', 'd.txt', 'inner.txt']);
    // The choice is kept, and can be taken back.
    await page.reload();
    await expect(entry(page, 'a.txt')).toBeVisible();
    await page.locator('.project-sidebar').getByRole('button', { name: 'More Actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open Files with a Double Click', exact: true }).click();
    const count = await tabs.count();
    await entry(page, 'a.txt').click();
    await entry(page, 'd.txt').click();
    await expect(selectedNames(page)).toHaveText(['d.txt']);
    await expect(tabs).toHaveCount(count);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('a box drawn from the indentation, from the room below the rows or from a folder arrow selects the rows it touches', async () => {
  const { root, app, page } = await launch();
  try {
    const tree = page.getByRole('tree'), marquee = page.locator('.explorer-marquee');
    const area = (await tree.boundingBox())!;
    const rowBox = async (name: string) => (await entry(page, name).boundingBox())!;
    const middle = async (name: string) => { const box = await rowBox(name); return box.y + box.height / 2; };
    const b = await rowBox('b.txt'), d = await rowBox('d.txt');
    // A row begins at its icon: the indentation to its left is the tree's own, at every depth.
    expect(b.x - area.x).toBeGreaterThanOrEqual(16);
    const indent = area.x + 6;
    expect(await page.evaluate(point => document.elementFromPoint(point.x, point.y)?.id, { x: indent, y: await middle('b.txt') })).toBe('project-explorer-tree');
    // A click there is a click on the background.
    await entry(page, 'a.txt').click();
    await expect(selectedNames(page)).toHaveText(['a.txt']);
    await page.mouse.click(indent, await middle('b.txt'));
    await expect(selected(page)).toHaveCount(0);

    // A drag from there draws a box: it selects the rows it touches and opens none of them.
    await page.mouse.move(indent, await middle('b.txt')); await page.mouse.down();
    await page.mouse.move(area.x + 110, await middle('d.txt'), { steps: 4 });
    await expect(marquee).toBeVisible();
    await expect(selectedNames(page)).toHaveText(['b.txt', 'c.txt', 'd.txt']);
    await expect.poll(async () => {
      const box = (await marquee.boundingBox())!;
      return [box.x - indent, box.y - await middle('b.txt'), box.x + box.width - (area.x + 110), box.y + box.height - await middle('d.txt')].every(gap => Math.abs(gap) <= 1.5);
    }).toBe(true);
    await page.screenshot({ path: test.info().outputPath('explorer-marquee.png') });
    await page.mouse.up();
    await expect(marquee).toHaveCount(0);
    // The release is not a click on the background: the selection stands, and nothing was opened.
    await expect(selectedNames(page)).toHaveText(['b.txt', 'c.txt', 'd.txt']);
    await expect(page.locator('.tab-name')).toHaveText(['a.txt']);
    // The keyboard continues from the box: its far end is the anchor, the row under the pointer has the focus.
    await expect(entry(page, 'd.txt')).toBeFocused();
    await page.keyboard.press('Shift+ArrowUp');
    await expect(selectedNames(page)).toHaveText(['b.txt', 'c.txt']);
    await page.keyboard.press('Delete');
    await expect(page.getByRole('alertdialog')).toContainText('2 items');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    // From the room below the rows, upwards. Ctrl toggles what the box touches, Shift adds it, Escape gives the selection back.
    const below = { x: area.x + 150, y: d.y + d.height + 60 };
    const sweep = async (name: string) => {
      await page.mouse.move(below.x, below.y); await page.mouse.down();
      await page.mouse.move(area.x + 60, await middle(name), { steps: 4 });
      await expect(marquee).toBeVisible();
    };
    await sweep('d.txt');
    await expect(selectedNames(page)).toHaveText(['d.txt']);
    await page.mouse.up();
    await page.keyboard.down('Control');
    await sweep('c.txt');
    await expect(selectedNames(page)).toHaveText(['c.txt']);
    await page.mouse.up(); await page.keyboard.up('Control');
    await page.keyboard.down('Shift');
    await sweep('d.txt');
    await expect(selectedNames(page)).toHaveText(['c.txt', 'd.txt']);
    await page.mouse.up(); await page.keyboard.up('Shift');
    await sweep('a.txt');
    await expect(selectedNames(page)).toHaveText(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
    await page.keyboard.press('Escape');
    await expect(marquee).toHaveCount(0);
    await expect(selectedNames(page)).toHaveText(['c.txt', 'd.txt']);
    await page.mouse.up();
    await expect(selectedNames(page)).toHaveText(['c.txt', 'd.txt']);

    // A folder's arrow lies in the indentation: a press on it that moves draws a box and leaves the folder as it is.
    const folder = entry(page, 'destination'), arrow = (await folder.locator('.tree-chevron').boundingBox())!;
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await page.mouse.move(arrow.x + arrow.width / 2, arrow.y + arrow.height / 2); await page.mouse.down();
    await page.mouse.move(area.x + 90, await middle('a.txt'), { steps: 4 });
    await expect(marquee).toBeVisible();
    await expect(selectedNames(page)).toHaveText(['destination', 'a.txt']);
    await page.mouse.up();
    await expect(marquee).toHaveCount(0);
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await expect(selectedNames(page)).toHaveText(['destination', 'a.txt']);
    expect((await readdir(root)).filter(name => name.endsWith('.txt'))).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
  } finally { await page.mouse.up().catch(() => {}); await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('Explorer rows carry real files onto a web page, and their documents open in the group of a preview they are dropped on', async () => {
  test.setTimeout(120_000);
  // While Electron runs an OS drag the main process answers nothing, so the page reports its own hover.
  let hovered = false;
  const server = createServer((request, response) => {
    if (request.url === '/over') { hovered = true; response.end(); return; }
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><title>Drop page</title><body style="margin:0;height:100vh"><script>
      let over = false;
      addEventListener('dragover', event => { event.preventDefault(); if (!over) { over = true; void fetch('/over'); } });
      addEventListener('drop', async event => {
        event.preventDefault();
        const files = [...event.dataTransfer.files];
        const texts = await Promise.all(files.map(file => file.text()));
        document.title = 'dropped ' + files.map((file, index) => file.name + '=' + texts[index].trim()).sort().join(',');
      });
    </script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { root, app, page } = await launch();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('dialog', dialog => { errors.push(`dialog: ${dialog.message()}`); void dialog.dismiss(); });
  try {
    // A Markdown preview on the left, a web page in a second group on the right.
    await writeFile(path.join(root, 'reader.md'), '# Reader\n\nA native preview.\n');
    await entry(page, 'reader.md').dblclick();
    await expect(page.getByRole('tab', { name: /reader\.md/ })).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(url => window.marktex.openLink(url), `http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    const web = page.getByRole('tab', { name: /Drop page/ });
    await expect(web).toHaveAttribute('aria-selected', 'true', FIRST_WEB_PAGE);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await web.dispatchEvent('dragstart', { dataTransfer: transfer });
    const body = (await page.locator('.group-body').first().boundingBox())!;
    const edge = { clientX: body.x + body.width * .98, clientY: body.y + body.height / 2, dataTransfer: transfer };
    await page.locator('.group-body').first().dispatchEvent('dragover', edge);
    await page.locator('.group-body').first().dispatchEvent('drop', edge);
    await web.dispatchEvent('dragend', { dataTransfer: transfer });
    await transfer.dispose();
    const left = page.locator('.editor-group').first(), right = page.locator('.editor-group').nth(1);
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await expect(right.getByRole('tab', { name: /Drop page/ })).toHaveAttribute('aria-selected', 'true');
    await expect(left.getByRole('tab', { name: /reader\.md/ })).toHaveAttribute('aria-selected', 'true');
    await expect(right).toHaveClass(/focused/);
    const visibleViews = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter(view => view.getVisible()).length);
    await expect.poll(visibleViews).toBe(2);

    // The page receives the selected files themselves: a web page cannot read anything else of a drag.
    const title = () => app.evaluate(({ webContents }) => webContents.getAllWebContents()
      .find(contents => contents.getURL().startsWith('http://127.0.0.1'))?.getTitle());
    await entry(page, 'b.txt').click();
    await entry(page, 'c.txt').click({ modifiers: ['Control'] });
    let over = await carry(app, page, entry(page, 'c.txt'), await within(right.locator('.group-body')));
    await expect.poll(() => hovered).toBe(true);
    // The page stays live under the drag: nothing covers or freezes it.
    await expect(page.locator('.group-body[data-browser-frozen="true"]')).toHaveCount(0);
    await releaseFile(over);
    await expect.poll(title).toBe('dropped b.txt=b.txt original,c.txt=c.txt original');
    await expect(page.locator('.shell')).not.toHaveClass(/is-tab-dragging/);
    await expect(page.getByRole('tab')).toHaveCount(3);
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await expect(selectedNames(page)).toHaveText(['b.txt', 'c.txt']);
    expect((await readdir(root)).filter(name => name.endsWith('.txt'))).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);

    // Dropped on the Markdown preview of the other group, a document opens in that group, never first in the
    // focused one. A folder carried with it stays what it is: the project folder does not change.
    await page.evaluate(() => {
      const observed: string[] = [];
      const record = () => document.querySelectorAll<HTMLElement>('.editor-group').forEach(group => {
        if ([...group.querySelectorAll('.tab-name')].some(tab => tab.textContent === 'd.txt')) {
          const id = group.dataset.groupId ?? '';
          if (observed.at(-1) !== id) observed.push(id);
        }
      });
      new MutationObserver(record).observe(document.querySelector('.editor-area')!, { subtree: true, childList: true, characterData: true });
      (window as typeof window & { droppedTabGroups?: string[] }).droppedTabGroups = observed;
    });
    const leftId = await left.getAttribute('data-group-id');
    await entry(page, 'destination').click();
    await entry(page, 'd.txt').click({ modifiers: ['Control'] });
    await expect(selectedNames(page)).toHaveText(['destination', 'd.txt']);
    over = await carry(app, page, entry(page, 'd.txt'), await within(left.locator('.group-body'), .5, .8));
    // The preview takes the drop itself and shows nothing in the shell; give it the pointer for a moment, as a hand does.
    await page.waitForTimeout(400);
    await releaseFile(over);
    await expect(left.getByRole('tab', { name: /d\.txt/ })).toHaveAttribute('aria-selected', 'true');
    await expect(left.locator('.tab-name')).toHaveText(['a.txt', 'reader.md', 'd.txt']);
    // The page's tab, named by the title the page gave itself at the first drop, is still the only one on the right.
    await expect(right.locator('.tab-name')).toHaveText([/^dropped b\.txt=/]);
    await expect(page.locator('.editor-group')).toHaveCount(2);
    expect(await page.evaluate(() => (window as typeof window & { droppedTabGroups?: string[] }).droppedTabGroups)).toEqual([leftId]);
    await expect(page.locator('.explorer-root strong')).toHaveText(path.basename(root).toUpperCase());
    await expect(entry(page, 'a.txt')).toBeVisible();
    await expect(page.locator('.shell')).not.toHaveClass(/is-tab-dragging/);
    expect(await readdir(path.join(root, 'destination'))).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await nativeInput({ button: 'up' }).catch(() => {});
    await page.screenshot({ path: test.info().outputPath('explorer-drag.png') }).catch(() => {});
    await disposeApplication(app); server.close(); await rm(root, { recursive: true, force: true });
  }
});

test('an Explorer file dropped on the lower half of an editor opens in a new group below it, never first in the focused group', async () => {
  const { root, app, page } = await launch();
  try {
    await page.evaluate(() => {
      const observed: string[] = [];
      const record = () => document.querySelectorAll<HTMLElement>('.editor-group').forEach(group => {
        if ([...group.querySelectorAll('.tab-name')].some(tab => tab.textContent === 'c.txt')) {
          const id = group.dataset.groupId ?? '';
          if (observed.at(-1) !== id) observed.push(id);
        }
      });
      new MutationObserver(record).observe(document.querySelector('.editor-area')!, { subtree: true, childList: true, characterData: true });
      (window as typeof window & { droppedTabGroups?: string[] }).droppedTabGroups = observed;
    });
    const first = page.locator('.editor-group').first(), firstId = await first.getAttribute('data-group-id');
    await entry(page, 'c.txt').click();
    const over = await carry(app, page, entry(page, 'c.txt'), await within(first.locator('.group-body'), .5, .8));
    await expect(page.locator('.group-drop-overlay')).toBeVisible();
    await expect(page.locator('.shell')).toHaveClass(/is-tab-dragging/);
    await releaseFile(over);
    await expect(page.getByRole('tab', { name: /c\.txt/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.editor-group')).toHaveCount(2);
    const opened = page.locator('.editor-group').filter({ has: page.getByRole('tab', { name: /c\.txt/ }) });
    const openedId = await opened.getAttribute('data-group-id');
    expect(openedId).not.toBe(firstId);
    expect(await page.evaluate(() => (window as typeof window & { droppedTabGroups?: string[] }).droppedTabGroups)).toEqual([openedId]);
    const above = (await page.locator(`.editor-group[data-group-id="${firstId}"]`).boundingBox())!, under = (await opened.boundingBox())!;
    expect(under.x).toBeCloseTo(above.x, 0);
    expect(under.width).toBeCloseTo(above.width, 0);
    expect(under.y).toBeGreaterThan(above.y);
    await expect(page.locator('.group-drop-overlay')).toBeHidden();
    await expect(page.locator('.shell')).not.toHaveClass(/is-tab-dragging/);
    expect((await readdir(root)).filter(name => name.endsWith('.txt'))).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
  } finally { await nativeInput({ button: 'up' }).catch(() => {}); await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});
