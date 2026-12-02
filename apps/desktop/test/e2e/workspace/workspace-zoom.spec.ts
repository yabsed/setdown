import { pinch } from '../../support/electron/pinch';
import { electron } from '../../support/electron/electron-app';
import { expect, test } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { pdfFixture } from '../../support/media/pdf-fixture';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { disposeApplication, focusApplication } from '../../support/electron/electron-app';

async function activeTextZoom(page: import('@playwright/test').Page) {
  return page.evaluate(async () => {
    const id = document.querySelector<HTMLElement>('.git-diff-source-layer')?.closest<HTMLElement>('[data-zoom-tab]')?.dataset.zoomTab
      && document.querySelector('.git-diff-tab[aria-selected="true"]')
      ? document.querySelector<HTMLElement>('.git-diff-source-layer')!.closest<HTMLElement>('[data-zoom-tab]')!.dataset.zoomTab
      : document.querySelector<HTMLElement>('.document-tab[aria-selected="true"]')?.dataset.tabId;
    const snapshot = await window.marktex.getZoom();
    return snapshot.tabs?.[id ?? ''] ?? 100;
  });
}
type Application = Awaited<ReturnType<typeof electron.launch>>;
async function state(application: Application) {
  return application.evaluate(({ BrowserWindow }) => {
    const owner = BrowserWindow.getAllWindows().find(window => window.isVisible());
    if (!owner) throw new Error('No visible workspace');
    const rows = owner.contentView.children.flatMap(view => {
      if (!('webContents' in view)) return [];
      const contents = (view as Electron.WebContentsView).webContents;
      if (!contents.getURL().startsWith('marktex-preview://document/')) return [];
      return [{ id: contents.id, url: contents.getURL(), factor: contents.getZoomFactor(),
        visible: view.getVisible(), bounds: view.getBounds() }];
    });
    return { factor: owner.webContents.getZoomFactor(), size: owner.getContentSize(), rows };
  });
}
async function nativeWheel(application: Application, preview: boolean) {
  await application.evaluate(({ BrowserWindow }, usePreview) => {
    const owner = BrowserWindow.getAllWindows().find(window => window.isVisible());
    if (!owner) throw new Error('No visible workspace');
    const child = owner.contentView.children.find(view => view.getVisible() && 'webContents' in view);
    const contents = usePreview && child
      ? (child as Electron.WebContentsView).webContents : owner.webContents;
    contents.sendInputEvent({ type: 'mouseWheel', x: 100, y: 100,
      deltaX: 0, deltaY: 120, modifiers: ['control'], canScroll: true });
  }, preview);
}

for (const extension of ['md', 'txt']) test(`text wheel zoom and app shortcuts have independent scopes in ${extension}`, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-zoom-'));
  const file = path.join(root, `document.${extension}`);
  await writeFile(file, '# Zoom\n\n' + Array.from({ length: 100 }, (_, i) => `Paragraph ${i}\n\n`).join(''));
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  const options = { args: ['.', file], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } };
  let application = await electron.launch(options);
  try {
    const window = await application.firstWindow();
    await focusApplication(application);
    if (extension === 'md') await expect.poll(async () => (await state(application)).rows.some(row => row.visible)).toBe(true);
    else await expect(window.locator('.monaco-editor')).toBeVisible();
    const original = await state(application);
    const identity = original.rows.filter(row => row.visible).map(({ id, url }) => ({ id, url }));
    if (extension === 'md') await nativeWheel(application, true);
    else {
      await window.locator('.monaco-editor').hover();
      await window.keyboard.down('Control'); await window.mouse.wheel(0, -120); await window.keyboard.up('Control');
    }
    await expect.poll(() => activeTextZoom(window)).toBe(110);
    expect((await state(application)).factor).toBe(1);
    if (extension === 'md') {
      await expect.poll(async () => (await state(application)).rows.filter(row => row.visible).every(row => Math.abs(row.factor - 1.1) < .0001)).toBe(true);
      expect((await state(application)).rows.filter(row => row.visible).map(({ id, url }) => ({ id, url }))).toEqual(identity);
      await window.getByRole('button', { name: 'Switch to Editor', exact: true }).click();
    }
    await expect(window.locator('.monaco-editor')).toBeVisible();
    await expect.poll(() => window.locator('.monaco-editor .view-line').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeCloseTo(15.4, 1);
    await window.keyboard.press('Control+=');
    await expect.poll(async () => (await state(application)).factor).toBeCloseTo(1.1, 4);
    await window.keyboard.press('Control+-');
    await expect.poll(async () => (await state(application)).factor).toBe(1);
    await window.keyboard.press('Control+=');
    await window.keyboard.press('Control+0');
    await expect.poll(() => window.evaluate(async () => (await globalThis.window.marktex.getZoom()).app)).toBe(100);
    expect(await activeTextZoom(window)).toBe(110);
    await window.keyboard.press('Control+=');
    // App zoom persists; a new file tab starts with the document’s last content zoom.
    await disposeApplication(application);
    application = await electron.launch(options);
    const restored = await application.firstWindow();
    await focusApplication(application);
    await expect.poll(() => restored.evaluate(() => globalThis.window.marktex.getZoom())).toMatchObject({ app: 110, text: 100 });
    await expect.poll(async () => (await state(application)).factor).toBeCloseTo(1.1, 4);
    await expect.poll(() => activeTextZoom(restored)).toBe(110);
  } finally {
    await disposeApplication(application);
    await rm(root, { recursive: true, force: true });
  }
});

for (const extension of ['ts', 'pdf', 'svg']) test(`new ${extension} tabs restore the last zoom while navigation keeps and records the tab's zoom for that program`, async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-document-zoom-'));
  const file = path.join(root, `remembered.${extension}`), neighbor = path.join(root, 'neighbor.txt');
  // The picture is smaller than the window: a picture opens fitted, and only one that fits as it is opens at 100%.
  await writeFile(file, extension === 'pdf' ? pdfFixture() : extension === 'svg'
    ? '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="red"/></svg>'
    : 'const remembered = 1;\n');
  await writeFile(neighbor, 'Neighbor\n');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const options = { args: ['.', file], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } };
  let app = await electron.launch(options);
  try {
    let page = await app.firstWindow(); await focusApplication(app);
    const scope = extension === 'pdf' ? 'PDF' : extension === 'svg' ? 'image' : 'text';
    const reset = () => page.getByRole('button', { name: `Reset ${scope} zoom`, exact: true });
    const active = () => page.locator('.document-tab[aria-selected="true"]');
    const open = async (file: string) => { await page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), file); };
    const go = async (file: string) => {
      const address = page.getByRole('textbox', { name: 'Address or file path', exact: true });
      await address.fill(pathToFileURL(file).href); await address.press('Enter');
      await expect(active()).toContainText(path.basename(file));
    };
    const close = async () => { await active().getByTitle('Close tab', { exact: true }).click(); };
    const renderedFactor = async (factor: number) => {
      if (extension === 'pdf') await expect(page.getByRole('combobox', { name: 'PDF zoom' })).toHaveValue(String(factor));
      else if (extension === 'svg') await expect(page.getByRole('combobox', { name: 'Image zoom' })).toHaveValue(String(factor));
      else await expect.poll(() => page.locator('.monaco-editor:visible .view-line').first()
        .evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(14 * factor, 1);
    };
    await expect(reset()).toHaveText('100%');
    const firstId = await active().getAttribute('data-tab-id');
    await page.getByRole('button', { name: `Zoom ${scope} out`, exact: true }).click({ clickCount: 3 });
    await expect(reset()).toHaveText('70%'); await renderedFactor(.7);
    await close(); await open(file);
    await expect(reset()).toHaveText('70%'); await renderedFactor(.7);
    await expect(active()).not.toHaveAttribute('data-tab-id', firstId!);
    await close(); await open(neighbor);
    await page.getByRole('button', { name: 'Zoom text in', exact: true }).click({ clickCount: 2 });
    await expect(page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('120%');
    const existingId = await active().getAttribute('data-tab-id');
    const textReset = page.getByRole('button', { name: 'Reset text zoom', exact: true });
    await go(file);
    // Text after text: the remembered 70% must not replace the existing tab's 120%. A PDF or a picture is another
    // program, which this tab shows for the first time: 100%, neither the text's 120% nor the 70% the file was
    // left at in a tab that is gone. (Until 2026-12-02 a tab had one zoom for whatever it showed: 120%.)
    const sameProgram = extension === 'ts', carried = sameProgram ? 120 : 100;
    await expect(reset()).toHaveText(`${carried}%`); await renderedFactor(carried / 100);
    await expect(active()).toHaveAttribute('data-tab-id', existingId!);
    // From here on the tab's zoom for that program is its own: 90%, while its text stays at 120%.
    if (!sameProgram) {
      await page.getByRole('button', { name: `Zoom ${scope} out`, exact: true }).click();
      await expect(reset()).toHaveText('90%'); await renderedFactor(.9);
    }
    await go(neighbor); // Departure records the percentage, even without a zoom gesture on this document.
    await expect(textReset).toHaveText('120%');
    if (!sameProgram) {
      // The tab returns to the program and finds the zoom it left there, whatever it showed in between.
      await go(file);
      await expect(reset()).toHaveText('90%'); await renderedFactor(.9);
      await go(neighbor);
      await expect(textReset).toHaveText('120%');
    }
    await open(file);
    const recorded = sameProgram ? 120 : 90;
    await expect(reset()).toHaveText(`${recorded}%`); await renderedFactor(recorded / 100);
    await expect(active()).not.toHaveAttribute('data-tab-id', existingId!);
    await page.getByRole('button', { name: `Zoom ${scope} out`, exact: true }).click({ clickCount: sameProgram ? 5 : 2 });
    await expect(reset()).toHaveText('70%'); await close();
    await expect(page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('120%');
    await disposeApplication(app);
    app = await electron.launch(options); page = await app.firstWindow(); await focusApplication(app);
    await expect(reset()).toHaveText('70%'); await renderedFactor(.7);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('the latest zoom or close across windows seeds new tabs without changing tabs that remain open', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-zoom-close-order-'));
  const file = path.join(root, 'shared.ts'); await writeFile(file, 'const shared = true;\n');
  const neighbor = path.join(root, 'neighbor.ts'); await writeFile(neighbor, 'const neighbor = true;\n');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', file], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  try {
    const first = await app.firstWindow(); await focusApplication(app);
    const reset = (page: import('@playwright/test').Page) => page.getByRole('button', { name: 'Reset text zoom', exact: true });
    const open = (page: import('@playwright/test').Page) => page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), file);
    const close = (page: import('@playwright/test').Page) => page.getByRole('tab', { name: /shared.ts/ }).getByTitle('Close tab', { exact: true }).click();
    await first.getByRole('button', { name: 'Zoom text out', exact: true }).click({ clickCount: 3 });
    await expect(reset(first)).toHaveText('70%');
    await first.evaluate(() => window.marktex.executeApplicationMenuItem('menu-new-window'));
    await expect.poll(() => app.windows().filter(page => page.url().startsWith('file:')).length).toBe(2);
    const second = app.windows().find(page => page !== first && page.url().startsWith('file:'))!;
    await open(second); await expect(reset(second)).toHaveText('70%');
    await second.getByRole('button', { name: 'Zoom text in', exact: true }).click({ clickCount: 5 });
    await expect(reset(second)).toHaveText('120%'); await expect(reset(first)).toHaveText('70%');
    // Closing the unchanged 70% tab is more recent than the other tab's 120% gesture.
    await close(first); await open(first);
    await expect(reset(first)).toHaveText('70%'); await expect(reset(second)).toHaveText('120%');
    await close(first);
    // The last close wins even without another zoom gesture in that window.
    await close(second); await open(first);
    await expect(reset(first)).toHaveText('120%');
    // Updates from a still-open tab become the next new tab's initial value too.
    await first.getByRole('button', { name: 'Zoom text out', exact: true }).click({ clickCount: 4 });
    await expect(reset(first)).toHaveText('80%'); await open(second);
    await expect(reset(second)).toHaveText('80%');
    await second.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect(reset(second)).toHaveText('90%'); await expect(reset(first)).toHaveText('80%');
    const address = first.getByRole('textbox', { name: 'Address or file path', exact: true });
    await address.fill(pathToFileURL(neighbor).href); await address.press('Enter');
    await expect(first.getByRole('tab', { name: /neighbor.ts/ })).toHaveAttribute('aria-selected', 'true');
    await close(second); // Remembered shared.ts is now 90%.
    await address.fill(pathToFileURL(file).href); await address.press('Enter');
    await expect(first.getByRole('tab', { name: /shared.ts/ })).toHaveAttribute('aria-selected', 'true');
    await expect(reset(first)).toHaveText('80%'); // Entering it records the retained 80% immediately.
    await open(second); await expect(reset(second)).toHaveText('80%');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('code tabs keep independent zoom across files, splits, other windows and restart without losing Undo', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-code-font-'));
  const first = path.join(root, 'first.ts'), second = path.join(root, 'second.py');
  const markdown = path.join(root, 'reader.md');
  await writeFile(first, 'const first = 1;\n'); await writeFile(second, 'second = 2\n');
  await writeFile(markdown, '# Independent reader\n');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const options = { args: ['.', first], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } };
  let app = await electron.launch(options);
  const font = (page: import('@playwright/test').Page) => page.locator('.monaco-editor:visible .view-line').first()
    .evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  try {
    const page = await app.firstWindow(); await focusApplication(app);
    const reset = page.getByRole('button', { name: 'Reset text zoom', exact: true });
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await expect(editor).toBeEditable();
    await editor.press('Control+End'); await editor.pressSequentially('// Font undo sentinel');
    await page.locator('.monaco-editor').hover();
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -80); await page.keyboard.up('Control');
    await expect(reset).toHaveText('110%'); await expect.poll(() => font(page)).toBeCloseTo(15.4, 1);
    await page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), second);
    await expect(page.getByRole('tab', { name: /second.py/ })).toHaveAttribute('aria-selected', 'true');
    await expect(reset).toHaveText('100%'); await expect.poll(() => font(page)).toBeCloseTo(14, 1);
    await page.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect(reset).toHaveText('110%');
    await page.getByRole('tab', { name: /first.ts/ }).click();
    await expect(reset).toHaveText('110%'); await expect.poll(() => font(page)).toBeCloseTo(15.4, 1);
    await expect(page.locator('.editor-surface')).toContainText('Font undo sentinel');
    await editor.press('Control+z'); await expect(page.locator('.editor-surface')).not.toContainText('Font undo sentinel');

    // A wheel over the unfocused split changes only that split’s tab.
    const data = await page.evaluateHandle(() => new DataTransfer());
    await page.getByRole('tab', { name: /second.py/ }).dispatchEvent('dragstart', { dataTransfer: data });
    const body = page.locator('.group-body').first(), box = (await body.boundingBox())!;
    const point = { clientX: box.x + box.width * .98, clientY: box.y + box.height * .5, dataTransfer: data };
    await body.dispatchEvent('dragover', point); await body.dispatchEvent('drop', point); await data.dispose();
    await expect(page.locator('.editor-group')).toHaveCount(2);
    const editors = page.locator('.monaco-editor:visible');
    await expect(editors).toHaveCount(2);
    await editors.first().hover();
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -80); await page.keyboard.up('Control');
    await expect(reset).toHaveText(['120%', '110%']);
    await expect.poll(() => editors.first().locator('.view-line').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeCloseTo(16.8, 1);
    await expect.poll(() => editors.last().locator('.view-line').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeCloseTo(15.4, 1);

    await page.evaluate(() => window.marktex.executeApplicationMenuItem('menu-new-window'));
    await expect.poll(() => app.windows().filter(window => window.url().startsWith('file:')).length).toBe(2);
    const other = app.windows().find(window => window !== page && window.url().startsWith('file:'))!;
    await other.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), second);
    await expect.poll(() => font(other)).toBeCloseTo(15.4, 1);
    await other.getByRole('button', { name: 'Zoom text in', exact: true }).click({ clickCount: 2 });
    await expect(other.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('130%');
    await expect(reset).toHaveText(['120%', '110%']);
    await expect.poll(() => font(page)).toBeCloseTo(16.8, 1);
    await other.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), markdown);
    await expect(other.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('100%');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().flatMap(owner =>
      owner.contentView.children.filter(view => view.getVisible() && 'webContents' in view)
        .map(view => (view as Electron.WebContentsView).webContents.getZoomFactor())))).toEqual([1]);
    await page.keyboard.press('Control+0'); await expect(reset).toHaveText(['120%', '110%']);

    await disposeApplication(app);
    app = await electron.launch(options);
    const restored = await app.firstWindow(); await focusApplication(app);
    await expect(restored.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('120%');
    await expect.poll(() => font(restored)).toBeCloseTo(16.8, 1);
    await restored.getByRole('button', { name: 'Reset text zoom', exact: true }).click();
    await expect.poll(() => font(restored)).toBe(14);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('PDF and image wheel zoom preserve the cursor point, file state and fit mode across app zoom', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-media-zoom-'));
  const pdf = path.join(root, 'one.pdf'), other = path.join(root, 'two.pdf');
  const image = path.join(root, 'large.svg'), otherImage = path.join(root, 'other.svg');
  await writeFile(pdf, pdfFixture()); await writeFile(other, pdfFixture());
  for (const file of [image, otherImage]) await writeFile(file, '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1800"><rect width="2400" height="1800" fill="skyblue"/></svg>');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', pdf], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  try {
    const page = await app.firstWindow(); await focusApplication(app);
    const reader = page.getByRole('region', { name: 'PDF reader', exact: true });
    await expect(reader).toHaveAttribute('data-pdf-pages', '12');
    const pdfZoom = () => reader.getByRole('combobox', { name: 'PDF zoom' });
    await expect(pdfZoom()).toHaveValue('1');
    await reader.getByRole('button', { name: 'Fit width', exact: true }).click();
    await expect(pdfZoom()).toHaveValue('page-width');
    const width = await reader.locator('.page').first().evaluate(node => node.getBoundingClientRect().width);
    await page.keyboard.press('Control+=');
    await expect.poll(() => reader.locator('.page').first().evaluate(node => node.getBoundingClientRect().width)).toBeLessThan(width - 20);
    await expect(pdfZoom()).toHaveValue('page-width');
    await page.keyboard.press('Control+0');
    await reader.getByRole('button', { name: '100%', exact: true }).click();
    const target = reader.locator('.page').first();
    const box = (await target.boundingBox())!;
    const point = { x: box.x + box.width * .45, y: box.y + 180 };
    const coordinate = () => target.evaluate((node, point) => {
      const r = node.getBoundingClientRect(); return [(point.x - r.left) / r.width, (point.y - r.top) / r.height];
    }, point);
    await pinch(app, 1.3, target);
    await expect.poll(async () => Number(await pdfZoom().inputValue())).toBeGreaterThan(1);
    await reader.getByRole('button', { name: '100%', exact: true }).click();
    const before = await coordinate();
    await page.mouse.move(point.x, point.y); await page.keyboard.down('Control');
    await page.mouse.wheel(0, -80); await page.keyboard.up('Control');
    await expect.poll(async () => Number(await pdfZoom().inputValue())).toBeGreaterThan(1);
    const after = await coordinate();
    expect(Math.abs(after[0] - before[0])).toBeLessThan(.005);
    expect(Math.abs(after[1] - before[1])).toBeLessThan(.005);
    await expect(page.getByRole('button', { name: 'Reset PDF zoom', exact: true })).toHaveText(`${Math.round(Number(await pdfZoom().inputValue()) * 100)}%`);
    await page.getByRole('button', { name: 'Reset PDF zoom', exact: true }).click();
    await expect(pdfZoom()).toHaveValue('1');
    await page.getByRole('button', { name: 'Zoom PDF in', exact: true }).click();
    await expect.poll(async () => Number(await pdfZoom().inputValue())).toBeCloseTo(1.1, 4);
    const savedPdfZoom = await pdfZoom().inputValue();
    expect((await state(app)).factor).toBe(1);
    expect(await activeTextZoom(page)).toBe(110);
    await page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), other);
    await expect(reader).toHaveAttribute('data-pdf-pages', '12'); await expect(pdfZoom()).toHaveValue('1');
    await page.getByRole('tab').filter({ hasText: 'one.pdf' }).click();
    await expect(pdfZoom()).toHaveValue(savedPdfZoom);
    await page.keyboard.press('Control+0'); await expect(pdfZoom()).toHaveValue(savedPdfZoom);
    await page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), image);
    const imageReader = page.getByRole('region', { name: 'Image reader', exact: true });
    await expect(imageReader).toHaveAttribute('data-image-ready', 'true');
    // A picture larger than the window opens fitted; an explicit zoom is chosen from the viewer's own list.
    const imageZoom = () => imageReader.getByRole('combobox', { name: 'Image zoom' });
    await expect(imageZoom()).toHaveValue('fit');
    await imageZoom().selectOption('1');
    const viewport = imageReader.getByRole('region', { name: 'Image canvas' });
    await viewport.evaluate(node => { node.scrollLeft = 500; node.scrollTop = 400; });
    const imageBox = (await viewport.boundingBox())!;
    const imagePoint = { x: imageBox.x + 240, y: imageBox.y + 210 };
    const imageCoordinate = () => imageReader.locator('img').evaluate((node, point) => {
      const r = node.getBoundingClientRect(); return [(point.x - r.left) / r.width, (point.y - r.top) / r.height];
    }, imagePoint);
    await pinch(app, 1.3, viewport);
    await expect.poll(async () => Number(await imageZoom().inputValue())).toBeGreaterThan(1);
    await imageZoom().selectOption('1');
    const imageBefore = await imageCoordinate();
    await page.mouse.move(imagePoint.x, imagePoint.y); await page.keyboard.down('Control');
    await page.mouse.wheel(0, -80); await page.keyboard.up('Control');
    await expect.poll(async () => Number(await imageZoom().inputValue())).toBeCloseTo(1.1, 4);
    const imageAfter = await imageCoordinate();
    expect(Math.abs(imageAfter[0] - imageBefore[0])).toBeLessThan(.001);
    expect(Math.abs(imageAfter[1] - imageBefore[1])).toBeLessThan(.001);
    await page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), otherImage);
    // Another picture is not given this one's zoom: it opens fitted.
    await expect(imageReader).toHaveAttribute('data-image-ready', 'true'); await expect(imageZoom()).toHaveValue('fit');
    await page.getByRole('tab').filter({ hasText: 'large.svg' }).click();
    await expect(imageZoom()).toHaveValue('1.1');
    await expect(page.getByRole('button', { name: 'Reset image zoom', exact: true })).toHaveText('110%');
    await page.getByRole('button', { name: 'Reset image zoom', exact: true }).click();
    await expect(imageZoom()).toHaveValue('1');
    await page.getByRole('button', { name: 'Zoom image in', exact: true }).click();
    await expect(imageZoom()).toHaveValue('1.1');
    await page.keyboard.press('Control+='); await page.keyboard.press('Control+0');
    await expect(imageZoom()).toHaveValue('1.1');
    expect(await activeTextZoom(page)).toBe(110);
    await imageZoom().selectOption('fit-width');
    await expect(imageZoom()).toHaveValue('fit-width');
    const fitWidth = await imageReader.locator('img').evaluate(node => node.getBoundingClientRect().width);
    await page.keyboard.press('Control+=');
    await expect.poll(() => imageReader.locator('img').evaluate(node => node.getBoundingClientRect().width)).toBeLessThan(fitWidth - 20);
    await expect(imageZoom()).toHaveValue('fit-width');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

for (const extension of ['md', 'ts']) test(`Git review, ordinary editors and a second window preserve ${extension} zoom scopes without replacing models`, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-review-zoom-'));
  const file = path.join(root, `review.${extension}`);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  git('init', '-b', 'main'); git('config', 'user.email', 'test@example.test'); git('config', 'user.name', 'Test');
  await writeFile(path.join(root, '.gitignore'), 'config/\n');
  await writeFile(file, '# Before\n\nText\n'); git('add', '.'); git('commit', '-m', 'base');
  await writeFile(file, '# After\n\nText\n');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', file], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  try {
    const page = await app.firstWindow(); await focusApplication(app);
    const menuIds = await page.evaluate(async () => (await window.marktex.getApplicationMenu('application-menu-view')).map(item => item.id));
    expect(menuIds).toContain('menu-reset-zoom');
    expect(menuIds).not.toContain('menu-reset-text-zoom');
    expect(menuIds).not.toContain('menu-reset-terminal-zoom');
    await page.evaluate(folder => window.marktex.restoreProjectFolder(folder), root);
    await page.reload();
    await page.getByRole('button', { name: 'Toggle Folder Tools' }).click();
    await page.getByRole('button', { name: 'Source Control', exact: true }).click();
    await page.locator('.scm-group').filter({ has: page.getByText('CHANGES', { exact: true }) }).locator('.git-change-open').click();
    const editor = page.getByRole('textbox', { name: 'Current document', exact: true });
    await expect(editor).toBeEditable();
    // A late review refresh used to reset column one between keystrokes.
    // Yield during typing so that race remains observable before testing zoom.
    await editor.press('Control+End'); await editor.pressSequentially('Zo');
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await editor.pressSequentially('om undo sentinel');
    await pinch(app, 1.3, page.locator('.git-diff-editor .monaco-editor').last());
    await expect.poll(() => activeTextZoom(page)).toBeGreaterThan(100);
    await page.getByRole('button', { name: 'Reset text zoom', exact: true }).click();
    await expect.poll(() => activeTextZoom(page)).toBe(100);
    await page.locator('.git-diff-editor .monaco-editor').last().hover();
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -80); await page.keyboard.up('Control');
    await expect.poll(() => activeTextZoom(page)).toBe(110);
    await expect.poll(() => page.locator('.git-diff-editor .view-line').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeCloseTo(15.4, 1);
    await expect(page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('110%');
    await page.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect(editor).toBeEditable();
    await expect(page.locator('.git-diff-editor')).toContainText('Zoom undo sentinel');
    await expect(page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('120%');
    await page.getByRole('button', { name: 'Zoom text out', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Reset text zoom', exact: true })).toHaveText('110%');
    // Text sizing must retain the editable model and undo stack.
    await editor.press('Control+z');
    await expect(page.locator('.git-diff-editor')).not.toContainText('Zoom undo sentinel');
    await page.getByRole('tab').filter({ hasText: `review.${extension}` }).first().click();
    if (extension === 'md') await page.getByRole('button', { name: 'Switch to Editor', exact: true }).click();
    await expect.poll(() => page.locator('.editor-surface .view-line').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeCloseTo(14, 1);
    await page.evaluate(() => window.marktex.executeApplicationMenuItem('menu-new-window'));
    const shells = () => app.windows().filter(window => window.url().startsWith('file:'));
    await expect.poll(() => shells().length).toBe(2);
    const second = shells().find(window => window !== page)!;
    await expect.poll(() => second.evaluate(() => window.marktex.getZoom())).toMatchObject({ text: 100, app: 100 });
    await second.evaluate(() => window.marktex.executeApplicationMenuItem('menu-zoom-in'));
    await expect.poll(() => page.evaluate(() => window.marktex.getZoom())).toMatchObject({ text: 100, app: 110 });
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(window => Math.abs(window.webContents.getZoomFactor() - 1.1) < .0001))).toBe(true);
    await second.getByRole('button', { name: 'New Document', exact: true }).click();
    const reset = second.getByRole('button', { name: 'Reset text zoom', exact: true });
    await second.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect(reset).toHaveText('110%');
    await reset.click();
    await expect(reset).toHaveText('100%');
    await expect.poll(() => page.locator('.editor-surface .view-line').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeCloseTo(14, 1);
    expect(await page.evaluate(async () => (await window.marktex.getZoom()).app)).toBe(110);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('two Markdown tabs retain independent zoom in native readers and Monaco', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-markdown-tab-zoom-'));
  const first = path.join(root, 'first.md'), second = path.join(root, 'second.md');
  await writeFile(first, '# First\n\nFirst tab text\n');
  await writeFile(second, '# Second\n\nSecond tab text\n');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', first], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  try {
    const page = await app.firstWindow(); await focusApplication(app);
    const reset = page.getByRole('button', { name: 'Reset text zoom', exact: true });
    const increase = page.getByRole('button', { name: 'Zoom text in', exact: true });
    const nativeFactor = async () => (await state(app)).rows.find(row => row.visible)?.factor;
    await expect.poll(nativeFactor).toBe(1);
    for (let gesture = 0; gesture < 5; gesture++) {
      const previous = (await nativeFactor())!;
      await pinch(app, 1.02);
      await expect.poll(nativeFactor).toBeGreaterThan(previous);
    }
    const pinched = (await nativeFactor())!;
    await pinch(app, .75);
    await expect.poll(nativeFactor).toBeLessThan(pinched);
    expect((await state(app)).factor).toBe(1);
    await reset.click(); await expect.poll(nativeFactor).toBe(1);
    await increase.click(); await expect(reset).toHaveText('110%');
    await expect.poll(nativeFactor).toBeCloseTo(1.1, 4);
    await page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), second);
    await expect(page.getByRole('tab', { name: /second.md/ })).toHaveAttribute('aria-selected', 'true');
    await expect(reset).toHaveText('100%'); await expect.poll(nativeFactor).toBe(1);
    await increase.click(); await increase.click(); await expect(reset).toHaveText('120%');
    await expect.poll(nativeFactor).toBeCloseTo(1.2, 4);
    await page.getByRole('tab', { name: /first.md/ }).click();
    await expect(reset).toHaveText('110%'); await expect.poll(nativeFactor).toBeCloseTo(1.1, 4);
    await page.getByRole('button', { name: 'Switch to Editor', exact: true }).click();
    const font = () => page.locator('.focused-content .view-line').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize));
    await expect.poll(font).toBeCloseTo(15.4, 1);
    await reset.click(); await expect.poll(font).toBe(14);
    await page.getByRole('tab', { name: /second.md/ }).click();
    await expect(reset).toHaveText('120%'); await expect.poll(nativeFactor).toBeCloseTo(1.2, 4);
    await page.getByRole('button', { name: 'Switch to Editor', exact: true }).click();
    await expect.poll(font).toBeCloseTo(16.8, 1);
    await page.getByRole('tab', { name: /first.md/ }).click();
    await expect(reset).toHaveText('100%'); await expect.poll(font).toBe(14);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});


test('touchpad pinch zooms text, notebook outputs and terminal tabs independently', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-pinch-'));
  const file = path.join(root, 'first.txt'), notebook = path.join(root, 'cells.ipynb');
  await writeFile(file, 'Original text\n');
  await writeFile(notebook, JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
    { id: 'output', cell_type: 'code', metadata: {}, source: 'print(42)', execution_count: 1,
      outputs: [{ output_type: 'stream', name: 'stdout', text: '42\n' }] },
  ] }));
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', file], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  try {
    const page = await app.firstWindow(); await focusApplication(app);
    const editor = page.locator('.editor-surface .monaco-editor');
    await expect(editor).toBeVisible();
    for (let gesture = 0; gesture < 5; gesture++) {
      const previous = await activeTextZoom(page);
      await pinch(app, 1.02, editor);
      await expect.poll(() => activeTextZoom(page)).toBeGreaterThan(previous);
    }
    const textZoom = await activeTextZoom(page);
    await page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), notebook);
    const output = page.locator('.notebook-outputs');
    await expect(output).toContainText('42');
    await pinch(app, 1.3, output);
    await expect.poll(() => activeTextZoom(page)).toBeGreaterThan(100);
    const notebookZoom = await activeTextZoom(page);
    await page.locator('.new-terminal-tab-button').click();
    const terminal = page.getByRole('region', { name: 'Terminal', exact: true });
    await expect(terminal).toBeVisible();
    await pinch(app, 1.3, terminal);
    await expect.poll(() => activeTextZoom(page)).toBeGreaterThan(100);
    expect((await state(app)).factor).toBe(1);
    await page.getByRole('tab', { name: /first.txt/ }).click();
    await expect.poll(() => activeTextZoom(page)).toBe(textZoom);
    await page.getByRole('tab', { name: /cells.ipynb/ }).click();
    await expect.poll(() => activeTextZoom(page)).toBe(notebookZoom);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});
