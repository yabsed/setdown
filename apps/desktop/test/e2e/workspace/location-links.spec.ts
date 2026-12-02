import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WebContentsView } from 'electron';
import { disposeApplication, electron, focusApplication, type TestApplication } from '../../support/electron/electron-app';
import { chooseNativeMenu } from '../../support/browser/browser-fixture';

/** A file two folders below a temporary HOME, opened as the only tab. */
async function launch(): Promise<{ root: string; home: string; alpha: string; file: string; app: TestApplication; page: Page }> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'setdown-location-links-')));
  const home = path.join(root, 'home'), alpha = path.join(home, 'Projects', 'alpha'), file = path.join(alpha, 'build.txt');
  await mkdir(path.join(alpha, 'notes'), { recursive: true });
  await writeFile(file, 'build notes\n');
  await writeFile(path.join(alpha, 'data.csv'), 'a,b\n');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', file], env: { ...env, HOME: home, SHELL: '/bin/bash', XDG_CONFIG_HOME: path.join(root, 'config'),
    XDG_DATA_HOME: path.join(root, 'data'), SETDOWN_NATIVE_DIALOGS: '0' } });
  const page = await app.firstWindow();
  await focusApplication(app);
  await expect(page.getByRole('tab', { name: /build\.txt/ })).toHaveAttribute('aria-selected', 'true');
  return { root, home, alpha, file, app, page };
}
const bar = (page: Page) => page.locator('.editor-group.focused .location-bar');
const address = (page: Page) => bar(page).locator('input');
const links = (page: Page) => bar(page).locator('.location-links a');
const link = (page: Page, name: string) => links(page).filter({ hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
const list = (page: Page) => page.locator('.folder-content:not(.inactive) [data-folder-list]');
const labels = (page: Page) => list(page).locator('.folder-row .folder-label').allTextContents();
const selected = (page: Page) => list(page).locator('[role="option"][aria-selected="true"] .folder-label').allTextContents();
const tabs = (page: Page) => page.locator('.tab-strip .tab-name');
/** Where the last name in the address is: the name of the file or folder itself, which is not a link. */
const own = (page: Page) => bar(page).locator('.location-links .own-name');
const ownName = (page: Page) => own(page).evaluate(element => {
  const rect = element.getBoundingClientRect(); return { x: rect.right - 8, y: rect.top + rect.height / 2 };
});
/** A point on a letter in the middle of a name, in the half of the letter nearer to its start, and that letter's place in the address. */
const letterOf = (name: Locator) => name.evaluate(element => {
  const strip = element.closest('.location-links')!, text = element.firstChild as Text, index = Math.floor(text.length / 2);
  const letter = document.createRange(); letter.setStart(text, index); letter.setEnd(text, index + 1);
  const lead = document.createRange(); lead.setStart(strip, 0); lead.setEnd(text, index);
  const box = letter.getBoundingClientRect();
  return { x: box.left + box.width * 0.25, y: box.top + box.height / 2, at: lead.toString().length };
});
/** What the address field shows: how far its text is scrolled, as the links or as the field being edited. */
const scrolled = (page: Page) => bar(page).evaluate(element => {
  const strip = element.querySelector('.location-links'), input = element.querySelector('input')!;
  return Math.round(strip ? strip.scrollLeft : input.scrollLeft);
});
/** The largest difference in any colour channel between two screenshots of one size. */
const difference = (app: TestApplication, first: Buffer, second: Buffer) => app.evaluate(({ nativeImage }, images) => {
  const [a, b] = images.map(image => nativeImage.createFromBuffer(Buffer.from(image, 'base64')).toBitmap());
  let worst = a.length === b.length ? 0 : 255;
  for (let index = 0; index < Math.min(a.length, b.length); index++) worst = Math.max(worst, Math.abs(a[index] - b[index]));
  return worst;
}, [first.toString('base64'), second.toString('base64')]);
/** One element as the window draws it. Playwright's own screenshot takes the pointer off the page, and with it the hover. */
const drawn = async (app: TestApplication, target: Locator) => {
  const box = (await target.boundingBox())!;
  return Buffer.from(await app.evaluate(async ({ BrowserWindow }, rect) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(rect)).toPNG().toString('base64'),
    { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width), height: Math.ceil(box.height) }), 'base64');
};
const menuViews = (app: TestApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
  .filter(view => view.getVisible() && (view as WebContentsView).webContents.getURL().includes('menu-overlay=1')).length);
/** Opens a folder name's menu. It opens at the name, in the native menu layer. */
const openMenu = async (app: TestApplication, name: Locator) => { await name.click({ button: 'right' }); await expect.poll(() => menuViews(app)).toBe(1); };
const choose = async (app: TestApplication, name: Locator, label: string) => {
  await openMenu(app, name); await chooseNativeMenu(app, [label]); await expect.poll(() => menuViews(app)).toBe(0);
};

test('each folder in a file address has a menu that takes the tab to that folder', async () => {
  const { root, home, alpha, file, app, page } = await launch();
  try {
    // The address reads as it always did; the folders above the file are links and the file is not.
    await expect(address(page)).toHaveValue(`file://${file}`);
    await expect(bar(page).locator('.location-links')).toHaveText(`file://${file}`, { useInnerText: true });
    await expect(links(page)).toHaveText(['/', ...alpha.split('/').filter(Boolean)]);
    // The links are drawn where the field draws its text: nothing moves when the address is edited. A glyph may
    // land on the neighbouring quarter pixel; text one pixel off would differ by its whole contrast.
    await page.mouse.move(5, 300);
    const field = bar(page).locator('.location-field');
    const linked = await field.screenshot();
    await field.evaluate(element => { element.classList.remove('linked'); element.querySelector<HTMLElement>('.location-links')!.style.visibility = 'hidden'; });
    const plain = await field.screenshot();
    await field.evaluate(element => { element.classList.add('linked'); element.querySelector<HTMLElement>('.location-links')!.style.visibility = ''; });
    expect(await difference(app, linked, plain)).toBeLessThan(96);
    // A folder name is text to click for editing, like the rest of the address. Under the pointer its background
    // fills, which alone says which folder the menu is for: no underline, and no tooltip that covers the address.
    await expect(link(page, 'alpha')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await link(page, 'alpha').hover();
    await expect(link(page, 'alpha')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(link(page, 'home')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(link(page, 'alpha')).toHaveCSS('text-decoration-line', 'none');
    await expect(link(page, 'alpha')).toHaveCSS('cursor', 'text');
    expect(await link(page, 'alpha').getAttribute('title')).toBeNull();
    await writeFile(test.info().outputPath('hovered-link.png'), await drawn(app, bar(page)));
    // The fill shows against the field in a light theme, a pale one and a dark one whose hover colour is the field's own.
    for (const theme of ['github-light', 'solarized-light', 'night-owl']) {
      await app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(`preview-theme-${id}`)!.click(), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.mouse.move(5, 300);
      await expect(link(page, 'alpha')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      const rest = await drawn(app, link(page, 'alpha'));
      await link(page, 'alpha').hover();
      await expect.poll(async () => difference(app, rest, await drawn(app, link(page, 'alpha'))), { message: theme }).toBeGreaterThanOrEqual(16);
      await writeFile(test.info().outputPath(`hovered-link-${theme}.png`), await drawn(app, bar(page)));
    }
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('preview-theme-github-light')!.click());
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'github-light');

    // Open in the menu takes the tab to the file's folder with the file selected, and the file is one step Back.
    await choose(app, link(page, 'alpha'), 'Open');
    await expect(page.getByRole('tab', { name: /alpha/ })).toHaveAttribute('aria-selected', 'true');
    await expect(tabs(page)).toHaveCount(1);
    await expect.poll(() => labels(page)).toEqual(['notes', 'build.txt', 'data.csv']);
    await expect.poll(() => selected(page)).toEqual(['build.txt']);
    await expect(list(page)).toBeFocused();
    await expect(address(page)).toHaveValue(`file://${alpha}`);
    // A folder tab's address has the same links; its own folder is where it already is.
    await expect(links(page)).toHaveText(['/', ...path.dirname(alpha).split('/').filter(Boolean)]);
    await bar(page).getByRole('button', { name: 'Back' }).click();
    await expect(page.getByRole('tab', { name: /build\.txt/ })).toHaveAttribute('aria-selected', 'true');
    await expect(address(page)).toHaveValue(`file://${file}`);

    // A folder further up selects the folder the way led through.
    await choose(app, link(page, 'home'), 'Open');
    await expect.poll(() => labels(page)).toEqual(['Projects']);
    await expect.poll(() => selected(page)).toEqual(['Projects']);
    await expect(address(page)).toHaveValue(`file://${home}`);
    await page.keyboard.press('Enter');
    await expect.poll(() => labels(page)).toEqual(['alpha']);
    // The slash after the scheme is the filesystem root.
    await choose(app, links(page).first(), 'Open');
    await expect(address(page)).toHaveValue('file:///');
    await expect.poll(() => selected(page)).toEqual([root.split('/').filter(Boolean)[0]]);
    await expect(links(page)).toHaveCount(0);
    await expect(tabs(page)).toHaveCount(1);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('a folder link opens a new tab from a middle click, a Ctrl click or its menu', async () => {
  const { root, home, file, app, page } = await launch();
  try {
    await expect(links(page)).not.toHaveCount(0);
    await link(page, 'alpha').click({ button: 'middle' });
    await expect(tabs(page)).toHaveText(['build.txt', 'alpha']);
    await expect(page.getByRole('tab', { name: /alpha/ })).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => selected(page)).toEqual(['build.txt']);
    await page.getByRole('tab', { name: /build\.txt/ }).click();
    await link(page, 'Projects').click({ modifiers: ['Control'] });
    await expect(tabs(page)).toHaveText(['build.txt', 'Projects', 'alpha']);
    await expect.poll(() => labels(page)).toEqual(['alpha']);
    await page.getByRole('tab', { name: /build\.txt/ }).click();
    await expect(address(page)).toHaveValue(`file://${file}`);

    // The menu leaves the file's tab as it is until a row is chosen.
    const open = (name: string) => openMenu(app, link(page, name));
    await open('home');
    const menu = app.windows().find(window => window.url().includes('menu-overlay=1'))!;
    await expect(menu.getByRole('menuitem')).toHaveText(['Open', 'Open in New Tab', 'Open to the Side', 'Copy Path']);
    // While its menu is open the name stays filled, wherever the pointer is; the other names are not.
    await menu.getByRole('menuitem', { name: 'Copy Path' }).hover();
    await expect(link(page, 'home')).toHaveClass(/menu-open/);
    await expect(link(page, 'home')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(link(page, 'alpha')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await menu.screenshot({ path: test.info().outputPath('link-menu.png') });
    await chooseNativeMenu(app, ['Copy Path']);
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(home);
    await expect(link(page, 'home')).not.toHaveClass(/menu-open/);
    await expect.poll(() => menuViews(app)).toBe(0);
    await expect(page.getByRole('tab', { name: /build\.txt/ })).toHaveAttribute('aria-selected', 'true');
    await open('home'); await chooseNativeMenu(app, ['Open in New Tab']);
    await expect(tabs(page)).toHaveText(['build.txt', 'home', 'Projects', 'alpha']);
    await expect.poll(() => labels(page)).toEqual(['Projects']);
    await expect.poll(() => selected(page)).toEqual(['Projects']);
    await page.getByRole('tab', { name: /build\.txt/ }).click();
    await open('alpha'); await chooseNativeMenu(app, ['Open to the Side']);
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await expect(page.locator('.editor-group.focused .tab-name')).toHaveText(['alpha']);
    await expect.poll(() => labels(page)).toEqual(['notes', 'build.txt', 'data.csv']);
    await expect(page.locator('.editor-group').first().locator('.tab-name')).toHaveText(['build.txt', 'home', 'Projects', 'alpha']);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('the location\'s own name is marked under the pointer like a folder name, and its menu copies its path', async () => {
  const { root, alpha, file, app, page } = await launch();
  try {
    await expect(own(page)).toHaveText('build.txt');
    // No tooltip covers the address: the field has none. (Until 2026-12-02 this name alone showed no mark, and the field's tooltip.)
    expect(await address(page).getAttribute('title')).toBeNull();
    await page.mouse.move(5, 300);
    await expect(own(page)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const rest = await drawn(app, own(page)), name = await ownName(page);
    await page.mouse.move(name.x, name.y);
    await expect(own(page)).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(own(page)).toHaveCSS('cursor', 'text');
    await expect.poll(async () => difference(app, rest, await drawn(app, own(page)))).toBeGreaterThanOrEqual(16);
    await writeFile(test.info().outputPath('hovered-own-name.png'), await drawn(app, bar(page)));
    // It is the fill of a folder name, and one name is filled at a time.
    const fill = await own(page).evaluate(element => getComputedStyle(element).backgroundColor);
    expect(fill).not.toBe('rgba(0, 0, 0, 0)');
    await link(page, 'alpha').hover();
    await expect(link(page, 'alpha')).toHaveCSS('background-color', fill);
    await expect(own(page)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    // The other button opens a menu of Copy Path alone: the tab is already there, and a file cannot always be
    // opened a second time. The field is not edited, and the name stays filled while its menu is open.
    await app.evaluate(({ clipboard }) => clipboard.writeText(''));
    await page.mouse.click(name.x, name.y, { button: 'right' });
    await expect.poll(() => menuViews(app)).toBe(1);
    const rows = (await app.windows().find(window => window.url().includes('menu-overlay=1'))!.getByRole('menuitem').allTextContents()).map(row => row.trim());
    expect(rows).toEqual(['Copy Path']);
    await expect(address(page)).not.toBeFocused();
    await expect(links(page)).not.toHaveCount(0);
    await page.mouse.move(5, 300);
    await expect(own(page)).toHaveClass(/menu-open/);
    await expect(own(page)).toHaveCSS('background-color', fill);
    await chooseNativeMenu(app, ['Copy Path']);
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(file);
    await expect.poll(() => menuViews(app)).toBe(0);
    await expect(own(page)).not.toHaveClass(/menu-open/);
    await expect(tabs(page)).toHaveText(['build.txt']);
    await expect(address(page)).toHaveValue(`file://${file}`);
    // A folder tab's own name has the same menu.
    await choose(app, link(page, 'alpha'), 'Open');
    await expect(page.getByRole('tab', { name: /alpha/ })).toHaveAttribute('aria-selected', 'true');
    await expect(own(page)).toHaveText('alpha');
    const folder = await ownName(page);
    await page.mouse.click(folder.x, folder.y, { button: 'right' });
    await expect.poll(() => menuViews(app)).toBe(1);
    expect((await app.windows().find(window => window.url().includes('menu-overlay=1'))!.getByRole('menuitem').allTextContents()).map(row => row.trim())).toEqual(['Copy Path']);
    await chooseNativeMenu(app, ['Copy Path']);
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(alpha);
    await expect.poll(() => menuViews(app)).toBe(0);
    await expect(tabs(page)).toHaveText(['alpha']);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('the address is edited by clicking it anywhere: a name takes the caret where it was pressed, and the text stays where it was', async () => {
  const { root, alpha, file, app, page } = await launch();
  try {
    await expect(links(page)).not.toHaveCount(0);
    const whole = `file://${file}`, strip = bar(page).locator('.location-links');
    const selection = () => address(page).evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]);
    const still = async (before: number) => expect(Math.abs(await scrolled(page) - before)).toBeLessThanOrEqual(1);
    /** A press on a name goes nowhere. The caret stands at the letter pressed; the address is not selected and is not moved. */
    const pressName = async (name: Locator) => {
      await expect(name).toBeVisible();
      const before = await scrolled(page), pressed = await letterOf(name);
      await page.mouse.click(pressed.x, pressed.y);
      await expect(address(page)).toBeFocused();
      expect(await selection()).toEqual([pressed.at, pressed.at]);
      await expect(strip).toHaveCount(0);
      await expect(address(page)).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
      await expect(address(page)).toHaveValue(whole);
      await still(before);
      await expect(tabs(page)).toHaveText(['build.txt']);
      // What is typed there edits the address at that letter.
      await page.keyboard.type('X');
      await expect(address(page)).toHaveValue(whole.slice(0, pressed.at) + 'X' + whole.slice(pressed.at));
      await address(page).press('Escape');
      await expect(address(page)).not.toBeFocused();
      await expect(address(page)).toHaveValue(whole);
      await expect(links(page)).not.toHaveCount(0);
      await expect.poll(async () => Math.abs(await scrolled(page) - before)).toBeLessThanOrEqual(1);
    };
    // An address that fits its field: a folder far from the end, and the location's own name, which is the same text.
    await pressName(link(page, 'home'));
    await pressName(own(page));
    // A field too narrow for the address shows its end. (Until 2026-12-02 a press on a name selected the whole
    // address and showed it from its start: the name that had been aimed at was no longer under the pointer.)
    const size = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 600));
    await expect.poll(() => strip.evaluate(element => element.scrollWidth > element.clientWidth && element.scrollLeft > 0)).toBe(true);
    await pressName(link(page, 'alpha'));
    await pressName(own(page));
    // A first click anywhere else in the field selects the whole address, and the field still shows what it showed.
    {
      const before = await scrolled(page), box = (await address(page).boundingBox())!;
      expect(before).toBeGreaterThan(0);
      await page.mouse.click(box.x + 4, box.y + box.height / 2);
      await expect(address(page)).toBeFocused();
      expect(await selection()).toEqual([0, whole.length]);
      await still(before);
      // A second click places the caret where it lands.
      await page.mouse.click(box.x + 4, box.y + box.height / 2);
      const [from, to] = await selection();
      expect(from).toBe(to);
      await still(before);
      await address(page).press('Escape');
      await expect(links(page)).not.toHaveCount(0);
    }
    // So does the keyboard's way to the address.
    {
      const before = await scrolled(page);
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('menu-location')!.click());
      await expect(address(page)).toBeFocused();
      expect(await selection()).toEqual([0, whole.length]);
      await still(before);
      await address(page).press('Escape');
      await expect(links(page)).not.toHaveCount(0);
    }
    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setSize(width, height), size);
    await expect.poll(() => strip.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    // An edited address still goes where it says, and Escape brings the links back.
    await address(page).fill(alpha); await address(page).press('Enter');
    await expect(page.getByRole('tab', { name: /alpha/ })).toHaveAttribute('aria-selected', 'true');
    await expect(links(page)).not.toHaveCount(0);
    const box = (await address(page).boundingBox())!;
    await page.mouse.click(box.x + box.width - 20, box.y + box.height / 2);
    await expect(address(page)).toBeFocused();
    await expect(links(page)).toHaveCount(0);
    await address(page).press('Escape');
    await expect(address(page)).not.toBeFocused();
    await expect(links(page)).not.toHaveCount(0);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('menu-location')!.click());
    await expect(address(page)).toBeFocused();
    await expect(links(page)).toHaveCount(0);
    await address(page).press('Escape');

    // The button at the end of the field empties it and leaves the caret there, ready for another address.
    const clear = bar(page).getByRole('button', { name: 'Clear address', exact: true });
    await clear.click();
    await expect(address(page)).toBeFocused();
    await expect(address(page)).toHaveValue('');
    await expect(clear).toBeHidden();
    await page.keyboard.type(file); await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { name: /build\.txt/ })).toHaveAttribute('aria-selected', 'true');
    await expect(address(page)).toHaveValue(`file://${file}`);
    // While the address is edited it clears what was typed and the field keeps the keyboard.
    // At the field's edge, beside the names: a name takes the press itself, as the tests above say.
    await address(page).click({ position: { x: 4, y: 12 } }); await address(page).fill('~/Proj');
    await clear.click();
    await expect(address(page)).toBeFocused();
    await expect(address(page)).toHaveValue('');
    await address(page).press('Escape');
    await expect(address(page)).toHaveValue(`file://${file}`);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('an address longer than its field shows its end and scrolls under the wheel', async () => {
  const { root, alpha, file, app, page } = await launch();
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 600));
    const strip = bar(page).locator('.location-links');
    await expect.poll(() => strip.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    /** Whether a part of the address is inside what the field shows. */
    const shown = (index: 'first' | 'last') => strip.evaluate((element, index) => {
      const texts = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && node.textContent);
      const range = document.createRange(); range.selectNodeContents(index === 'first' ? texts[0] : element.querySelector('.own-name')!);
      const part = range.getBoundingClientRect(), box = element.getBoundingClientRect();
      return part.left >= box.left - 0.5 && part.right <= box.right + 0.5;
    }, index);
    // The file's name and the folders nearest to it are what a narrow field shows; the start is cut off and fades.
    await expect.poll(() => shown('last')).toBe(true);
    expect(await shown('first')).toBe(false);
    await expect(strip).toHaveClass(/cut-start/); await expect(strip).not.toHaveClass(/cut-end/);
    await expect(link(page, 'alpha')).toBeVisible();
    await bar(page).screenshot({ path: test.info().outputPath('long-address.png') });
    // The wheel brings the start back, and the links scrolled into view work.
    const box = (await strip.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let turn = 0; turn < 12 && !await shown('first'); turn++) await page.mouse.wheel(0, -200);
    expect(await shown('first')).toBe(true);
    expect(await shown('last')).toBe(false);
    await expect(strip).toHaveClass(/cut-end/); await expect(strip).not.toHaveClass(/cut-start/);
    await bar(page).screenshot({ path: test.info().outputPath('long-address-start.png') });
    await page.mouse.wheel(0, 100000);
    await expect.poll(() => shown('last')).toBe(true);
    // Text is still there to click for editing, and so is the button, however little room there is.
    const name = await ownName(page);
    await page.mouse.click(name.x, name.y);
    await expect(address(page)).toBeFocused();
    // The wheel scrolls the address while it is being edited as well. (Until 2026-12-02 it scrolled the links
    // alone, and an address stopped scrolling once the field had the keyboard.)
    const edited = () => address(page).evaluate((input: HTMLInputElement) => input.scrollLeft);
    const end = await edited();
    expect(end).toBeGreaterThan(0);
    for (let turn = 0; turn < 12 && await edited() > 0; turn++) await page.mouse.wheel(0, -200);
    expect(await edited()).toBe(0);
    await page.mouse.wheel(0, 100000);
    await expect.poll(edited).toBeGreaterThanOrEqual(end - 1);
    await expect(address(page)).toBeFocused();
    await expect(address(page)).toHaveValue(`file://${file}`);
    await address(page).press('Escape');
    await bar(page).getByRole('button', { name: 'Clear address', exact: true }).click();
    await expect(address(page)).toBeFocused();
    await expect(address(page)).toHaveValue('');
    await page.keyboard.type(alpha); await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { name: /alpha/ })).toHaveAttribute('aria-selected', 'true');
    expect(file.startsWith(alpha)).toBe(true);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});
