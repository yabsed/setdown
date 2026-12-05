import { pinch } from '../../support/electron/pinch';
import { expect, test } from '@playwright/test';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { disposeApplication, focusApplication } from '../../support/electron/electron-app';
import { dragTerminal } from '../../support/terminal/terminal-drag';
import { previews } from '../../support/preview/preview-view';
import { canvasPixel, launchVideo, near, player, ready, shownSeconds, videoFixtures } from '../../support/media/video-player';

const zoomLabel = (page: import('@playwright/test').Page) => page.getByRole('button', { name: 'Reset video zoom', exact: true });
/** The theme's canvas colour, which the player paints around the picture. */
const surround = (page: import('@playwright/test').Page) => player(page).evaluate(node => {
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.fillStyle = getComputedStyle(node).getPropertyValue('--app-canvas').trim();
  probe.fillRect(0, 0, 1, 1);
  return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3);
});

test('opens video files in the player, keeps the tab zoom and layout, and prevents text saves', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-videos-'));
  const mp4 = path.join(root, 'clip.mp4'), webm = path.join(root, 'clip.webm');
  await copyFile(path.join(videoFixtures, 'clip.mp4'), mp4);
  await copyFile(path.join(videoFixtures, 'clip.webm'), webm);
  const app = await launchVideo(mp4, path.join(root, 'config'));
  const page = await app.firstWindow();
  try {
    const reader = page.getByRole('region', { name: 'Video reader', exact: true });
    await ready(page);
    // The engine is mpv in its own process; the page shows its pictures on a canvas.
    await expect(reader).toHaveAttribute('data-video-engine', 'mpv');
    const canvas = reader.locator('canvas[data-video-canvas]');
    await expect(canvas).toBeVisible();
    await expect(reader.locator('[data-video-duration]')).toHaveText('0:02');
    expect(await previews(app).count()).toBe(0);

    // The surface fills its group-content cell and the picture sits in the middle of it: a surface that
    // shrink-wrapped into an implicit grid row would be as small as the picture.
    const ground = await surround(page);
    const filled = await reader.evaluate(surface => {
      const cell = surface.getBoundingClientRect(), stage = surface.querySelector('.video-stage')!.getBoundingClientRect(), picture = surface.querySelector('canvas')!.getBoundingClientRect();
      const same = (a: DOMRect, b: DOMRect) => Math.abs(a.left - b.left) <= 1 && Math.abs(a.top - b.top) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
      return { stage: same(cell, stage), picture: same(stage, picture), wide: cell.width > 600, tall: cell.height > 400 };
    });
    expect(filled).toEqual({ stage: true, picture: true, wide: true, tall: true });
    // A 4:3 clip in a wider cell: the theme's colour on both sides, the picture between them.
    await expect.poll(async () => near(await canvasPixel(page, .5, .4), ground, 30)).toBe(false);
    expect(near(await canvasPixel(page, .005, .5), ground, 6) && near(await canvasPixel(page, .995, .5), ground, 6)).toBe(true);

    // The tab's zoom is the video's: a pinch on the picture, the toolbar, and the picture grows inside its frame.
    await expect(zoomLabel(page)).toHaveText('100%');
    await pinch(app, 1.3, canvas);
    await expect(zoomLabel(page)).not.toHaveText('100%');
    await zoomLabel(page).click();
    await page.getByRole('button', { name: 'Zoom video in', exact: true }).click();
    await expect(zoomLabel(page)).toHaveText('110%');
    await expect.poll(async () => near(await canvasPixel(page, .005, .5), ground, 6)).toBe(false);
    await zoomLabel(page).click();
    await expect(zoomLabel(page)).toHaveText('100%');
    await expect.poll(async () => near(await canvasPixel(page, .005, .5), ground, 6)).toBe(true);

    // A terminal below takes room from the player, which stays clear of it; another tab keeps its own zoom.
    const initialHeight = (await canvas.boundingBox())!.height;
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 520));
    await page.getByRole('button', { name: 'Toggle Folder Tools' }).click();
    await page.locator('.new-terminal-tab-button').click();
    const terminal = page.getByRole('region', { name: 'Terminal', exact: true });
    await expect(terminal).toBeVisible();
    await dragTerminal(page, page.locator('.document-tab[aria-selected="true"]'), page.locator('.group-body'), 'down');
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await pinch(app, 1.3, canvas);
    await expect(zoomLabel(page)).not.toHaveText('100%');
    await expect(page.getByRole('button', { name: 'Reset terminal zoom', exact: true })).toHaveText('100%');
    await zoomLabel(page).click();
    const resize = page.getByRole('button', { name: 'Resize editor groups' });
    await resize.focus();
    for (let index = 0; index < 3; index += 1) await page.keyboard.press('ArrowUp');
    await expect.poll(async () => canvas.evaluate(node => {
      const bounds = node.getBoundingClientRect(), below = document.querySelector('[aria-label="Terminal"]')!.getBoundingClientRect();
      return { clear: bounds.bottom <= below.top + 1, drawn: (node as HTMLCanvasElement).height > 0 && Math.abs((node as HTMLCanvasElement).height - Math.round(bounds.height * devicePixelRatio)) <= 1 };
    })).toEqual({ clear: true, drawn: true });
    expect((await canvas.boundingBox())!.height).toBeLessThan(initialHeight);
    await page.locator('.editor-group[data-tab-kind="terminal"]').getByTitle('Close tab', { exact: true }).click();

    // A video has no text: saving writes nothing.
    const before = await readFile(mp4);
    await page.keyboard.press('Control+s');
    expect(await readFile(mp4)).toEqual(before);

    // A second video opens in its own tab with its own engine; a file that is no video says so.
    await page.evaluate((file) => window.marktex.openLink(`marktex-resource://file${file}`), webm);
    await ready(page);
    await expect(page.locator('.document-tab[aria-selected="true"]')).toContainText('clip.webm');
    expect(await page.locator('.video-surface').count()).toBe(2);
    const invalid = path.join(root, 'invalid.mp4'); await writeFile(invalid, 'not a video');
    await page.evaluate((file) => window.marktex.openLink(`marktex-resource://file${file}`), invalid);
    await expect(player(page).getByRole('alert')).toContainText('Could not play this video');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('restores the playback position after restart', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-video-history-'));
  const file = path.join(root, 'film.mkv'), config = path.join(root, 'config');
  await copyFile(path.join(videoFixtures, 'film.mkv'), file);
  let app = await launchVideo(file, config), page = await app.firstWindow();
  try {
    await ready(page);
    await focusApplication(app);
    // The third chapter starts at eight seconds.
    await page.keyboard.press('Space');
    await expect(player(page)).toHaveAttribute('data-video-paused', 'true');
    await page.keyboard.press('Control+ArrowRight'); await page.keyboard.press('Control+ArrowRight');
    await expect.poll(() => shownSeconds(page)).toBe(8);
    await expect.poll(() => page.evaluate(async () => (await window.marktex.reloadDocument())?.readingPosition))
      .toMatchObject({ kind: 'video', time: 8 });
    await app.close();
    app = await launchVideo(file, config); page = await app.firstWindow();
    await ready(page);
    // Opened again by the system's request it goes on from where it was left.
    await expect.poll(() => shownSeconds(page)).toBeGreaterThanOrEqual(8);
    expect(await shownSeconds(page)).toBeLessThan(12);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('plays with the page\'s own video element when the engine is left out, streaming by range requests', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-video-element-'));
  const mp4 = path.join(root, 'clip.mp4');
  await copyFile(path.join(videoFixtures, 'clip.mp4'), mp4);
  const app = await launchVideo(mp4, path.join(root, 'config'), { SETDOWN_VIDEO_ENGINE: 'element' });
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    await expect(reader).toHaveAttribute('data-video-engine', 'element');
    const video = reader.locator('video');
    await expect(video).toBeVisible();
    const src = await video.getAttribute('src');
    expect(src).toMatch(/^marktex-resource:\/\/file\/.*clip\.mp4$/);
    expect(await video.evaluate((node: HTMLVideoElement) => [node.readyState, node.duration])).toEqual([4, 2]);
    // Seeking is answered by explicit partial responses, not a buffered file.
    const range = await page.evaluate(async (url) => {
      const response = await fetch(url!, { headers: { Range: 'bytes=0-99' } });
      return { status: response.status, size: (await response.arrayBuffer()).byteLength, contentRange: response.headers.get('content-range') };
    }, src);
    expect(range.status).toBe(206);
    expect(range.size).toBe(100);
    expect(range.contentRange).toMatch(/^bytes 0-99\/\d+$/);
    // The same controls drive it.
    await page.keyboard.press('Space');
    await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true);
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    const invalid = path.join(root, 'invalid.mp4'); await writeFile(invalid, 'not a video');
    await page.evaluate((file) => window.marktex.openLink(`marktex-resource://file${file}`), invalid);
    await expect(player(page).getByRole('alert')).toContainText('Could not play this video');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});
