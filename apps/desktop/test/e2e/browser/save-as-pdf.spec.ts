import { expect, test } from '@playwright/test';
import { readFile, rm } from 'node:fs/promises';

import { fixture, chooseNativeMenu, pageContextMenu } from '../../support/browser/browser-fixture';

const head = (file: string) => readFile(file).then(data => data.subarray(0, 5).toString()).catch(() => '');

// One command, one name, one place: the address-bar button before the view toggle, File ▸ Save as PDF…
// and the surface's own menu, on every tab that can become a PDF.
test('Save as PDF is the same button, menu row and context row on a document, a web page and its reader', async () => {
  const f = await fixture();
  try {
    const target = test.info().outputPath('saved.pdf');
    await f.app.evaluate(({ dialog }, target) => {
      const titles: string[] = (globalThis as { savePdfTitles?: string[] }).savePdfTitles = [];
      dialog.showSaveDialog = (async (_owner: unknown, options: Electron.SaveDialogOptions) => { titles.push(String(options.title)); return { canceled: false, filePath: target }; }) as typeof dialog.showSaveDialog;
    }, target);
    const button = f.page.getByRole('button', { name: 'Save as PDF', exact: true });
    const saved = async () => { await expect.poll(() => head(target), { timeout: 30_000 }).toBe('%PDF-'); await expect(button).toBeEnabled(); await rm(target); };
    const menu = () => f.page.evaluate(async () => Object.fromEntries((await window.marktex.getApplicationMenu('application-menu-file'))
      .filter(row => ['menu-export-pdf', 'menu-print-web'].includes(row.id)).map(row => [row.id, `${row.label}${row.enabled ? '' : ' (off)'}`])));
    const edges = async (name: string) => { const box = (await f.page.getByRole('button', { name, exact: true }).boundingBox())!; return { left: box.x, right: box.x + box.width }; };

    // A Markdown document: the button is the last thing before the reader/editor switch.
    await expect(button).toBeVisible();
    expect((await edges('Save as PDF')).right).toBeLessThanOrEqual((await edges('Switch to Editor')).left);
    expect(await menu()).toEqual({ 'menu-export-pdf': 'Save as PDF…', 'menu-print-web': 'Print… (off)' });
    await button.click(); await saved();
    await f.page.getByRole('button', { name: 'Switch to Editor', exact: true }).click();
    await expect(f.page.getByRole('button', { name: 'Switch to Reader', exact: true })).toBeVisible();
    await expect(button).toBeVisible();
    await button.click(); await saved();

    // A web page: the same button, before the reader switch, writes the page as it prints.
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article`);
    await expect(f.page.getByRole('tab', { name: /Long article/ })).toBeVisible();
    await expect(button).toBeEnabled();
    const live = await edges('Save as PDF');
    expect(live.right).toBeLessThanOrEqual((await edges('Enter reader mode')).left);
    expect((await edges('Enter reader mode')).right).toBeLessThanOrEqual((await edges('Zoom website out')).left);
    await expect.poll(menu).toEqual({ 'menu-export-pdf': 'Save as PDF…', 'menu-print-web': 'Print…' });
    await button.click(); await saved();
    await f.page.evaluate(() => window.marktex.executeApplicationMenuItem('menu-export-pdf')); await saved();
    await pageContextMenu(f.app, f.origin, 'h1'); await chooseNativeMenu(f.app, ['Save as PDF…']); await saved();

    // Reader mode: the button has not moved, and now writes the article.
    await f.page.getByRole('button', { name: 'Enter reader mode', exact: true }).click();
    await expect(f.page.getByRole('region', { name: 'Reader mode', exact: true })).toBeVisible();
    expect(await edges('Save as PDF')).toEqual(live);
    await expect.poll(menu).toEqual({ 'menu-export-pdf': 'Save as PDF…', 'menu-print-web': 'Print…' });
    await button.click(); await saved();

    // Every one of those dialogs carried the command's name.
    const titles = await f.app.evaluate(() => (globalThis as { savePdfTitles?: string[] }).savePdfTitles);
    expect(titles).toHaveLength(6);
    expect(new Set(titles)).toEqual(new Set(['Save as PDF']));
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

// The switch before zoom has one key on every tab. On a document it is reader ↔ editor; on a website, page ↔ reader.
test('View ▸ Toggle Reader / Editor (Ctrl+E) switches a web page to its reader and back', async () => {
  const f = await fixture();
  try {
    const toggle = () => f.page.evaluate(async () => (await window.marktex.getApplicationMenu('application-menu-view')).find(row => row.id === 'menu-toggle-surface')?.enabled);
    const run = () => f.page.evaluate(() => window.marktex.executeApplicationMenuItem('menu-toggle-surface'));
    const reader = f.page.getByRole('region', { name: 'Reader mode', exact: true });
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article`);
    await expect(f.page.getByRole('tab', { name: /Long article/ })).toBeVisible();
    const enter = f.page.getByRole('button', { name: 'Enter reader mode', exact: true });
    await expect(enter).toBeEnabled();
    await expect(enter).toHaveAttribute('title', 'Enter reader mode (Ctrl+E)');
    await expect.poll(toggle).toBe(true);
    await run();
    await expect(reader).toBeVisible();
    await expect(f.page.getByRole('button', { name: 'Exit reader mode', exact: true })).toHaveAttribute('title', 'Exit reader mode (Ctrl+E)');
    await expect.poll(toggle).toBe(true);
    await run();
    await expect(reader).toBeHidden();
    await expect(enter).toBeVisible();
    // The key itself, as the keyboard sends it: to the page while it has the keyboard, to the window while the reader does.
    const press = (target: 'page' | 'shell') => f.app.evaluate(({ BrowserWindow, webContents }, { target, origin }) => {
      const wc = target === 'shell' ? BrowserWindow.getAllWindows()[0].webContents : webContents.getAllWebContents().find(item => item.getURL() === `${origin}/article`)!;
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'e', modifiers: ['control'] });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'e', modifiers: ['control'] });
    }, { target, origin: f.origin });
    await press('page');
    await expect(reader).toBeVisible();
    await press('shell');
    await expect(reader).toBeHidden();
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});
