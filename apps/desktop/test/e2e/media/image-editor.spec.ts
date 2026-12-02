import { expect, test } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { electron, disposeApplication, focusApplication } from '../../support/electron/electron-app';
import { applyOps, initialRecipe, type ImageOp } from '../../../src/core/image/image-recipe';
import { rotatedSize } from '../../../src/core/image/image-ops';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="100" height="100" fill="#ff0000"/><rect x="100" width="100" height="100" fill="#0000ff"/></svg>';
async function fixture(size?: { width: number; height: number }, picture?: Buffer) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-image-edit-')), file = path.join(root, 'photo.png');
  const image = sharp(Buffer.from(svg));
  if (size) image.resize(size.width, size.height);
  await writeFile(file, picture ?? await image.png().toBuffer());
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', file], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  await focusApplication(app); const page = await app.firstWindow();
  const edit = page.locator('.image-editor').filter({ visible: true });
  await page.getByRole('button', { name: 'Edit image', exact: true }).click();
  await expect(edit.getByRole('img', { name: 'Edited preview' })).toBeVisible();
  return { root, file, app, page, edit, dispose: async () => { await disposeApplication(app); await rm(root, { recursive: true, force: true }); } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Field = ReturnType<Fixture['edit']['getByLabel']>;
// The editor is gThumb's palette: tools by name, each with a page that Apply (the checkmark) or Back ends.
const button = (f: Fixture, name: string) => f.edit.getByRole('button', { name, exact: true });
const preview = (f: Fixture) => f.edit.getByRole('img', { name: 'Edited preview' });
const sized = (f: Fixture, size: string) => expect(f.edit.locator('.summary')).toContainText(`${size} pixels`);
const open = async (f: Fixture, tool: string) => { await button(f, tool).click(); await expect(f.edit.locator('.tool-head strong')).toHaveText(tool.replace('…', '')); };
const apply = async (f: Fixture) => { await button(f, 'Apply').click(); await expect(f.edit).toHaveAttribute('data-tool', ''); };
/** A number typed into a field takes effect when the field is left. */
const type = async (field: Field, value: number) => { await field.fill(String(value)); await field.blur(); };
const field = (f: Fixture, name: string) => f.edit.getByLabel(name, { exact: true });
/** The pixels the preview shows, as rows of RGBA. */
const shown = (f: Fixture) => preview(f).evaluate((canvas: HTMLCanvasElement) => ({ width: canvas.width, height: canvas.height, data: [...canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data] }));
const saveAs = async (f: Fixture, format?: string) => {
  await open(f, 'Save As…');
  if (format) await f.edit.getByRole('radiogroup', { name: 'Image format' }).getByLabel(format, { exact: true }).check();
  await button(f, 'Save…').click();
};

for (const [width, height, appZoom] of [[1281, 1037, 120], [921, 775, 130], [921, 775, 90]]) {
  test(`fit editing stays still without input at ${appZoom}% app zoom and ${width}×${height}`, async () => {
    const f = await fixture({ width: 1920, height: 1080 });
    try {
      await f.app.evaluate(({ BrowserWindow }, { width, height }) => {
        BrowserWindow.getAllWindows().find(w => w.isVisible())!.setSize(width, height);
      }, { width, height });
      await f.page.evaluate(steps => window.marktex.changeZoom(steps, 'app'), (appZoom - 100) / 10);
      await expect.poll(() => f.page.evaluate(async () => (await window.marktex.getZoom()).app)).toBe(appZoom);
      const geometry = async () => f.edit.evaluate(element => new Promise<Array<{ x: number; y: number; width: number; height: number; clientWidth: number; clientHeight: number; scrollWidth: number; scrollHeight: number }>>(resolve => {
        const viewport = element.querySelector<HTMLElement>('.preview')!, image = viewport.querySelector('.picture')!;
        const frames: Array<{ x: number; y: number; width: number; height: number; clientWidth: number; clientHeight: number; scrollWidth: number; scrollHeight: number }> = [];
        const sample = () => {
          const { x, y, width, height } = image.getBoundingClientRect();
          frames.push({ x, y, width, height, clientWidth: viewport.clientWidth, clientHeight: viewport.clientHeight,
            scrollWidth: viewport.scrollWidth, scrollHeight: viewport.scrollHeight });
          if (frames.length < 90) requestAnimationFrame(sample); else resolve(frames);
        };
        requestAnimationFrame(sample);
      }));
      const assertStill = async (name: string) => {
        const frames = await geometry();
        await writeFile(test.info().outputPath(`${name}.json`), JSON.stringify(frames, null, 2));
        const steady = frames.slice(20);
        for (const key of ['x', 'y', 'width', 'height'] as const)
          expect(Math.max(...steady.map(f => f[key])) - Math.min(...steady.map(f => f[key])), `${name}: ${key} drift`).toBeLessThan(1);
        for (const frame of steady) {
          expect(frame.scrollWidth - frame.clientWidth, `${name}: horizontal overflow`).toBeLessThanOrEqual(1);
          expect(frame.scrollHeight - frame.clientHeight, `${name}: vertical overflow`).toBeLessThanOrEqual(1);
        }
      };
      await button(f, 'Full Image').click();
      await assertStill('initial-fit');
      await button(f, '100%').click();
      await f.edit.locator('.preview').evaluate(node => { node.scrollLeft = 137; node.scrollTop = 83; });
      await expect.poll(() => f.edit.locator('.preview').evaluate(node =>
        Math.abs(node.scrollLeft - 137) < 1 && Math.abs(node.scrollTop - 83) < 1)).toBe(true);
      await button(f, 'Full Image').click();
      await assertStill('return-to-fit');
      await expect(f.edit).toHaveAttribute('data-dirty', 'false');
      await sized(f, '1920 × 1080');
      await f.page.screenshot({ path: test.info().outputPath('stable-fit.png') });
    } finally { await f.dispose(); }
  });
}

test('edits geometry and color, survives media eviction, exports correct pixels and keeps saved undo checkpoints', async () => {
  const f = await fixture();
  try {
    await button(f, 'Rotate Right').click(); await sized(f, '100 × 200');
    await button(f, 'Rotate Right').click();
    await button(f, 'Undo').click(); await sized(f, '100 × 200');
    await button(f, 'Redo').click(); await sized(f, '200 × 100');
    await button(f, 'Flip Horizontally').click();
    // Rotate 180 then horizontal flip: original red half is again on the left.
    await open(f, 'Crop');
    for (const [name, value] of [['Left', 0], ['Top', 0], ['Width', 100], ['Height', 100]] as const) await type(field(f, name), value);
    await apply(f); await sized(f, '100 × 100');
    await open(f, 'Resize'); await type(field(f, 'Width'), 50);
    // The picture's shape is kept unless another is chosen.
    await expect(field(f, 'Height')).toHaveValue('50');
    await apply(f); await sized(f, '50 × 50');
    await open(f, 'Brightness'); await button(f, 'Linear').click(); await field(f, 'Amount').fill('-20');
    await apply(f);
    await expect(f.edit).toHaveAttribute('data-dirty', 'true');
    for (let i = 0; i < 4; i++) {
      const file = path.join(f.root, `other-${i}.png`); await writeFile(file, await readFile(f.file));
      await f.page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), file);
      await expect(f.page.getByRole('region', { name: 'Image reader', exact: true }).getByRole('img')).toHaveAttribute('alt', path.basename(file));
    }
    expect(await f.page.locator('.image-surface').count()).toBe(3);
    await f.page.getByRole('tab').filter({ hasText: 'photo.png' }).click();
    await sized(f, '50 × 50');
    // gThumb's linear brightness below zero moves a value towards white by that share (gth-image-edit.c): red 255 stays, 0 becomes 0.2 × 255 = 51.
    // The editor that came back after the eviction shows the edited picture again, not the file's.
    await expect.poll(async () => { const { width, height, data } = await shown(f); return [width, height, ...data.slice((25 * 50 + 25) * 4, (25 * 50 + 25) * 4 + 4)]; }).toEqual([50, 50, 255, 51, 51, 255]);
    await f.page.screenshot({ path: test.info().outputPath('image-editor.png') });
    await button(f, 'Save').click();
    await expect(f.edit).toHaveAttribute('data-dirty', 'false');
    const image = sharp(await readFile(f.file)); expect(await image.metadata()).toMatchObject({ width: 50, height: 50, format: 'png' });
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
    const center = (25 * 50 + 25) * info.channels; expect([...data.subarray(center, center + 3)]).toEqual([255, 51, 51]);
    expect(await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => w.isVisible()).length)).toBe(1);
    await button(f, 'Undo').click(); await expect(f.edit).toHaveAttribute('data-dirty', 'true');
    await button(f, 'Redo').click(); await expect(f.edit).toHaveAttribute('data-dirty', 'false');
    await button(f, 'Rotate Right').click();
    await f.page.keyboard.press('Control+z'); await expect(f.edit).toHaveAttribute('data-dirty', 'false');
    await f.page.keyboard.press('Control+Shift+z'); await expect(f.edit).toHaveAttribute('data-dirty', 'true');
    await f.page.keyboard.press('Control+s'); await expect(f.edit).toHaveAttribute('data-dirty', 'false');
  } finally { await f.dispose(); }
});

test('disk conflict preserves edits, canceled Save As stays dirty, and a delayed save preserves newer edits', async () => {
  const f = await fixture();
  try {
    await button(f, 'Rotate Right').click();
    const external = await sharp({ create: { width: 60, height: 40, channels: 4, background: '#00ff00' } }).png().toBuffer();
    await writeFile(f.file, external);
    await expect(f.page.locator('.notice')).toBeVisible();
    await f.page.getByRole('button', { name: 'Keep My Changes', exact: true }).click();
    await button(f, 'Save').click();
    await expect(f.edit.getByRole('alert')).toContainText('changed on disk');
    await expect(f.edit).toHaveAttribute('data-dirty', 'true'); expect(await readFile(f.file)).toEqual(external);
    await f.app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' }); });
    await saveAs(f); await expect(button(f, 'Save As…')).toBeEnabled();
    await expect(f.edit).toHaveAttribute('data-dirty', 'true');
    const copy = path.join(f.root, 'copy.png');
    await f.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () => new Promise(resolve => { (globalThis as any).finishImageSave = () => resolve({ canceled: false, filePath }); });
    }, copy);
    await saveAs(f);
    await expect(button(f, 'Saving…')).toBeDisabled();
    await button(f, 'Rotate Right').click();
    await f.app.evaluate(() => (globalThis as any).finishImageSave());
    await expect(f.page.getByRole('tab').filter({ hasText: 'copy.png' })).toBeVisible();
    await expect(f.edit).toHaveAttribute('data-dirty', 'true');
    expect(await sharp(await readFile(copy)).metadata()).toMatchObject({ width: 100, height: 200 });
    await sized(f, '200 × 100');
    await button(f, 'Undo').click(); await expect(f.edit).toHaveAttribute('data-dirty', 'false');
    expect(await readFile(f.file)).toEqual(external);
  } finally { await f.dispose(); }
});

test('EXIF 1–8 export upright pixels once and rejects animated or unowned inputs', async () => {
  test.setTimeout(120_000);
  const f = await fixture();
  try {
    for (let orientation = 1; orientation <= 8; orientation++) {
      const file = path.join(f.root, `orientation-${orientation}.jpg`), output = path.join(f.root, `upright-${orientation}.png`);
      await writeFile(file, await sharp(Buffer.from(svg)).jpeg({ quality: 100 }).withMetadata({ orientation }).toBuffer());
      await f.page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), file);
      await expect(f.page.getByRole('region', { name: 'Image reader', exact: true }).getByRole('img')).toHaveAttribute('alt', path.basename(file));
      await f.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
      await f.page.evaluate(async ({ file, recipe }) => {
        const doc = (await window.marktex.reloadDocument())!;
        const source = await window.marktex.imageEdit.open(file, doc.diskVersion);
        try { await window.marktex.imageEdit.save({ sourceId: source.id, document: doc, recipe, revision: 1, saveAs: true }); }
        finally { window.marktex.imageEdit.release(source.id); }
      }, { file, recipe: initialRecipe('png') });
      const expected = await sharp(await readFile(file)).autoOrient().removeAlpha().raw().toBuffer();
      const actual = await sharp(await readFile(output)).removeAlpha().raw().toBuffer();
      expect(actual.length).toBe(expected.length);
      const difference = actual.reduce((sum, value, i) => sum + Math.abs(value - expected[i]), 0) / actual.length;
      expect(difference).toBeLessThan(3);
    }
    const unowned = path.join(f.root, 'unowned.png'); await writeFile(unowned, await readFile(f.file));
    expect(await f.page.evaluate(async file => {
      try { await window.marktex.imageEdit.open(file, { size: 0, mtimeMs: 0 }); return 'allowed'; } catch (error) { return String(error); }
    }, unowned)).toContain('open PNG');
    const animated = path.join(f.root, 'animated.webp');
    const frames = Buffer.alloc(4 * 8 * 4);
    for (let i = 0; i < 32; i++) { frames[i * 4 + (i < 16 ? 0 : 2)] = 255; frames[i * 4 + 3] = 255; }
    const animation = await sharp(frames, { raw: { width: 4, height: 8, channels: 4, pageHeight: 4 } }).webp({ loop: 0, delay: [100, 100] }).toBuffer();
    expect((await sharp(animation).metadata()).pages).toBe(2);
    await writeFile(animated, animation);
    await f.page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), animated);
    await f.page.getByRole('button', { name: 'Edit image', exact: true }).click();
    await expect(f.page.getByRole('alert')).toContainText('Animated images cannot be edited');
  } finally { await f.dispose(); }
});

test('PNG/WebP keep alpha, JPEG flattens white, pointer crop survives resize and close saves binary content', async () => {
  const f = await fixture();
  try {
    const file = path.join(f.root, 'alpha.png');
    await writeFile(file, await sharp({ create: { width: 240, height: 120, channels: 4, background: '#ff000080' } }).png().toBuffer());
    await f.page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), file);
    await f.page.getByRole('button', { name: 'Edit image', exact: true }).click();
    await expect(preview(f)).toBeVisible();
    await open(f, 'Crop');
    // gThumb's crop opens on the middle half of the picture (ImageSelector.vala).
    for (const [name, value] of [['Left', '60'], ['Top', '30'], ['Width', '120'], ['Height', '60']] as const) await expect(field(f, name)).toHaveValue(value);
    const box = (await f.edit.locator('.picture').boundingBox())!;
    // A press outside the rectangle starts another, ten pixels square, and the drag pulls its far corner.
    await f.page.mouse.move(box.x + 20, box.y + 10); await f.page.mouse.down();
    await f.page.mouse.move(box.x + 140, box.y + 90, { steps: 4 }); await f.page.mouse.up();
    for (const [name, value] of [['Left', '20'], ['Top', '10'], ['Width', '130'], ['Height', '90']] as const) await expect(field(f, name)).toHaveValue(value);
    await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.isVisible())!.setSize(940, 700));
    await expect(field(f, 'Width')).toHaveValue('130');
    // The rectangle is still drawn over the same pixels of the picture.
    await expect.poll(async () => {
      const picture = (await f.edit.locator('.picture').boundingBox())!, drawn = (await f.edit.locator('.selection').boundingBox())!;
      return [(drawn.x - picture.x) / picture.width * 240, (drawn.y - picture.y) / picture.height * 120, drawn.width / picture.width * 240, drawn.height / picture.height * 120].map(Math.round);
    }).toEqual([20, 10, 130, 90]);
    await apply(f); await sized(f, '130 × 90');
    for (const [format, label] of [['webp', 'WebP'], ['jpeg', 'JPEG'], ['png', 'PNG']] as const) {
      const output = path.join(f.root, `saved.${format === 'jpeg' ? 'jpg' : format}`);
      await f.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
      await saveAs(f, label);
      await expect(f.page.getByRole('tab').filter({ hasText: path.basename(output) })).toBeVisible();
      await expect(f.edit).toHaveAttribute('data-dirty', 'false');
      expect(await sharp(await readFile(output)).metadata()).toMatchObject({ width: 130, height: 90, format });
      const { data, info } = await sharp(await readFile(output)).raw().toBuffer({ resolveWithObject: true });
      if (format === 'jpeg') { expect(info.channels).toBe(3); expect(data[1]).toBeGreaterThan(120); expect(data[1]).toBeLessThan(135); }
      else { expect(info.channels).toBe(4); expect(data[3]).toBe(128); }
    }
    await button(f, 'Rotate Right').click();
    await f.page.getByRole('tab').filter({ hasText: 'saved.png' }).getByTitle('Close tab', { exact: true }).click();
    await f.page.getByRole('dialog', { name: 'Save Changes' }).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(f.page.getByRole('tab').filter({ hasText: 'saved.png' })).toHaveCount(0);
    expect(await sharp(await readFile(path.join(f.root, 'saved.png'))).metadata()).toMatchObject({ width: 90, height: 130 });
  } finally { await f.dispose(); }
});

test('1, 6 and 24 MP previews resolve full detail at 100%; 48 MP editing is rejected before decode', async () => {
  test.setTimeout(120_000);
  const f = await fixture();
  const timings: Array<{ pixels: number; openMs: number; detailMs: number }> = [];
  try {
    await f.app.evaluate(({ app }) => {
      const state = globalThis as typeof globalThis & { imageExportWindows: number };
      state.imageExportWindows = 0;
      app.on('browser-window-created', () => state.imageExportWindows++);
    });
    let expectedExports = 0;
    for (const [width, height] of [[1000, 1000], [3000, 2000], [6000, 4000]]) {
      const file = path.join(f.root, `${width}.png`);
      await writeFile(file, await sharp({ create: { width, height, channels: 3, background: '#8060c0' } }).png().toBuffer());
      await f.page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), file);
      const opened = Date.now();
      await f.page.getByRole('button', { name: 'Edit image', exact: true }).click();
      await expect(preview(f)).toBeVisible();
      const detail = Date.now();
      await button(f, '100%').click();
      // At 100% every pixel of the picture is on the screen: the pixels shown are as wide as the picture, and drawn that wide.
      await expect(f.edit.locator('.picture')).toHaveAttribute('data-shown-width', String(width));
      await expect(f.edit).toHaveAttribute('data-rendering', 'false');
      expect(Math.round((await f.edit.locator('.picture').boundingBox())!.width)).toBe(width);
      timings.push({ pixels: width * height, openMs: detail - opened, detailMs: Date.now() - detail });
      expect(await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
      if (width > 2048) expectedExports++;
      // Opening another image must not re-render retained editors at 100%.
      expect(await f.app.evaluate(() => (globalThis as typeof globalThis & { imageExportWindows: number }).imageExportWindows))
        .toBe(expectedExports);
    }
    const tooLarge = path.join(f.root, '48mp.png');
    await writeFile(tooLarge, await sharp({ create: { width: 8000, height: 6000, channels: 3, background: '#8060c0' } }).png().toBuffer());
    await f.page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), tooLarge);
    await f.page.getByRole('button', { name: 'Edit image', exact: true }).click();
    await expect(f.page.getByRole('alert')).toContainText(/pixel limit|24 megapixels/);
    await test.info().attach('image-size-timings.json', { body: JSON.stringify(timings, null, 2), contentType: 'application/json' });
  } finally { await f.dispose(); }
});

test('hidden full-resolution rendering preserves native focus and an unfinished Korean composition', async () => {
  const f = await fixture();
  try {
    const cdp = await f.page.context().newCDPSession(f.page);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    const input = f.page.locator('.location-bar input:visible'); await input.click(); await input.fill('');
    await f.page.evaluate(() => {
      const log = { blur: 0, starts: 0, ends: 0 }; (window as any).imageImeLog = log;
      const input = document.activeElement!;
      input.addEventListener('blur', () => log.blur++); window.addEventListener('blur', () => log.blur++);
      input.addEventListener('compositionstart', () => log.starts++); input.addEventListener('compositionend', () => log.ends++);
    });
    await cdp.send('Input.imeSetComposition', { text: 'ㅎ', selectionStart: 1, selectionEnd: 1 });
    await f.page.evaluate(async ({ file, recipe }) => {
      const doc = (await window.marktex.reloadDocument())!;
      const source = await window.marktex.imageEdit.open(file, doc.diskVersion);
      try {
        const bytes = await window.marktex.imageEdit.render(source.id, recipe);
        if (!bytes.length) throw Error('No rendered pixels.');
      } finally { window.marktex.imageEdit.release(source.id); }
    }, { file: f.file, recipe: initialRecipe('png') });
    expect(await f.page.evaluate(() => (window as any).imageImeLog)).toEqual({ blur: 0, starts: 1, ends: 0 });
    await cdp.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 });
    await expect(input).toHaveValue('한');
    await cdp.send('Input.insertText', { text: '한' });
    await expect(input).toHaveValue('한');
    expect(await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.isVisible())).toBe(true);
    await cdp.detach();
  } finally { await f.dispose(); }
});

test('releasing an original cancels a stalled export and destroys its hidden window', async () => {
  const f = await fixture();
  try {
    const recipe = initialRecipe('png');
    const sourceId = await f.page.evaluate(async ({ file, recipe }) => {
      const doc = (await window.marktex.reloadDocument())!;
      const source = await window.marktex.imageEdit.open(file, doc.diskVersion);
      await window.marktex.imageEdit.render(source.id, recipe);
      return source.id;
    }, { file: f.file, recipe });
    // Hold a real export renderer at its job request to deterministically model
    // a stalled decoder. Source release must not wait for the 90-second timeout.
    await f.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('image-export:job');
      ipcMain.handle('image-export:job', () => {
        (globalThis as any).imageJobWaiting = true; return new Promise(() => {});
      });
    });
    await f.page.evaluate(({ sourceId, recipe }) => {
      (window as any).pendingImageRender = window.marktex.imageEdit.render(sourceId, recipe).then(() => 'unexpected success', error => String(error));
    }, { sourceId, recipe });
    await expect.poll(() => f.app.evaluate(() => (globalThis as any).imageJobWaiting)).toBe(true);
    expect(await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => w.isVisible()).length)).toBe(1);
    await f.page.evaluate(sourceId => window.marktex.imageEdit.release(sourceId), sourceId);
    expect(await f.page.evaluate(() => (window as any).pendingImageRender)).toContain('no longer open');
    await expect.poll(() => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  } finally { await f.dispose(); }
});

/** How far two pictures' bytes are apart: how many differ, and by how much at most. */
const difference = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let differing = a.length === b.length ? 0 : Math.abs(a.length - b.length), most = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) { differing++; most = Math.max(most, Math.abs(a[i] - b[i])); }
  return { differing, most };
};
/** One pixel of the preview, counted in the picture's pixels. */
const pixel = (f: Fixture, x: number, y: number) => preview(f).evaluate((canvas: HTMLCanvasElement, at) => [...canvas.getContext('2d')!.getImageData(at.x, at.y, 1, 1).data].slice(0, 3), { x, y });
const RED = [255, 0, 0], BLUE = [0, 0, 255];

test('every colour tool leaves in the preview and in the saved file exactly what its arithmetic gives', async () => {
  // A picture in which neighbouring pixels differ, so every tool has something to change.
  const width = 96, height = 64, rgb = Buffer.alloc(width * height * 3), rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const colour = [Math.round(x * 255 / (width - 1)), Math.round(y * 255 / (height - 1)), (x * 7 + y * 13) % 256];
    rgb.set(colour, (y * width + x) * 3); rgba.set([...colour, 255], (y * width + x) * 4);
  }
  const f = await fixture(undefined, await sharp(rgb, { raw: { width, height, channels: 3 } }).png().toBuffer());
  try {
    const ops: ImageOp[] = [];
    const wanted = (list: ImageOp[]) => applyOps({ width, height, data: new Uint8ClampedArray(rgba) }, list);
    const shows = (list: ImageOp[] = ops) => expect.poll(async () => {
      const now = await shown(f), want = wanted(list);
      return now.width === want.width && now.height === want.height ? difference(now.data, want.data) : `${now.width} × ${now.height}`;
    }).toEqual({ differing: 0, most: 0 });
    const pressed = (name: string, on = 'true') => expect(button(f, name)).toHaveAttribute('aria-pressed', on);
    await shows();
    // A tool left by Back changes nothing, and neither does one applied with no method chosen:
    // pressing the chosen picture again takes the choice away (FilterGrid.vala).
    await open(f, 'Contrast'); await button(f, 'Back').click(); await expect(f.edit).toHaveAttribute('data-tool', '');
    await open(f, 'Grayscale'); await pressed('Brightness'); await shows([{ kind: 'grayscale', method: 'brightness' }]);
    await button(f, 'Brightness').click(); await pressed('Brightness', 'false'); await shows();
    await apply(f); await expect(f.edit).toHaveAttribute('data-dirty', 'false');

    // Each tool opens on gThumb's method and strength, shows the result before it is applied, and applies that.
    await open(f, 'Contrast'); await pressed('Balanced'); await expect(field(f, 'Amount')).toHaveValue('5');
    ops.push({ kind: 'contrast', method: 'balanced', amount: 5 }); await shows(); await apply(f); await shows();
    await open(f, 'Brightness'); await pressed('Gamma'); await expect(field(f, 'Amount')).toHaveValue('1.2');
    ops.push({ kind: 'brightness', method: 'gamma', amount: 1.2 }); await shows(); await apply(f); await shows();
    // Saturation opens ten above none and Reset takes it to none, where the picture is as it was (AdjustSaturation.vala:29-34, 43, 146).
    await open(f, 'Saturation'); await expect(field(f, 'Saturation')).toHaveValue('10');
    await shows([...ops, { kind: 'saturation', method: 'brightness', amount: 10 }]);
    await button(f, 'Reset').click(); await expect(field(f, 'Saturation')).toHaveValue('0'); await shows();
    await field(f, 'Saturation').fill('40');
    await shows([...ops, { kind: 'saturation', method: 'brightness', amount: 40 }]);
    // With Preview off the picture is shown as it was; the step is applied all the same.
    await f.edit.getByRole('switch', { name: 'Preview' }).uncheck(); await shows();
    ops.push({ kind: 'saturation', method: 'brightness', amount: 40 }); await apply(f); await shows();
    await open(f, 'Colors'); await field(f, 'Red').fill('30'); await field(f, 'Blue').fill('-20');
    ops.push({ kind: 'colors', red: 30, green: 0, blue: -20, value: 0 }); await shows(); await apply(f); await shows();
    await open(f, 'Focus'); await expect(field(f, 'Radius')).toHaveValue('2'); await expect(field(f, 'Threshold')).toHaveValue('0');
    ops.push({ kind: 'sharpen', amount: .5, radius: 2, threshold: 0 }); await shows(); await apply(f); await shows();
    await open(f, 'Special Effects');
    await expect(f.edit.getByRole('group', { name: 'Method' }).locator('[aria-pressed="true"]')).toHaveCount(0);
    await button(f, 'Vintage').click(); await expect(field(f, 'Amount')).toHaveValue('30');
    ops.push({ kind: 'effect', name: 'vintage', amount: .3, pattern: 'ordered' }); await shows(); await apply(f); await shows();
    // Censor works inside a rectangle that opens on the middle half; the slider's 20 of 100 is ten of the fifty pixels a tile may have (Censor.vala, Pixelize.vala).
    await open(f, 'Censor'); await pressed('Mosaic'); await field(f, 'Amount').fill('20');
    ops.push({ kind: 'censor', x: 24, y: 16, width: 48, height: 32, method: 'mosaic', amount: 10, colour: [0, 0, 0] }); await shows(); await apply(f); await shows();
    await open(f, 'Special Effects'); await button(f, '8 Colors').click(); await f.edit.getByLabel('Dots', { exact: true }).check();
    ops.push({ kind: 'effect', name: 'dither', amount: 0, pattern: 'dots' }); await shows(); await apply(f); await shows();
    await button(f, 'Undo').click(); ops.pop(); await shows();
    await open(f, 'Grayscale'); await button(f, 'Lightness').click();
    ops.push({ kind: 'grayscale', method: 'lightness' }); await shows(); await apply(f); await shows();
    await f.page.screenshot({ path: test.info().outputPath('colour-tools.png') });

    await button(f, 'Save').click();
    await expect(f.edit).toHaveAttribute('data-dirty', 'false');
    const saved = await sharp(await readFile(f.file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([saved.info.width, saved.info.height]).toEqual([width, height]);
    expect(difference(saved.data, wanted(ops).data)).toEqual({ differing: 0, most: 0 });
    // Not a picture the tools left alone.
    expect(difference(saved.data, rgba).differing).toBeGreaterThan(width * height);
  } finally { await f.dispose(); }
});

test('crop, resize and rotate follow gThumb\'s rules through to the saved file', async () => {
  const f = await fixture();
  try {
    const checked = (name: string) => expect(f.edit.getByLabel(name, { exact: true })).toBeChecked();
    const values = async (list: Record<string, number>) => { for (const [name, value] of Object.entries(list)) await expect(field(f, name)).toHaveValue(String(value)); };
    // Crop opens on the middle half with no shape imposed. Square keeps the rectangle's width.
    await open(f, 'Crop'); await checked('Disabled'); await values({ Left: 50, Top: 25, Width: 100, Height: 50 });
    await f.edit.getByLabel('Square', { exact: true }).check(); await values({ Left: 50, Top: 0, Width: 100, Height: 100 });
    await type(field(f, 'Left'), 0); await values({ Left: 0, Width: 100 });
    await button(f, 'Center').click(); await values({ Left: 50, Top: 0 });
    await f.edit.getByLabel('Disabled', { exact: true }).check();
    await button(f, 'Expand').click(); await values({ Left: 0, Top: 0, Width: 200, Height: 100 });
    // With a step, a side is a whole number of steps: 100 becomes six sixteens.
    await type(field(f, 'Step'), 16); await type(field(f, 'Width'), 100); await values({ Width: 96 });
    await type(field(f, 'Step'), 1); await type(field(f, 'Width'), 100); await type(field(f, 'Left'), 50); await values({ Left: 50, Top: 0, Width: 100, Height: 100 });
    // The guide drawn inside the rectangle: thirds at first (two strong and six faint lines each way), others on the Options page.
    await button(f, 'Options').click(); await checked('Rule of Thirds'); await expect(f.edit.locator('.selection .line')).toHaveCount(16);
    await f.edit.getByLabel('Golden Ratio', { exact: true }).check(); await expect(f.edit.locator('.selection .line')).toHaveCount(4);
    await f.edit.getByLabel('None', { exact: true }).check(); await expect(f.edit.locator('.selection .line')).toHaveCount(0);
    await button(f, 'Back').click(); await expect(f.edit).toHaveAttribute('data-tool', 'crop');
    await apply(f); await sized(f, '100 × 100');
    await expect.poll(async () => [await pixel(f, 25, 50), await pixel(f, 75, 50)]).toEqual([RED, BLUE]);

    // Resize keeps the picture's shape; a size offered is fitted to it, 100 × 100 inside 1280 × 720 being 720 × 720.
    await open(f, 'Resize'); await values({ Width: 100, Height: 100, 'Scale percent': 100 });
    await f.edit.getByRole('button', { name: /^720p/ }).click(); await values({ Width: 720, Height: 720 });
    await type(field(f, 'Scale percent'), 50); await values({ Width: 50, Height: 50 });
    await button(f, 'Options').click(); await checked('Image');
    await f.edit.getByLabel('Other', { exact: true }).check(); await expect(f.edit.getByLabel('Other aspect ratio')).toHaveValue('16:9');
    await checked('Other');
    await button(f, 'Back').click(); await values({ Width: 50, Height: 28 });
    await button(f, 'Reset').click(); await values({ Width: 100, Height: 100 });
    // Repeated lays the picture side by side from the top left corner instead of stretching it.
    await f.edit.getByLabel('Repeated', { exact: true }).check();
    await type(field(f, 'Width'), 220); await type(field(f, 'Height'), 150); await values({ Width: 220, Height: 150 });
    await apply(f); await sized(f, '220 × 150');
    await expect.poll(async () => [await pixel(f, 25, 50), await pixel(f, 75, 50), await pixel(f, 125, 50), await pixel(f, 175, 50), await pixel(f, 210, 50), await pixel(f, 25, 125), await pixel(f, 75, 125)])
      .toEqual([RED, BLUE, RED, BLUE, RED, RED, BLUE]);

    // Rotate opens on the bounding box. A quarter turn to the right brings the left edge to the top, as the picture showed while it was turned.
    await open(f, 'Rotate'); await checked('Bounding Box');
    await type(field(f, 'Angle'), 90);
    await expect(f.edit.locator('.picture canvas')).toHaveCSS('transform', /matrix/);
    await apply(f); await sized(f, '150 × 220');
    await expect.poll(async () => [await pixel(f, 75, 25), await pixel(f, 75, 75), await pixel(f, 75, 210)]).toEqual([RED, BLUE, RED]);
    // Crop Borders keeps the largest upright rectangle with no background in it.
    await open(f, 'Rotate'); await f.edit.getByLabel('Crop Borders', { exact: true }).check(); await type(field(f, 'Angle'), 10);
    const kept = rotatedSize(150, 220, 10, 'crop');
    expect(kept.width).toBeLessThan(150); expect(kept.height).toBeLessThan(220);
    await apply(f); await sized(f, `${kept.width} × ${kept.height}`);
    await button(f, 'Undo').click(); await sized(f, '150 × 220');
    // The size chosen is remembered for the next use, as gThumb's settings do. Original Size keeps the frame and fills what the turn uncovers.
    await open(f, 'Rotate'); await checked('Crop Borders');
    await f.edit.getByLabel('Original Size', { exact: true }).check(); await field(f, 'Background').fill('#00ff00'); await type(field(f, 'Angle'), 45);
    await apply(f); await sized(f, '150 × 220');
    await expect.poll(async () => [await pixel(f, 1, 1), await pixel(f, 148, 218)]).toEqual([[0, 255, 0], [0, 255, 0]]);
    await f.page.screenshot({ path: test.info().outputPath('geometry-tools.png') });

    await button(f, 'Save').click();
    await expect(f.edit).toHaveAttribute('data-dirty', 'false');
    const saved = await sharp(await readFile(f.file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([saved.info.width, saved.info.height]).toEqual([150, 220]);
    await expect.poll(async () => difference(saved.data, (await shown(f)).data)).toEqual({ differing: 0, most: 0 });
  } finally { await f.dispose(); }
});

test('the editor answers gThumb\'s keys, the wheel and the colour picker', async () => {
  const f = await fixture();
  try {
    const tool = (name: string) => expect(f.edit).toHaveAttribute('data-tool', name);
    const dirty = (state: boolean) => expect(f.edit).toHaveAttribute('data-dirty', String(state));
    await f.edit.locator('.preview').click({ position: { x: 4, y: 4 } });
    // Alt with a letter opens a tool, Escape leaves it with nothing changed, Ctrl+Enter applies it (Shortcuts.vala).
    await f.page.keyboard.press('Alt+p'); await tool('crop');
    await f.page.keyboard.press('Escape'); await tool(''); await dirty(false);
    await f.page.keyboard.press('Alt+g'); await tool('grayscale');
    await f.page.keyboard.press('Control+Enter'); await tool(''); await dirty(true);
    // gThumb's grey by brightness is 0.2125 of red: 54 of 255.
    await expect.poll(() => pixel(f, 50, 50)).toEqual([54, 54, 54]);
    await f.page.keyboard.press('Control+z'); await dirty(false); await expect.poll(() => pixel(f, 50, 50)).toEqual(RED);
    for (const [key, name] of [['Alt+a', 'contrast'], ['Alt+b', 'brightness'], ['Alt+t', 'saturation'], ['Alt+c', 'colors'], ['Alt+f', 'sharpen'], ['Alt+e', 'effects'], ['Alt+s', 'resize'], ['Alt+r', 'rotate'], ['p', 'picker']]) {
      await f.page.keyboard.press(key); await tool(name); await f.page.keyboard.press('Escape'); await tool('');
    }
    await dirty(false);
    // The viewer's keys for turning and mirroring edit the picture here.
    await f.page.keyboard.press('r'); await sized(f, '100 × 200'); await expect.poll(() => pixel(f, 50, 50)).toEqual(RED);
    await f.page.keyboard.press('Shift+r'); await sized(f, '200 × 100');
    await f.page.keyboard.press('m'); await expect.poll(() => pixel(f, 50, 50)).toEqual(BLUE);
    await f.page.keyboard.press('l'); await expect.poll(() => pixel(f, 50, 50)).toEqual(BLUE);
    for (let i = 0; i < 4; i++) await f.page.keyboard.press('Control+z');
    await dirty(false); await expect.poll(() => pixel(f, 50, 50)).toEqual(RED);
    // F4 is Revert to Saved: the picture as the file has it, in one step that Undo takes back.
    await f.page.keyboard.press('r'); await f.page.keyboard.press('m'); await sized(f, '100 × 200'); await dirty(true);
    await f.page.keyboard.press('F4'); await sized(f, '200 × 100'); await dirty(false);
    await f.page.keyboard.press('Control+z'); await sized(f, '100 × 200'); await dirty(true);
    await f.page.keyboard.press('F4'); await dirty(false);

    // The colour picker names the pixel under the pointer, in four notations, and where it is, counted from one.
    await open(f, 'Color Picker');
    await expect(button(f, 'Apply')).toHaveCount(0);
    const box = (await f.edit.locator('.picture').boundingBox())!;
    await f.page.mouse.click(box.x + box.width * .75, box.y + box.height / 2);
    // gThumb counts hue on a scale of 255 with blue at 171 (ColorPicker.vala:132-160), which reads 241 degrees, not 240.
    await expect(f.edit.locator('.code')).toHaveText(['#0000ff', 'rgb(0, 0, 255)', 'rgb(0%, 0%, 100%)', 'hsl(241, 100%, 50%)']);
    await expect(field(f, 'Left')).toHaveValue('151'); await expect(field(f, 'Top')).toHaveValue('51');
    await type(field(f, 'Left'), 10); await expect(f.edit.locator('.code').first()).toHaveText('#ff0000');
    await button(f, 'Copy Hex').click();
    await expect.poll(() => f.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('#ff0000');
    await button(f, 'Back').click(); await dirty(false);

    // The wheel zooms about the pointer; Full Image brings the whole picture back.
    const percent = async () => Number.parseInt(await f.edit.locator('.edit-zoom .percent').innerText(), 10);
    const before = await percent();
    await f.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await f.page.mouse.wheel(0, -240);
    await expect.poll(percent).toBeGreaterThan(before);
    await button(f, 'Full Image').click(); await expect.poll(percent).toBe(before);
    // Escape with no tool open leaves the editor for the viewer.
    await f.page.keyboard.press('Escape');
    await expect(f.page.locator('.image-editor')).toHaveCount(0);
    await expect(f.page.getByRole('region', { name: 'Image canvas' })).toBeVisible();
  } finally { await f.dispose(); }
});

test('the rectangle, the turn and the alignment line follow the pointer as gThumb\'s do', async () => {
  const f = await fixture({ width: 600, height: 400 });
  try {
    await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.isVisible())!.setSize(1400, 900));
    const picture = f.edit.locator('.picture');
    const values = async (list: Record<string, number>) => { for (const [name, value] of Object.entries(list)) await expect(field(f, name)).toHaveValue(String(value)); };
    /** A drag between two points given in the picture's pixels; the picture is shown at 100%. */
    const drag = async (from: [number, number], to: [number, number]) => {
      const box = (await picture.boundingBox())!;
      await f.page.mouse.move(box.x + from[0], box.y + from[1]); await f.page.mouse.down();
      await f.page.mouse.move(box.x + to[0], box.y + to[1], { steps: 5 }); await f.page.mouse.up();
    };
    await open(f, 'Crop');
    await expect.poll(async () => Math.round((await picture.boundingBox())!.width)).toBe(600);
    await values({ Left: 150, Top: 100, Width: 300, Height: 200 });
    // Inside the rectangle the pointer carries it; within forty pixels of an edge it moves that edge, at a corner two (ImageSelector.vala).
    await drag([300, 200], [360, 240]); await values({ Left: 210, Top: 140, Width: 300, Height: 200 });
    const box = (await picture.boundingBox())!;
    await f.page.mouse.move(box.x + 500, box.y + 240); await expect(picture).toHaveCSS('cursor', 'e-resize');
    await f.page.mouse.move(box.x + 360, box.y + 240); await expect(picture).toHaveCSS('cursor', 'grab');
    await drag([500, 240], [530, 240]); await values({ Left: 210, Top: 140, Width: 330, Height: 200 });
    await drag([215, 145], [205, 125]); await values({ Left: 200, Top: 120, Width: 340, Height: 220 });
    // Carried past the picture's edge it stops there.
    await drag([370, 230], [670, 480]); await values({ Left: 260, Top: 180, Width: 340, Height: 220 });
    await button(f, 'Back').click(); await expect(f.edit).toHaveAttribute('data-dirty', 'false');

    // Censor's rectangle has neither guide nor shade. The strength opens at 0.75 % of the longer side as the tile: 4 of 50 pixels, 8 on the slider.
    await open(f, 'Censor');
    await expect(f.edit.locator('.selection')).toHaveCount(1); await expect(f.edit.locator('.selection.shade, .selection .line')).toHaveCount(0);
    await expect(field(f, 'Amount')).toHaveValue('8');
    // Reset goes to the five pixels gThumb names as the mosaic's own default, ten on the slider (Pixelize.vala).
    await button(f, 'Reset').click(); await expect(field(f, 'Amount')).toHaveValue('10');
    await button(f, 'Blur').click(); await expect(field(f, 'Amount')).toHaveValue('40');
    await button(f, 'Color').click(); await f.edit.locator('input[type=color]').fill('#00ff00');
    await drag([20, 20], [110, 70]);
    await apply(f);
    await expect.poll(async () => [await pixel(f, 60, 50), await pixel(f, 125, 50), await pixel(f, 60, 85), await pixel(f, 10, 10)]).toEqual([[0, 255, 0], RED, RED, RED]);

    // Rotate: a drag turns the picture about its middle by the angle the pointer sweeps.
    await open(f, 'Rotate');
    const centre = async () => { const now = (await picture.boundingBox())!; return [now.x + now.width / 2, now.y + now.height / 2]; };
    let [cx, cy] = await centre();
    await f.page.mouse.move(cx + 200, cy); await f.page.mouse.down(); await f.page.mouse.move(cx + 200, cy + 200, { steps: 6 }); await f.page.mouse.up();
    await expect(field(f, 'Angle')).toHaveValue('45');
    await button(f, 'Reset').click(); await expect(field(f, 'Angle')).toHaveValue('0');
    // Align: a line drawn on the unturned picture gives the angle that makes it level, or upright.
    await type(field(f, 'Angle'), 30);
    await button(f, 'Align').click(); await expect(f.edit.locator('.tool-head strong')).toHaveText('Align');
    await expect(f.edit.locator('.picture canvas')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, -300, -200)');
    [cx, cy] = await centre();
    await f.page.mouse.move(cx - 100, cy - 10); await f.page.mouse.down(); await f.page.mouse.move(cx + 100, cy + 10, { steps: 4 }); await f.page.mouse.up();
    const line = await f.edit.locator('.align-line line').evaluate(node => { const box = node.getBoundingClientRect(); return [box.left, box.top, box.right, box.bottom].map(Math.round); });
    expect(line).toEqual([cx - 100, cy - 10, cx + 100, cy + 10].map(Math.round));
    await f.edit.getByLabel('Horizontal', { exact: true }).check();
    await button(f, 'Align').click(); await expect(f.edit.locator('.tool-head strong')).toHaveText('Rotate');
    // The line fell 20 in 200 to the right: atan(0.1) is 5.7 degrees, taken back.
    await expect(field(f, 'Angle')).toHaveValue('-5.7');
    await button(f, 'Align').click();
    [cx, cy] = await centre();
    await f.page.mouse.move(cx, cy - 100); await f.page.mouse.down(); await f.page.mouse.move(cx + 10, cy + 100, { steps: 4 }); await f.page.mouse.up();
    await f.edit.getByLabel('Vertical', { exact: true }).check();
    await button(f, 'Align').click();
    await expect(field(f, 'Angle')).toHaveValue('2.9');
    // Where the kept rectangle sits can be chosen only for Crop Borders.
    await expect(field(f, 'Position')).toBeDisabled();
    await f.edit.getByLabel('Crop Borders', { exact: true }).check(); await expect(field(f, 'Position')).toBeEnabled();
    const kept = rotatedSize(600, 400, 2.9, 'crop');
    await apply(f); await sized(f, `${kept.width} × ${kept.height}`);
    await f.page.screenshot({ path: test.info().outputPath('pointer-tools.png') });
  } finally { await f.dispose(); }
});
