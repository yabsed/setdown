import { expect, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { electron, focusApplication, type TestApplication } from '../electron/electron-app';

export const videoFixtures = path.join(import.meta.dirname, '../../fixtures/media');

/**
 * Starts the application with a video. The profile is `config`; the screenshots a test takes go to `Pictures`
 * inside it (never to the Pictures folder of whoever runs the tests), and no sound device is opened.
 */
export async function launchVideo(file: string | null, config: string, environment: Record<string, string> = {}): Promise<TestApplication> {
  await mkdir(path.join(config, 'Pictures'), { recursive: true });
  await writeFile(path.join(config, 'user-dirs.dirs'), `XDG_PICTURES_DIR="${path.join(config, 'Pictures')}"\n`);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  // Headless Mutter's XWayland: the application would otherwise start itself again with this switch and leave the test's process.
  const display = process.env.SETDOWN_TEST_DISPLAY === 'xwayland' ? ['--ozone-platform=x11'] : [];
  const app = await electron.launch({ args: [...display, '.', ...(file ? [file] : [])], env: { ...env, XDG_CONFIG_HOME: config, SETDOWN_VIDEO_AUDIO_OUTPUT: 'null', ...environment } as Record<string, string> });
  await focusApplication(app);
  return app;
}
export const screenshotFolder = (config: string) => path.join(config, 'Pictures', 'Setdown Screenshots');

/** The player of the tab that is shown. */
export const player = (page: Page): Locator => page.locator('.video-surface:not(.inactive)');
export async function ready(page: Page): Promise<Locator> {
  await expect(page.locator('.shell')).toHaveAttribute('data-surface', 'video');
  await expect(player(page)).toHaveAttribute('data-video-ready', 'true', { timeout: 20_000 });
  return player(page);
}
/** Moves the pointer over the picture's lower edge: the controls come up, as they do for a person. */
export async function showControls(page: Page): Promise<void> {
  const box = (await player(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2 + 7, box.y + box.height - 70);
  await expect(player(page)).toHaveClass(/\bchrome\b/);
}
export async function control(page: Page, name: string): Promise<Locator> {
  await showControls(page);
  return player(page).getByRole('button', { name, exact: true });
}
/** The rows of the open menu; the chosen one starts with `*`. */
export const menuRows = (page: Page): Promise<string[]> => player(page).locator('.video-popover').first()
  .evaluate(node => [...node.querySelectorAll('button')].map(row => `${row.getAttribute('aria-checked') === 'true' ? '*' : ''}${[...row.childNodes].map(part => part.textContent!.trim()).filter(Boolean).join(' ')}`));

/** What the engine's canvas shows at a point given as fractions of its size: red, green, blue. */
export const canvasPixel = (page: Page, x: number, y: number): Promise<[number, number, number]> => player(page).locator('canvas[data-video-canvas]')
  .evaluate((canvas: HTMLCanvasElement, at) => {
    const data = canvas.getContext('2d')!.getImageData(Math.min(canvas.width - 1, Math.round(canvas.width * at.x)), Math.min(canvas.height - 1, Math.round(canvas.height * at.y)), 1, 1).data;
    return [data[0], data[1], data[2]] as [number, number, number];
  }, { x, y });
/** The pixels of a part of the canvas, to tell whether something was drawn there. */
export const canvasRegion = (page: Page, region: { x: number; y: number; width: number; height: number }): Promise<number[]> => player(page).locator('canvas[data-video-canvas]')
  .evaluate((canvas: HTMLCanvasElement, part) => [...canvas.getContext('2d')!.getImageData(Math.round(canvas.width * part.x), Math.round(canvas.height * part.y),
    Math.max(1, Math.round(canvas.width * part.width)), Math.max(1, Math.round(canvas.height * part.height))).data], region);
/**
 * How many pixels of a part of the canvas lie in each named range of colour (red from and to, green, blue), and a
 * mark that changes when the picture of that part does. Counted in the page: a large part is too much to carry
 * out of it at every look, and a page busy sending it draws no new picture meanwhile.
 */
export const canvasColours = <Name extends string>(page: Page, region: { x: number; y: number; width: number; height: number }, ranges: Record<Name, readonly number[]>): Promise<Record<Name, number> & { mark: number }> =>
  player(page).locator('canvas[data-video-canvas]').evaluate((canvas: HTMLCanvasElement, { part, wanted }) => {
    const data = canvas.getContext('2d')!.getImageData(Math.round(canvas.width * part.x), Math.round(canvas.height * part.y),
      Math.max(1, Math.round(canvas.width * part.width)), Math.max(1, Math.round(canvas.height * part.height))).data;
    const names = Object.keys(wanted), counts: Record<string, number> = Object.fromEntries(names.map(name => [name, 0]));
    let mark = 2166136261;
    for (let index = 0; index < data.length; index += 4) {
      const red = data[index], green = data[index + 1], blue = data[index + 2];
      for (const name of names) { const range = wanted[name]; if (red >= range[0] && red <= range[1] && green >= range[2] && green <= range[3] && blue >= range[4] && blue <= range[5]) counts[name] += 1; }
      mark = Math.imul(mark ^ ((red >> 5) << 6 | (green >> 5) << 3 | (blue >> 5)), 16777619);
    }
    return { ...counts, mark: mark >>> 0 };
  }, { part: region, wanted: ranges as Record<string, readonly number[]> }) as Promise<Record<Name, number> & { mark: number }>;
export const near = (pixel: readonly number[], colour: readonly number[], tolerance = 40): boolean => colour.every((value, index) => Math.abs(pixel[index] - value) <= tolerance);

/** The seconds the player's clock shows ("1:05" is 65). */
export async function shownSeconds(page: Page): Promise<number> {
  const text = (await player(page).locator('[data-video-time]').textContent())!.trim().replace(/^[-−]/, '');
  return text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * Runs code in the window's page as the program itself would, without the mark of a person's action that
 * Playwright's own `evaluate` leaves on a page. A video opened this way is one nobody asked for.
 */
export const withoutGesture = <T>(app: TestApplication, code: string): Promise<T> =>
  app.evaluate(({ BrowserWindow }, source) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(source, false), code) as Promise<T>;
