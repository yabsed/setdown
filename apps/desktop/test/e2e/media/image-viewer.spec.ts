import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { disposeApplication, electron, focusApplication, type TestApplication } from '../../support/electron/electron-app';
import { nativeInput } from '../../support/electron/native-input';
import { pngFixture } from '../../support/media/png-fixture';

const launch = async (file: string, root: string) => {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', file], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  await focusApplication(app);
  return app;
};
const reader = (page: Page) => page.getByRole('region', { name: 'Image reader', exact: true });
/** The picture on screen, by its name, with its place in the folder. */
async function shows(page: Page, name: string, position: string) {
  await expect(reader(page).getByRole('img')).toHaveAttribute('alt', name);
  await expect(reader(page).locator('.image-position')).toHaveText(position);
  // The step happened inside the one tab, which now carries the picture's name.
  await expect(page.locator('.document-tab')).toHaveCount(1);
  await expect(page.locator('.document-tab[aria-selected="true"] .tab-name')).toHaveText(name);
}
/** The mouse's Back or Forward button, which Playwright's own mouse does not have. */
async function sideButton(page: Page, button: 'back' | 'forward') {
  const box = (await reader(page).getByRole('region', { name: 'Image canvas' }).boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button, buttons: button === 'back' ? 8 : 16, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button, clickCount: 1 });
  await cdp.detach();
}
/** A row of the viewer's context menu, which paints in the themed native overlay. Its name ends with the shortcut it shows. */
async function chooseImageMenu(app: TestApplication, label: RegExp) {
  await expect.poll(() => app.windows().some(page => page.url().includes('menu-overlay=1'))).toBe(true);
  const overlay = app.windows().find(page => page.url().includes('menu-overlay=1'))!;
  const item = overlay.getByRole('menuitem', { name: label });
  await expect(item).toBeEnabled(); await item.click();
}
/**
 * What another program finds on the clipboard: the picture itself, decoded from the PNG offered there (its size and
 * first pixel as red, green, blue), and the formats a file manager reads. A copy of only a path or a file has no picture.
 */
const copied = (app: TestApplication) => app.evaluate(async ({ clipboard, nativeImage }) => {
  const files: Record<string, string> = {};
  let png: Buffer | undefined;
  for (const item of await clipboard.read()) for (const type of item.types) {
    const name = /format="([^"]+)"/.exec(type)?.[1] ?? type;
    if (name !== 'image/png' && !/uri-list|gnome-copied-files/.test(name)) continue;
    const data = await item.getType(type);
    if (!('text' in data)) continue;
    if (name === 'image/png') png = Buffer.from(await data.arrayBuffer());
    else files[name] = await data.text();
  }
  if (!png) return { picture: null, files };
  const image = nativeImage.createFromBuffer(png);
  // Electron hands the bitmap out as blue, green, red, alpha.
  const [blue, green, red] = image.toBitmap();
  return { picture: { size: image.getSize(), pixel: [red, green, blue] }, files };
});

test('steps through the pictures of a folder in one tab with the keyboard, the buttons and the mouse, and follows the folder', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-image-step-')), folder = path.join(root, '여름 pictures');
  await mkdir(path.join(folder, 'sub'), { recursive: true });
  // Natural, case-blind name order: Shot 1, shot 2, shot 10. Each picture has its own width, so the one on screen is known.
  await writeFile(path.join(folder, 'shot 10.png'), pngFixture(100, 40, [200, 40, 40]));
  await writeFile(path.join(folder, 'shot 2.png'), pngFixture(20, 40, [40, 200, 40]));
  await writeFile(path.join(folder, 'Shot 1.png'), pngFixture(10, 40, [40, 40, 200]));
  // None of these is a picture to step to: a hidden file, a text file, a picture one folder down.
  await writeFile(path.join(folder, '.hidden.png'), pngFixture(5, 5, [0, 0, 0]));
  await writeFile(path.join(folder, 'notes.txt'), 'not a picture\n');
  await writeFile(path.join(folder, 'sub', 'inner.png'), pngFixture(5, 5, [0, 0, 0]));
  const app = await launch(path.join(folder, 'shot 2.png'), root);
  try {
    const page = await app.firstWindow();
    await expect(reader(page)).toHaveAttribute('data-image-ready', 'true');
    await shows(page, 'shot 2.png', '2 / 3');
    await expect(reader(page).locator('.image-dimensions')).toHaveText('20 × 40');
    await expect(reader(page).getByRole('combobox', { name: 'Image zoom' })).toHaveValue('fit');

    // Nothing was clicked: a picture opened by a plain launch is stepped with the keyboard alone.
    await page.keyboard.press('ArrowRight');
    await shows(page, 'shot 10.png', '3 / 3');
    await expect(reader(page).locator('.image-dimensions')).toHaveText('100 × 40');
    await expect.poll(() => reader(page).getByRole('img').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(100);
    // Past the last picture the step comes round to the first, and back again.
    await page.keyboard.press('ArrowRight');
    await shows(page, 'Shot 1.png', '1 / 3');
    await page.keyboard.press('ArrowLeft');
    await shows(page, 'shot 10.png', '3 / 3');
    await page.keyboard.press('Backspace');
    await shows(page, 'shot 2.png', '2 / 3');
    await page.keyboard.press('Space');
    await shows(page, 'shot 10.png', '3 / 3');
    await page.keyboard.press('Home');
    await shows(page, 'Shot 1.png', '1 / 3');
    await page.keyboard.press('End');
    await shows(page, 'shot 10.png', '3 / 3');

    // The buttons on screen, and the keyboard again after one of them was clicked.
    await reader(page).getByRole('button', { name: 'Previous picture', exact: true }).click();
    await shows(page, 'shot 2.png', '2 / 3');
    await reader(page).getByRole('button', { name: 'Next picture', exact: true }).click();
    await shows(page, 'shot 10.png', '3 / 3');
    await page.keyboard.press('Space');
    await shows(page, 'Shot 1.png', '1 / 3');

    // The mouse's own Back and Forward buttons.
    await sideButton(page, 'forward');
    await shows(page, 'shot 2.png', '2 / 3');
    await sideButton(page, 'back');
    await shows(page, 'Shot 1.png', '1 / 3');

    // The list follows the folder: a picture that appears takes its place in the order, one that goes leaves it.
    await writeFile(path.join(folder, 'shot 3.png'), pngFixture(30, 40, [200, 200, 40]));
    await expect(reader(page).locator('.image-position')).toHaveText('1 / 4');
    await page.keyboard.press('End');
    await shows(page, 'shot 10.png', '4 / 4');
    await page.keyboard.press('ArrowLeft');
    await shows(page, 'shot 3.png', '3 / 4');
    await unlink(path.join(folder, 'Shot 1.png'));
    await expect(reader(page).locator('.image-position')).toHaveText('2 / 3');
    await page.keyboard.press('ArrowLeft');
    await shows(page, 'shot 2.png', '1 / 3');
    // Every step left the picture fitted.
    await expect(reader(page).getByRole('combobox', { name: 'Image zoom' })).toHaveValue('fit');
    await expect(page.locator('.location-error')).toHaveCount(0);
  } catch (error) {
    await (await app.firstWindow()).screenshot({ path: test.info().outputPath('image-step.png') }).catch(() => {});
    throw error;
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('Copy Image from the context menu and Ctrl+C put the pixels on the clipboard, and the file with them', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-image-copy-')), file = path.join(root, 'banana.png');
  await writeFile(file, pngFixture(64, 48, [241, 196, 15]));
  const app = await launch(file, root);
  try {
    const page = await app.firstWindow();
    await expect(reader(page)).toHaveAttribute('data-image-ready', 'true');
    const url = pathToFileURL(file).href;
    const picture = { size: { width: 64, height: 48 }, pixel: [241, 196, 15] };
    const withFile = { picture, files: { 'text/uri-list': url, 'x-special/gnome-copied-files': `copy\n${url}` } };

    await app.evaluate(({ clipboard }) => clipboard.clear());
    expect((await copied(app)).picture).toBeNull();
    await reader(page).getByRole('img').click({ button: 'right' });
    await chooseImageMenu(app, /^Copy Image/);
    await expect.poll(() => copied(app)).toEqual(withFile);
    expect(await page.evaluate(() => window.marktex.explorer.clipboard())).toEqual({ paths: [file], cut: false });

    await app.evaluate(({ clipboard }) => clipboard.clear());
    expect((await copied(app)).picture).toBeNull();
    await reader(page).getByRole('region', { name: 'Image canvas' }).click();
    // A real key: the shortcut is the application's Copy, not a handler of the page.
    await nativeInput({ chord: ['Control_L', 'c'] });
    await expect.poll(() => copied(app)).toEqual(withFile);

    // Turned, the picture is copied as it is seen. The file is not that picture, so it does not go with it.
    await app.evaluate(({ clipboard }) => clipboard.clear());
    // Rotating is in the Tools menu, as in gThumb's header.
    await reader(page).getByRole('button', { name: 'Tools', exact: true }).click();
    await reader(page).getByRole('menuitem', { name: /^Rotate Right/ }).click();
    await expect(reader(page).getByRole('img')).toHaveCSS('transform', /matrix\(0, 1, -1, 0,/);
    await nativeInput({ chord: ['Control_L', 'c'] });
    await expect.poll(() => copied(app)).toEqual({ picture: { ...picture, size: { width: 48, height: 64 } }, files: {} });
    // No file is on the clipboard: what a paste into a folder would take is the picture.
    expect(await page.evaluate(() => window.marktex.explorer.clipboard())).toEqual({ paths: [], cut: false, image: true });
    await expect(page.locator('.location-error')).toHaveCount(0);
  } catch (error) {
    await (await app.firstWindow()).screenshot({ path: test.info().outputPath('image-copy.png') }).catch(() => {});
    throw error;
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('the viewer is laid out as gThumb\'s: a theme ground, controls that rest out of sight, the zoom bar, thumbnails and properties', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-image-layout-')), folder = path.join(root, 'pictures');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'a small.png'), pngFixture(60, 40, [200, 40, 40]));
  await writeFile(path.join(folder, 'b large.png'), pngFixture(3000, 2000, [40, 200, 40]));
  await writeFile(path.join(folder, 'c wide.png'), pngFixture(2400, 300, [40, 40, 200]));
  const app = await launch(path.join(folder, 'b large.png'), root);
  try {
    const page = await app.firstWindow(), surface = reader(page), canvas = surface.getByRole('region', { name: 'Image canvas' });
    await expect(surface).toHaveAttribute('data-image-ready', 'true');
    const bar = surface.locator('.image-zoombar'), picture = canvas.getByRole('img');
    const opacity = (selector: string) => surface.locator(selector).evaluate(node => getComputedStyle(node).opacity);
    const percent = async () => Number.parseInt(await bar.locator('.image-percent').innerText(), 10);
    const width = async () => Math.round((await picture.boundingBox())!.width);
    const zoom = surface.getByRole('combobox', { name: 'Image zoom' });

    // The picture stands on the theme's ground, the one the rest of the window has, not on black.
    await expect(surface).toHaveAttribute('data-background', 'theme');
    expect(await surface.locator('.image-main').evaluate(node => {
      const probe = document.createElement('i'); probe.style.background = 'var(--app-chrome)'; node.append(probe);
      const theme = getComputedStyle(probe).backgroundColor; probe.remove();
      return getComputedStyle(node).backgroundColor === theme && theme !== 'rgb(17, 17, 17)' && theme !== 'rgba(0, 0, 0, 0)';
    })).toBe(true);

    // Nothing lies over the picture while the pointer rests. It comes with the pointer, stays under it, and goes a second after (gThumb's viewer controls).
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 40);
    await expect(surface).not.toHaveClass(/\bchrome\b/, { timeout: 4000 });
    expect([await opacity('.image-zoombar'), await opacity('.image-status')]).toEqual(['0', '0']);
    await page.mouse.move(box.x + 140, box.y + 140, { steps: 3 });
    await expect(surface).toHaveClass(/\bchrome\b/);
    await expect.poll(() => opacity('.image-zoombar')).toBe('1');
    const barBox = (await bar.boundingBox())!;
    await page.mouse.move(barBox.x + 30, barBox.y + barBox.height / 2, { steps: 3 });
    await page.waitForTimeout(1800);
    await expect(surface).toHaveClass(/\bchrome\b/);
    await page.mouse.move(box.x + 60, box.y + 60, { steps: 3 });
    await expect(surface).not.toHaveClass(/\bchrome\b/, { timeout: 4000 });
    // F7 brings them, or takes them away, with no pointer.
    await page.keyboard.press('F7'); await expect(surface).toHaveClass(/\bchrome\b/);
    await page.waitForTimeout(1500); await expect(surface).toHaveClass(/\bchrome\b/);

    // The zoom bar: the percentage, the two fixed choices, the steps, the slider, and the menu of ways to fit.
    await expect(zoom).toHaveValue('fit');
    const fitted = await percent(), fittedWidth = await width();
    expect(fitted).toBeLessThan(100); expect(Math.abs(fittedWidth - 3000 * fitted / 100)).toBeLessThan(16);
    await bar.getByRole('button', { name: '100%', exact: true }).click();
    await expect(zoom).toHaveValue('1'); await expect.poll(percent).toBe(100); await expect.poll(width).toBe(3000);
    await expect(bar.getByRole('button', { name: '100%', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await bar.getByRole('button', { name: 'Full Image', exact: true }).click();
    await expect(zoom).toHaveValue('fit'); await expect.poll(width).toBe(fittedWidth);
    await bar.getByRole('button', { name: 'Zoom in', exact: true }).click(); await expect.poll(percent).toBeGreaterThan(fitted);
    await bar.getByRole('button', { name: 'Zoom out', exact: true }).click(); await bar.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await expect.poll(percent).toBeLessThan(fitted);
    await bar.getByRole('slider', { name: 'Zoom', exact: true }).fill('100'); await expect.poll(percent).toBe(1000);
    await bar.getByRole('slider', { name: 'Zoom', exact: true }).fill('0'); await expect.poll(percent).toBe(10);
    await expect(zoom.locator('option')).toHaveText(['Automatic', 'Full Image', 'Maximize Size', 'Fill Space', 'Maximize Width', 'Maximize Height', '10%', '50%', '100%', '200%', '300%']);
    // Maximize Width gives the picture the width of the view; Maximize Height its height.
    await zoom.selectOption('fit-width');
    await expect.poll(async () => Math.abs(await width() - (await canvas.boundingBox())!.width)).toBeLessThanOrEqual(40);
    await zoom.selectOption('fit-height');
    await expect.poll(async () => Math.abs((await picture.boundingBox())!.height - (await canvas.boundingBox())!.height)).toBeLessThanOrEqual(40);
    await zoom.selectOption('2'); await expect.poll(percent).toBe(200);
    await page.keyboard.press('x'); await expect(zoom).toHaveValue('fit');

    // F8: the folder's pictures as thumbnails beside the picture, the current one marked; one press goes to that picture.
    await page.keyboard.press('F8');
    const strip = surface.getByRole('complementary', { name: 'Thumbnails' });
    await expect(strip.getByRole('button')).toHaveCount(3);
    await expect(strip.locator('[aria-current="true"]')).toHaveAttribute('aria-label', 'b large.png');
    await strip.getByRole('button', { name: 'c wide.png', exact: true }).click();
    await expect(picture).toHaveAttribute('alt', 'c wide.png');
    await expect(surface.locator('.image-position')).toHaveText('3 / 3');
    await expect(strip.locator('[aria-current="true"]')).toHaveAttribute('aria-label', 'c wide.png');
    await expect(surface.getByRole('button', { name: 'View thumbnails', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('F8'); await expect(strip).toHaveCount(0);

    // I: the properties beside the picture, the file's first.
    await page.keyboard.press('i');
    const info = surface.getByRole('complementary', { name: 'Image information' });
    await expect(info.locator('dt')).toContainText(['Name', 'Type', 'Bytes', 'Modified', 'Created', 'Folder', 'Pixels']);
    await expect(info).toContainText('c wide.png'); await expect(info).toContainText('2400 × 300');
    await surface.getByRole('button', { name: 'Properties', exact: true }).click(); await expect(info).toHaveCount(0);

    // The overview: the whole picture small, with its own zoom slider.
    await surface.getByRole('button', { name: 'Overview', exact: true }).click();
    const overview = surface.getByRole('dialog', { name: 'Overview' });
    await expect(overview).toBeVisible(); await expect(overview.getByRole('slider', { name: 'Overview zoom' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('viewer-layout.png') });
    await page.keyboard.press('Escape'); await expect(overview).toHaveCount(0);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});
