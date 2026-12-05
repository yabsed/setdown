import { expect, test } from '@playwright/test';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { disposeApplication } from '../support/electron/electron-app';
import { canvasPixel, canvasRegion, control, launchVideo, near, player, ready, shownSeconds, showControls, videoFixtures } from '../support/media/video-player';

const red = [255, 0, 0], green = [0, 255, 0], blue = [0, 0, 255], white = [255, 255, 255];
const quadrants = async (page: import('@playwright/test').Page) => [await canvasPixel(page, .25, .35), await canvasPixel(page, .75, .35), await canvasPixel(page, .25, .65), await canvasPixel(page, .75, .65)];
const shows = (pixels: number[][], colours: number[][]) => pixels.every((pixel, index) => near(pixel, colours[index], 60));
/**
 * The run was asked to draw on the NVIDIA GPU of a computer with two (what GNOME's "Launch using Discrete Graphics
 * Card" sets). Chromium cannot take the engine's buffers from that driver (measured with 620.73.04 on X11:
 * "Could not find SharedImageBackingFactory"); the engine finds that out by its test picture and copies.
 */
const onNvidia = process.env.__NV_PRIME_RENDER_OFFLOAD === '1' && process.env.__GLX_VENDOR_LIBRARY_NAME === 'nvidia';
const yellow = (pixels: number[]) => { let found = 0; for (let index = 0; index < pixels.length; index += 4) if (pixels[index] > 200 && pixels[index + 1] > 200 && pixels[index + 2] < 90) found++; return found; };

async function folder(): Promise<{ root: string; films: string; config: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-video-gpu-')), films = path.join(root, 'films');
  await mkdir(films);
  for (const name of ['quadrants.mp4', 'sideways.mp4']) await copyFile(path.join(videoFixtures, name), path.join(films, name));
  await copyFile(path.join(videoFixtures, 'film.smi'), path.join(films, 'quadrants.smi'));
  return { root, films, config: path.join(root, 'config') };
}

// The private compositor of this run draws on the computer's real GPU, where there is one: the only hidden display
// on which Chromium takes the engine's buffers as they are. Without a GPU the same steps check the copied pictures.
if (process.env.SETDOWN_TEST_DISPLAY === 'xwayland') for (const forced of [false, true]) test(forced
  ? 'the player copies its pictures when it is told to leave the GPU buffers alone, and shows the same film'
  : 'the player shows the engine\'s GPU buffers upright, in the film\'s colours, at the size of its frame', async () => {
  const { root, films, config } = await folder();
  const app = await launchVideo(path.join(films, 'quadrants.mp4'), config, forced ? { SETDOWN_VIDEO_ENGINE: 'software' } : {});
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    const accelerated = await app.evaluate(({ app }) => (app.getGPUFeatureStatus() as { gpu_compositing?: string }).gpu_compositing === 'enabled');
    // Shared buffers where Chromium composites on a GPU that can take them; copies where it does not, or where it was told to.
    const mode = accelerated && !forced && !onNvidia ? 'gpu' : 'software';
    await expect(reader).toHaveAttribute('data-video-mode', mode);
    await expect(reader).toHaveAttribute('data-video-engine', 'mpv');
    // Row 0 of a buffer is the top line and its bytes are blue, green, red: a flipped or swapped import shows here.
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);
    const ground = await canvasPixel(page, .5, .01);
    expect(near(ground, red, 80) || near(ground, green, 80)).toBe(false);

    // Pictures keep coming: the clock moves and the test picture stays what it is.
    const before = await shownSeconds(page);
    await expect.poll(() => shownSeconds(page)).toBeGreaterThan(before);

    // A new frame size is a new set of buffers; the picture fills it at once and is still upright.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 640));
    const canvas = reader.locator('canvas[data-video-canvas]');
    await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => Math.abs(node.width - Math.round(node.getBoundingClientRect().width * devicePixelRatio)) <= 1
      && Math.abs(node.height - Math.round(node.getBoundingClientRect().height * devicePixelRatio)) <= 1)).toBe(true);
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);

    // Text is drawn by mpv into the same buffer: the yellow word of the CP949 subtitle file.
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await showControls(page);
    const bar = (await reader.getByRole('slider', { name: 'Position', exact: true }).boundingBox())!;
    await page.mouse.click(bar.x + bar.width * .45, bar.y + bar.height / 2);
    await expect.poll(() => shownSeconds(page)).toBe(4);
    // In the wide frame the picture reaches the lower edge, and so does its second row of text.
    const lower = { x: .2, y: .6, width: .6, height: .4 };
    await expect.poll(async () => yellow(await canvasRegion(page, lower))).toBeGreaterThan(40);
    await page.keyboard.press('c');
    await expect.poll(async () => yellow(await canvasRegion(page, lower))).toBe(0);

    // Mirrored by a filter, turned by the renderer (the GPU's own turn, or the filter that stands in for it).
    await (await control(page, 'Options')).click();
    await reader.getByRole('button', { name: 'Flip Horizontally', exact: true }).click();
    await expect.poll(async () => shows(await quadrants(page), [green, red, white, blue])).toBe(true);
    await reader.getByRole('button', { name: 'Rotate Right', exact: true }).click();
    // The mirrored picture turned a quarter: its left column (green over white) is now the top row, read from the right.
    await expect.poll(async () => near(await canvasPixel(page, .47, .3), white, 60) && near(await canvasPixel(page, .53, .3), green, 60)
      && near(await canvasPixel(page, .47, .7), blue, 60) && near(await canvasPixel(page, .53, .7), red, 60)).toBe(true);
    await reader.getByRole('button', { name: 'Reset All', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);

    // Decoding leaves the GPU with the switch of the Preferences and comes back with it; the picture stays.
    const decoder = await reader.getAttribute('data-video-decoder');
    await page.mouse.click((await reader.boundingBox())!.x + 300, (await reader.boundingBox())!.y + 120, { button: 'right' });
    await expect.poll(() => app.windows().some(window => window.url().includes('menu-overlay=1'))).toBe(true);
    await app.windows().find(window => window.url().includes('menu-overlay=1'))!.getByRole('menuitem', { name: /^Preferences/ }).click();
    const hardware = reader.getByRole('dialog', { name: 'Preferences', exact: true }).getByRole('switch', { name: /^Hardware Acceleration/ });
    await hardware.uncheck();
    await expect(reader).toHaveAttribute('data-video-decoder', '');
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);
    await hardware.check();
    await expect(reader).toHaveAttribute('data-video-decoder', decoder ?? '');
    await page.keyboard.press('Escape');
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);

    // A recording stored on its side is turned as its file says, in the same engine.
    await (await control(page, 'Next')).click();
    await expect(page.locator('.document-tab[aria-selected="true"]')).toContainText('sideways.mp4');
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);
    await expect(player(page)).toHaveAttribute('data-video-mode', mode);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

// A driver whose buffers Chromium takes and then shows wrong (the NVIDIA one does this) is found out only by the
// test picture, when the film is already open in the first host. SETDOWN_VIDEO_GPU_TEST=fail gives that verdict on a GPU that works.
if (process.env.SETDOWN_TEST_DISPLAY === 'xwayland') test('goes over to copied pictures when the page saw the test picture wrong: a pause pressed meanwhile, the picture and the subtitles are all there', async () => {
  const { root, films, config } = await folder();
  const app = await launchVideo(path.join(films, 'quadrants.mp4'), config, { SETDOWN_VIDEO_GPU_TEST: 'fail' });
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    // Pressed while the engine is still finding out: the key is not lost with the host that goes.
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-mode', 'software');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await expect(reader.locator('[data-video-duration]')).toHaveText('0:10');
    // The paused film shows its picture, upright and in its colours, and stays where it was.
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);
    expect(await shownSeconds(page)).toBeLessThan(2);
    // The subtitle file beside the film is a track of the host that stayed, and the one in the reader's language is on.
    await expect(reader).toHaveAttribute('data-video-subtitle', /^\d+$/);
    await showControls(page);
    const bar = (await reader.getByRole('slider', { name: 'Position', exact: true }).boundingBox())!;
    await page.mouse.click(bar.x + bar.width * .45, bar.y + bar.height / 2);
    await expect.poll(() => shownSeconds(page)).toBe(4);
    await expect.poll(async () => yellow(await canvasRegion(page, { x: .2, y: .6, width: .6, height: .4 }))).toBeGreaterThan(40);
    // It plays on from there.
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    await expect.poll(() => shownSeconds(page)).toBeGreaterThan(4);
    await expect(reader).toHaveAttribute('data-video-mode', 'software');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

if (process.env.SETDOWN_TEST_DISPLAY === 'xwayland') test('draws the paused picture again after Chromium\'s GPU process started anew and gave the canvas back empty', async () => {
  const { root, films, config } = await folder();
  const app = await launchVideo(path.join(films, 'quadrants.mp4'), config);
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    const accelerated = await app.evaluate(({ app }) => (app.getGPUFeatureStatus() as { gpu_compositing?: string }).gpu_compositing === 'enabled');
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);
    const canvas = reader.locator('canvas[data-video-canvas]');
    await canvas.evaluate(node => { node.dataset.restored = '0'; node.addEventListener('contextrestored', () => { node.dataset.restored = String(Number(node.dataset.restored) + 1); }); });
    expect(await app.evaluate(({ app }) => { const gpu = app.getAppMetrics().find(metric => metric.type === 'GPU'); if (!gpu) return false; process.kill(gpu.pid, 'SIGKILL'); return true; })).toBe(true);
    // Chromium starts the process again and hands the canvas back without what was drawn on it. Nothing moves in
    // a paused film, so only the engine's own second drawing can bring the picture back.
    if (accelerated) await expect(canvas).not.toHaveAttribute('data-restored', '0', { timeout: 15_000 });
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    // The engine's pictures still reach the page afterwards, by the way they came before.
    const mode = await reader.getAttribute('data-video-mode');
    await page.keyboard.press('Space');
    const before = await shownSeconds(page);
    await expect.poll(() => shownSeconds(page)).toBeGreaterThan(before);
    await expect.poll(async () => shows(await quadrants(page), [red, green, blue, white])).toBe(true);
    await expect(reader).toHaveAttribute('data-video-mode', mode ?? '');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});
