import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { disposeApplication, type TestApplication } from '../../support/electron/electron-app';
import { pngFixture } from '../../support/media/png-fixture';
import { canvasColours, canvasPixel, canvasRegion, control, launchVideo, menuRows, near, player, ready, screenshotFolder, shownSeconds, showControls, videoFixtures, withoutGesture } from '../../support/media/video-player';

/** A folder of films as somebody keeps them: the video, its subtitle file beside it, other videos next to them. */
async function films(names: string[]): Promise<{ root: string; folder: string; config: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-player-')), folder = path.join(root, 'films');
  await mkdir(folder);
  for (const name of names) await copyFile(path.join(videoFixtures, name), path.join(folder, name));
  return { root, folder, config: path.join(root, 'config') };
}
const paused = (page: Page) => player(page).getAttribute('data-video-paused');
const tabTitle = (page: Page) => page.locator('.document-tab[aria-selected="true"]');
const windowFullScreen = (app: TestApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
/** The player's own context menu paints in the themed native overlay. */
async function chooseVideoMenu(app: TestApplication, label: RegExp) {
  await expect.poll(() => app.windows().some(page => page.url().includes('menu-overlay=1'))).toBe(true);
  const overlay = app.windows().find(page => page.url().includes('menu-overlay=1'))!;
  const item = overlay.getByRole('menuitem', { name: label });
  await expect(item).toBeEnabled(); await item.click();
}
const stagePoint = async (page: Page) => { const box = (await player(page).boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 3 }; };

test('plays a film with the keys, the pointer and the controls of the bar', async () => {
  const { root, folder, config } = await films(['film.mkv']);
  const app = await launchVideo(path.join(folder, 'film.mkv'), config);
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    // Opened by the system's request, it plays; the keyboard is the player's at once.
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    await expect(reader.locator('[data-video-duration]')).toHaveText('0:12');
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await expect(await control(page, 'Play')).toBeVisible();

    // Arrow keys move by five seconds, the slider goes where it is pressed, a chapter is a place to go to.
    const start = await shownSeconds(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => shownSeconds(page)).toBe(start + 5);
    await showControls(page);
    const bar = (await reader.getByRole('slider', { name: 'Position', exact: true }).boundingBox())!;
    await page.mouse.click(bar.x + bar.width * .25, bar.y + bar.height / 2);
    await expect.poll(() => shownSeconds(page)).toBe(3);
    // Pressing the slider of a paused film leaves it paused.
    expect(await paused(page)).toBe('true');
    await (await control(page, 'Chapters')).click();
    expect(await menuRows(page)).toEqual(['*Opening 0:00', 'Middle 0:04', 'Ending 0:08']);
    await reader.getByRole('menuitemradio', { name: /^Ending/ }).click();
    await expect.poll(() => shownSeconds(page)).toBe(8);
    await page.keyboard.press('Control+ArrowLeft');
    await expect.poll(() => shownSeconds(page)).toBe(4);

    // The clock shows what is left when it is pressed, and the choice is kept.
    const clock = reader.locator('[data-video-time]');
    await showControls(page);
    await clock.click();
    await expect(clock).toHaveText('-0:08');
    await clock.click();
    await expect(clock).toHaveText('0:04');

    // The sound tracks of the file; choosing one switches to it.
    await (await control(page, 'Audio')).click();
    expect(await menuRows(page)).toEqual(['Add Audio Track', 'None', '*Original ‣ eng', 'Dub ‣ kor']);
    await reader.getByRole('menuitemradio', { name: /^Dub/ }).click();
    await (await control(page, 'Audio')).click();
    await expect.poll(() => menuRows(page)).toEqual(['Add Audio Track', 'None', 'Original ‣ eng', '*Dub ‣ kor']);
    await page.keyboard.press('Escape');
    await expect(reader.locator('.video-popover')).toHaveCount(0);

    // Volume: the wheel over the picture, the slider of the popover, the mute key. It is remembered for the next video.
    const volume = () => page.evaluate(() => JSON.parse(localStorage.getItem('setdown:video-player') ?? '{}') as { volume?: number; mute?: boolean });
    const point = await stagePoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -120);
    await expect.poll(async () => (await volume()).volume).toBe(105);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await volume()).volume).toBe(100);
    await page.keyboard.press('m');
    await expect.poll(async () => (await volume()).mute).toBe(true);
    await (await control(page, 'Volume')).click();
    await expect(reader.getByRole('button', { name: 'Mute/Unmute', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await reader.getByRole('button', { name: 'Mute/Unmute', exact: true }).click();
    await expect.poll(async () => (await volume()).mute).toBe(false);
    await page.keyboard.press('Escape');

    // A click on the picture plays and pauses; a double click is full screen and not two pauses.
    await page.mouse.click(point.x, point.y);
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    await page.mouse.click(point.x, point.y);
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await page.mouse.dblclick(point.x, point.y);
    await expect.poll(() => windowFullScreen(app)).toBe(true);
    await expect(reader).toHaveClass(/\bfullscreen\b/);
    expect(await paused(page)).toBe('true');
    await page.keyboard.press('Escape');
    await expect.poll(() => windowFullScreen(app)).toBe(false);
    await page.keyboard.press('f');
    await expect.poll(() => windowFullScreen(app)).toBe(true);
    await (await control(page, 'Exit Fullscreen')).click();
    await expect.poll(() => windowFullScreen(app)).toBe(false);
    await expect(reader).not.toHaveClass(/\bfullscreen\b/);

    // While it plays and the pointer rests, the controls leave; a move brings them back.
    await page.keyboard.press('Control+ArrowLeft');
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    const away = await stagePoint(page);
    await page.mouse.move(away.x + 11, away.y);
    await expect(reader).not.toHaveClass(/\bchrome\b/, { timeout: 6000 });
    await expect(reader.locator('.video-chrome')).toHaveCSS('opacity', '0');
    await page.mouse.move(away.x - 11, away.y + 5);
    await expect(reader).toHaveClass(/\bchrome\b/);

    // At the end the film stops on its last picture; Play starts it over.
    await page.keyboard.press('Control+ArrowRight'); await page.keyboard.press('Control+ArrowRight');
    await expect(reader).toHaveAttribute('data-video-paused', 'true', { timeout: 12_000 });
    await expect.poll(() => shownSeconds(page)).toBe(12);
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    await expect.poll(() => shownSeconds(page)).toBeLessThan(5);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('shows the Korean SMI file beside a film as one subtitle track for each of its languages', async () => {
  const { root, folder, config } = await films(['film.mkv', 'film.smi', 'quadrants.mp4']);
  // The same subtitle file beside a second film, whose plain picture shows what is drawn over it.
  await copyFile(path.join(videoFixtures, 'film.smi'), path.join(folder, 'quadrants.smi'));
  const app = await launchVideo(path.join(folder, 'film.mkv'), config);
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    const korean = (await page.evaluate(() => navigator.language)).toLowerCase().startsWith('ko');
    // The file's own English track, and the two classes of film.smi: the one in the reader's language is on.
    await (await control(page, 'Subtitles')).click();
    await expect.poll(async () => (await menuRows(page)).length).toBe(5);
    const rows = await menuRows(page);
    expect(rows.slice(0, 2)).toEqual(['Add Subtitle Track', 'None']);
    const tracks = rows.slice(2).map(row => row.replace(/^\*/, ''));
    expect(tracks).toContain('film.smi ‣ ko');
    expect(tracks).toContain('film.smi ‣ en');
    // The film's own track has no title: it is named by its language, in the reader's.
    expect(tracks.filter(row => / ‣ eng$/.test(row))).toHaveLength(1);
    expect(rows.find(row => row.startsWith('*'))).toBe(korean ? '*film.smi ‣ ko' : '*film.smi ‣ en');
    await page.keyboard.press('Escape');

    // The second film: red and green above, blue and white below, and nothing yellow anywhere.
    await (await control(page, 'Next')).click();
    await expect(tabTitle(page)).toContainText('quadrants.mp4');
    await expect(reader.locator('[data-video-duration]')).toHaveText('0:10');
    await expect(reader).not.toHaveAttribute('data-video-subtitle', '');
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await showControls(page);
    const bar = (await reader.getByRole('slider', { name: 'Position', exact: true }).boundingBox())!;
    await page.mouse.click(bar.x + bar.width * .45, bar.y + bar.height / 2);
    await expect.poll(() => shownSeconds(page)).toBe(4);
    const lower = { x: .2, y: .6, width: .6, height: .3 }, upper = { x: .2, y: .15, width: .6, height: .3 };
    const count = (pixels: number[], is: (red: number, green: number, blue: number) => boolean) => { let found = 0; for (let index = 0; index < pixels.length; index += 4) if (is(pixels[index], pixels[index + 1], pixels[index + 2])) found++; return found; };
    const yellow = (pixels: number[]) => count(pixels, (red, green, blue) => red > 200 && green > 200 && blue < 90);
    // Cine's edge is black at seven tenths: over the white quarter it is a dark grey, over the blue one a dark blue.
    const black = (pixels: number[]) => count(pixels, (red, green, blue) => red < 100 && green < 100 && blue < 100);
    // The line shown at four seconds is in two rows with one yellow word, in both languages: mpv draws the text
    // of the CP949 file with the colour the file gives the word, and a dark edge around every letter.
    await expect.poll(async () => yellow(await canvasRegion(page, lower))).toBeGreaterThan(40);
    const shown = await canvasRegion(page, lower);
    expect(black(shown)).toBeGreaterThan(200);
    expect(yellow(await canvasRegion(page, upper))).toBe(0);
    // Hidden with the key, the picture is the film's alone; shown again, the same line is back.
    await page.keyboard.press('c');
    await expect.poll(async () => { const pixels = await canvasRegion(page, lower); return yellow(pixels) + black(pixels); }).toBe(0);
    await page.keyboard.press('c');
    await expect.poll(async () => yellow(await canvasRegion(page, lower))).toBe(yellow(shown));

    // The other language is one choice away: another line, so another picture. None takes them off.
    await (await control(page, 'Subtitles')).click();
    await reader.getByRole('menuitemradio', { name: korean ? 'quadrants.smi ‣ en' : 'quadrants.smi ‣ ko', exact: true }).click();
    await expect.poll(async () => { const pixels = await canvasRegion(page, lower); return yellow(pixels) > 40 && pixels.some((value, index) => Math.abs(value - shown[index]) > 60); }).toBe(true);
    await (await control(page, 'Subtitles')).click();
    await reader.getByRole('menuitemradio', { name: 'None', exact: true }).click();
    await expect(reader).toHaveAttribute('data-video-subtitle', '');
    await expect.poll(async () => yellow(await canvasRegion(page, lower))).toBe(0);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('steps through the videos of a folder and plays formats the page\'s own video element cannot', async () => {
  const { root, folder, config } = await films(['film.mkv', 'film.smi', 'hevc.mkv', 'old.avi', 'quadrants.mp4']);
  await writeFile(path.join(folder, 'notes.txt'), 'not a video');
  const app = await launchVideo(path.join(folder, 'film.mkv'), config);
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    const engine = await app.evaluate(() => process.pid).then(pid => () => execFileSync('pgrep', ['-P', String(pid), '-f', 'setdown-video-host']).toString().trim().split('\n'));
    const first = engine();
    expect(first).toHaveLength(1);
    await expect(await control(page, 'Previous')).toBeDisabled();
    // 10-bit HEVC with AC-3, in the same tab and the same engine.
    await (await control(page, 'Next')).click();
    await expect(tabTitle(page)).toContainText('hevc.mkv');
    await expect(reader.locator('[data-video-duration]')).toHaveText('0:03');
    await expect(reader).toHaveAttribute('data-video-ready', 'true');
    await expect(reader).toHaveAttribute('data-video-subtitle', '');
    // MPEG-4 with MP3 in AVI, by the key.
    await page.keyboard.press('Alt+PageDown');
    await expect(tabTitle(page)).toContainText('old.avi');
    await expect(reader.locator('[data-video-duration]')).toHaveText('0:04');
    await expect(reader).toHaveAttribute('data-video-ready', 'true');
    await expect.poll(() => shownSeconds(page)).toBeGreaterThan(0);
    await (await control(page, 'Next')).click();
    await expect(tabTitle(page)).toContainText('quadrants.mp4');
    await expect(reader.locator('[data-video-duration]')).toHaveText('0:10');
    await expect(await control(page, 'Next')).toBeDisabled();
    expect(engine()).toEqual(first);
    expect(await page.locator('.video-surface').count()).toBe(1);

    // The picture is upright and its colours are the file's: red and green above, blue and white below.
    const quadrants = async () => [await canvasPixel(page, .25, .35), await canvasPixel(page, .75, .35), await canvasPixel(page, .25, .65), await canvasPixel(page, .75, .65)];
    const shows = (pixels: number[][], colours: number[][]) => pixels.every((pixel, index) => near(pixel, colours[index], 60));
    const red = [255, 0, 0], green = [0, 255, 0], blue = [0, 0, 255], white = [255, 255, 255];
    await expect.poll(async () => shows(await quadrants(), [red, green, blue, white])).toBe(true);
    // Options: mirrored and turned, as the picture then shows.
    await (await control(page, 'Options')).click();
    await reader.getByRole('button', { name: 'Flip Horizontally', exact: true }).click();
    await expect.poll(async () => shows(await quadrants(), [green, red, white, blue])).toBe(true);
    await reader.getByRole('button', { name: 'Reset All', exact: true }).click();
    await expect.poll(async () => shows(await quadrants(), [red, green, blue, white])).toBe(true);
    await reader.getByRole('button', { name: 'Rotate Right', exact: true }).click();
    // Turned a quarter, the wide picture stands upright in the middle: blue above red on its left half.
    await expect.poll(async () => near(await canvasPixel(page, .46, .3), blue, 60) && near(await canvasPixel(page, .54, .3), red, 60)
      && near(await canvasPixel(page, .46, .7), white, 60) && near(await canvasPixel(page, .54, .7), green, 60)).toBe(true);
    await reader.getByRole('button', { name: 'Reset All', exact: true }).click();
    await page.keyboard.press('Escape');

    // Back with the key; the folder's other files are not in the way.
    await page.keyboard.press('Alt+PageUp');
    await expect(tabTitle(page)).toContainText('old.avi');
    await expect(reader).toHaveAttribute('data-video-ready', 'true');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('takes screenshots, adds a subtitle file and lists its keys from the picture\'s menu', async () => {
  const { root, folder, config } = await films(['quadrants.mp4']);
  const subtitles = path.join(root, 'elsewhere.smi');
  await copyFile(path.join(videoFixtures, 'film.smi'), subtitles);
  const app = await launchVideo(path.join(folder, 'quadrants.mp4'), config);
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    // A screenshot lands in Pictures under the film's name.
    await page.keyboard.press('s');
    await expect.poll(() => readdir(screenshotFolder(config)).catch(() => [])).toEqual(['quadrants-0001.jpg']);
    // The name is there before the bytes are: the engine writes the picture after it has made the file.
    await expect.poll(async () => { const picture = await readFile(path.join(screenshotFolder(config), 'quadrants-0001.jpg')); return [picture[0], picture[1], picture[2]]; }).toEqual([0xff, 0xd8, 0xff]);
    const point = await stagePoint(page);
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await chooseVideoMenu(app, /^Take Screenshot/);
    await expect.poll(async () => (await readdir(screenshotFolder(config))).sort()).toEqual(['quadrants-0001.jpg', 'quadrants-0002.jpg']);
    // The right click did not play the film.
    expect(await paused(page)).toBe('true');

    // A subtitle file from anywhere, chosen in the dialog: its tracks are added and the first is turned on.
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog; }, subtitles);
    await (await control(page, 'Subtitles')).click();
    expect(await menuRows(page)).toEqual(['Add Subtitle Track', '*None']);
    await reader.getByRole('menuitem', { name: 'Add Subtitle Track', exact: true }).click();
    await expect(reader).not.toHaveAttribute('data-video-subtitle', '');
    await (await control(page, 'Subtitles')).click();
    expect((await menuRows(page)).map(row => row.replace(/^\*/, '')).sort()).toEqual(['Add Subtitle Track', 'None', 'elsewhere.smi ‣ en', 'elsewhere.smi ‣ ko'].sort());
    expect((await menuRows(page)).filter(row => row.startsWith('*'))).toHaveLength(1);
    await page.keyboard.press('Escape');

    // The keys, from the menu; Escape closes the list and the film is where it was.
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await chooseVideoMenu(app, /^Keyboard Shortcuts/);
    const help = reader.getByRole('dialog', { name: 'Keyboard Shortcuts', exact: true });
    await expect(help).toBeVisible();
    await expect(help).toContainText('Forward 5 seconds');
    await expect(help).toContainText('Full screen');
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
    expect(await paused(page)).toBe('true');
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('starts again when its engine dies, and a video nobody asked for waits', async () => {
  const { root, folder, config } = await films(['film.mkv', 'quadrants.mp4']);
  const note = path.join(folder, 'note.md');
  await writeFile(note, '# Films\n');
  const app = await launchVideo(note, config);
  const page = await app.firstWindow();
  try {
    // Opened by the program itself in a window nobody has touched, a video waits at its start.
    await expect.poll(() => withoutGesture<string | undefined>(app, `document.querySelector('.shell')?.dataset.surface`), { timeout: 20_000 }).toBeTruthy();
    expect(await withoutGesture(app, 'navigator.userActivation.hasBeenActive')).toBe(false);
    await withoutGesture(app, `void window.marktex.openLink(${JSON.stringify(`marktex-resource://file${path.join(folder, 'film.mkv')}`)})`);
    await expect.poll(() => withoutGesture(app, `document.querySelector('.video-surface:not(.inactive)')?.dataset.videoReady`), { timeout: 20_000 }).toBe('true');
    const reader = await ready(page);
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    expect(await shownSeconds(page)).toBe(0);
    await (await control(page, 'Play')).click();
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    await expect.poll(() => shownSeconds(page)).toBeGreaterThan(0);

    // The engine is another process: when it dies the application stays, says so, and starts a new one on request.
    const pid = await app.evaluate(() => process.pid);
    const hosts = () => execFileSync('sh', ['-c', `pgrep -P ${pid} -f setdown-video-host || true`]).toString().trim().split('\n').filter(Boolean);
    expect(hosts()).toHaveLength(1);
    process.kill(Number(hosts()[0]), 'SIGKILL');
    await expect(reader.getByRole('alert')).toContainText('The video player stopped unexpectedly');
    await expect(reader).toHaveAttribute('data-video-ready', 'false');
    await reader.getByRole('button', { name: 'Start Again', exact: true }).click();
    await expect(reader).toHaveAttribute('data-video-ready', 'true', { timeout: 20_000 });
    await expect(reader.getByRole('alert')).toHaveCount(0);
    await expect.poll(() => hosts().length).toBe(1);

    // Closing the tab ends its engine.
    await page.locator('.document-tab[aria-selected="true"]').getByTitle('Close tab', { exact: true }).click();
    await expect.poll(() => hosts().length).toBe(0);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('shows a recording stored on its side the way its file says to turn it', async () => {
  const { root, folder, config } = await films(['sideways.mp4']);
  const app = await launchVideo(path.join(folder, 'sideways.mp4'), config);
  const page = await app.firstWindow();
  try {
    await ready(page);
    const red = [255, 0, 0], green = [0, 255, 0], blue = [0, 0, 255], white = [255, 255, 255];
    const quadrants = async () => [await canvasPixel(page, .25, .35), await canvasPixel(page, .75, .35), await canvasPixel(page, .25, .65), await canvasPixel(page, .75, .65)];
    // Unturned it would be a narrow upright picture with green above white on its right half.
    await expect.poll(async () => (await quadrants()).every((pixel, index) => near(pixel, [red, green, blue, white][index], 60))).toBe(true);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('is a media player to the desktop while a video is open: its media controls play, pause, seek and step', async () => {
  const { root, folder, config } = await films(['film.mkv', 'quadrants.mp4']);
  const app = await launchVideo(path.join(folder, 'film.mkv'), config);
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    // What a keyboard's media keys and the desktop's media controls talk to: the player's name on the session bus.
    const name = `org.mpris.MediaPlayer2.setdown.instance${await app.evaluate(() => process.pid)}`;
    const bus = (...args: string[]) => execFileSync('gdbus', ['call', '--session', '--dest', ...args], { encoding: 'utf8' }).trim();
    const names = () => bus('org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.ListNames');
    const get = (property: string) => bus(name, '--object-path', '/org/mpris/MediaPlayer2', '--method', 'org.freedesktop.DBus.Properties.Get', 'org.mpris.MediaPlayer2.Player', property);
    const call = (method: string, ...args: string[]) => bus(name, '--object-path', '/org/mpris/MediaPlayer2', '--method', `org.mpris.MediaPlayer2.Player.${method}`, ...args);
    await expect.poll(names).toContain(`'${name}'`);
    await expect.poll(() => get('PlaybackStatus')).toBe("(<'Playing'>,)");
    await expect.poll(() => get('Metadata')).toMatch(/'mpris:length': <int64 12\d{6}>/);
    expect(get('Metadata')).toContain("'xesam:title': <'film.mkv'>");
    expect(get('Metadata')).toContain(`'xesam:url': <'file://${path.join(folder, 'film.mkv')}'>`);
    // The first of the folder's two videos: there is a next one and none before.
    await expect.poll(() => [get('CanGoPrevious'), get('CanGoNext')]).toEqual(['(<false>,)', '(<true>,)']);
    expect(bus(name, '--object-path', '/org/mpris/MediaPlayer2', '--method', 'org.freedesktop.DBus.Properties.Get', 'org.mpris.MediaPlayer2', 'Identity')).toBe("(<'Setdown'>,)");

    // The Play/Pause key.
    call('PlayPause');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await expect.poll(() => get('PlaybackStatus')).toBe("(<'Paused'>,)");
    call('Play');
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    await expect.poll(() => get('PlaybackStatus')).toBe("(<'Playing'>,)");
    call('Pause');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    // Pause twice stays paused, and so does Play twice stay playing: they are not the toggle.
    call('Pause');
    await expect.poll(() => get('PlaybackStatus')).toBe("(<'Paused'>,)");
    await expect(reader).toHaveAttribute('data-video-paused', 'true');

    // The slider of the desktop's controls, and its jump buttons.
    call('SetPosition', '/org/mpris/MediaPlayer2/Track/0', '8000000');
    await expect.poll(() => shownSeconds(page)).toBe(8);
    await expect.poll(() => get('Position')).toMatch(/^\(<int64 80\d{5}>,\)$/);
    call('Seek', '2000000');
    await expect.poll(() => shownSeconds(page)).toBe(10);
    await expect.poll(() => get('Position')).toMatch(/^\(<int64 100\d{5}>,\)$/);
    // A position for a track that is not the one playing is stale: nothing moves.
    call('SetPosition', '/org/mpris/MediaPlayer2/Track/7', '1000000');
    call('SetPosition', '/org/mpris/MediaPlayer2/Track/0', '99000000');
    await page.waitForTimeout(300);
    expect(await shownSeconds(page)).toBe(10);

    // The volume of the desktop's controls is the player's.
    bus(name, '--object-path', '/org/mpris/MediaPlayer2', '--method', 'org.freedesktop.DBus.Properties.Set', 'org.mpris.MediaPlayer2.Player', 'Volume', '<0.5>');
    await expect.poll(() => get('Volume')).toBe('(<0.5>,)');
    await showControls(page);
    await (await control(page, 'Volume')).click();
    await expect(reader.getByRole('slider', { name: 'Volume', exact: true })).toHaveValue('50');
    await page.keyboard.press('Escape');

    // Next is the folder's next video, in the same tab; then there is one before and none after.
    call('Next');
    await expect(tabTitle(page)).toContainText('quadrants.mp4');
    await expect.poll(() => get('Metadata')).toContain("'xesam:title': <'quadrants.mp4'>");
    await expect.poll(() => [get('CanGoPrevious'), get('CanGoNext')]).toEqual(['(<true>,)', '(<false>,)']);
    call('Next');
    await page.waitForTimeout(300);
    await expect(tabTitle(page)).toContainText('quadrants.mp4');
    call('Previous');
    await expect(tabTitle(page)).toContainText('film.mkv');

    // With the last video closed Setdown is no media player to the desktop.
    await page.locator('.document-tab[aria-selected="true"]').getByTitle('Close tab', { exact: true }).click();
    await expect.poll(names).not.toContain(`'${name}'`);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

/** Cine's Preferences, from the picture's menu: by the pointer, or by the Menu key when the button is set to something else. */
async function openPreferences(app: TestApplication, page: Page, by: 'pointer' | 'key' = 'pointer') {
  if (by === 'key') await page.keyboard.press('ContextMenu');
  else { const point = await stagePoint(page); await page.mouse.click(point.x, point.y, { button: 'right' }); }
  await chooseVideoMenu(app, /^Preferences/);
  const dialog = player(page).getByRole('dialog', { name: 'Preferences', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}
const menuOverlayOpen = (app: TestApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible() && window.webContents.getURL().includes('menu-overlay=1')));

test('keeps the settings of its Preferences: the look of subtitles, what the buttons do, the languages wanted first', async () => {
  const { root, folder, config } = await films(['film.mkv', 'film.smi', 'quadrants.mp4']);
  await copyFile(path.join(videoFixtures, 'film.smi'), path.join(folder, 'quadrants.smi'));
  let app = await launchVideo(path.join(folder, 'quadrants.mp4'), config), page = await app.firstWindow();
  try {
    let reader = await ready(page);
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await showControls(page);
    const bar = (await reader.getByRole('slider', { name: 'Position', exact: true }).boundingBox())!;
    await page.mouse.click(bar.x + bar.width * .45, bar.y + bar.height / 2);
    await expect.poll(() => shownSeconds(page)).toBe(4);
    // The lower half of the picture, where the two rows of the line at four seconds are drawn over blue and white.
    const lower = { x: 0, y: .5, width: 1, height: .5 };
    // Counted in the page: yellow is the word the file colours, magenta the colour chosen below, and a red box at
    // Cine's opacity is pink over the white quarter.
    const look = () => canvasColours(page, lower, { yellow: [201, 255, 201, 255, 0, 89], magenta: [201, 255, 0, 89, 201, 255], pink: [216, 255, 61, 149, 61, 149] });
    await expect.poll(async () => (await look()).yellow).toBeGreaterThan(40);
    const plain = await look();
    expect(plain.magenta).toBe(0);
    expect(plain.pink).toBe(0);

    // Cine's rows and Cine's defaults, but for the two buttons: a click plays, the other button opens the menu.
    let dialog = await openPreferences(app, page);
    await expect(dialog.getByRole('switch', { name: 'Seek Bar Thumbnail', exact: true })).not.toBeChecked();
    await expect(dialog.getByRole('switch', { name: 'Normalize Volume', exact: true })).not.toBeChecked();
    await expect(dialog.getByRole('switch', { name: /^Hardware Acceleration/ })).toBeChecked();
    await expect(dialog.getByLabel('Subtitle Color', { exact: true })).toHaveValue('#ebebeb');
    await expect(dialog.getByRole('switch', { name: 'Subtitle Background', exact: true })).not.toBeChecked();
    await expect(dialog.getByLabel('Subtitle Font', { exact: true })).toHaveValue('');
    await expect(dialog.getByLabel('Subtitle Scale', { exact: true })).toHaveValue('1');
    await expect(dialog.getByLabel('Primary Click', { exact: true })).toHaveValue('play');
    await expect(dialog.getByLabel('Secondary Click', { exact: true })).toHaveValue('menu');
    await expect(dialog.getByLabel('Preferred Subtitle Languages', { exact: true })).toHaveValue('');
    await expect(dialog.getByLabel('Preferred Audio Languages', { exact: true })).toHaveValue('');
    expect(await dialog.getByLabel('Primary Click', { exact: true }).locator('option').allTextContents()).toEqual(['Play/Pause', 'Focus/Play/Pause', 'Bypass']);
    expect(await dialog.getByLabel('Secondary Click', { exact: true }).locator('option').allTextContents()).toEqual(['Play/Pause', 'Context Menu', 'Bypass']);
    // The fonts are the computer's own.
    await expect.poll(() => dialog.getByLabel('Subtitle Font', { exact: true }).locator('option').count()).toBeGreaterThan(1);

    // The colour of the text changes in the picture that is shown, at once; the word the file colours keeps its own.
    await dialog.getByLabel('Subtitle Color', { exact: true }).fill('#ff00ff');
    await expect.poll(async () => (await look()).magenta).toBeGreaterThan(40);
    expect((await look()).yellow).toBeGreaterThan(40);
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect.poll(async () => (await look()).magenta).toBe(0);
    await expect(dialog.getByLabel('Subtitle Color', { exact: true })).toHaveValue('#ebebeb');
    await expect(dialog.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0);
    await dialog.getByLabel('Subtitle Color', { exact: true }).fill('#ff00ff');
    await expect.poll(async () => (await look()).magenta).toBeGreaterThan(40);
    const coloured = (await look()).magenta;

    // Twice the size is about four times the paint.
    await dialog.getByLabel('Subtitle Scale', { exact: true }).fill('2');
    await dialog.getByLabel('Subtitle Scale', { exact: true }).press('Enter');
    await expect.poll(async () => (await look()).magenta).toBeGreaterThan(coloured * 2.5);
    await dialog.getByLabel('Subtitle Scale', { exact: true }).fill('1');
    await dialog.getByLabel('Subtitle Scale', { exact: true }).press('Enter');
    await expect.poll(async () => Math.abs((await look()).magenta - coloured)).toBeLessThan(coloured * .1);

    // A box behind the lines, in the colour chosen for it.
    await expect(dialog.getByLabel('Subtitle Background Color', { exact: true })).toHaveCount(0);
    await dialog.getByRole('switch', { name: 'Subtitle Background', exact: true }).check();
    await dialog.getByLabel('Subtitle Background Color', { exact: true }).fill('#ff0000');
    await expect.poll(async () => (await look()).pink).toBeGreaterThan(300);
    await dialog.getByRole('switch', { name: 'Subtitle Background', exact: true }).uncheck();
    await expect.poll(async () => (await look()).pink).toBe(0);

    // Another font draws other letters.
    const before = await look();
    const families = await dialog.getByLabel('Subtitle Font', { exact: true }).locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
    const other = families.find(family => /mono|serif|courier/i.test(family) && !/sans/i.test(family)) ?? families.at(-1)!;
    await dialog.getByLabel('Subtitle Font', { exact: true }).selectOption(other);
    await expect.poll(async () => (await look()).mark).not.toBe(before.mark);
    expect((await look()).magenta).toBeGreaterThan(40);
    await dialog.getByLabel('Subtitle Font', { exact: true }).selectOption('');

    // The loudness filter is in the engine's chain while its switch is on.
    await expect(reader).toHaveAttribute('data-video-normalized', 'false');
    await dialog.getByRole('switch', { name: 'Normalize Volume', exact: true }).check();
    await expect(reader).toHaveAttribute('data-video-normalized', 'true');
    await dialog.getByRole('switch', { name: 'Normalize Volume', exact: true }).uncheck();
    await expect(reader).toHaveAttribute('data-video-normalized', 'false');
    await dialog.getByRole('switch', { name: 'Normalize Volume', exact: true }).check();
    await expect(reader).toHaveAttribute('data-video-normalized', 'true');
    // Decoding leaves the GPU with its switch.
    await dialog.getByRole('switch', { name: /^Hardware Acceleration/ }).uncheck();
    await expect(reader).toHaveAttribute('data-video-decoder', '');

    // A typed list is kept as its codes; what is no code is dropped.
    const wanted = dialog.getByLabel('Preferred Subtitle Languages', { exact: true });
    await wanted.fill(' EN ; nonsense! ko ');
    await wanted.press('Enter');
    await expect(wanted).toHaveValue('en,ko');

    // The buttons: the first does nothing, the second plays.
    await dialog.getByLabel('Primary Click', { exact: true }).selectOption('none');
    await dialog.getByLabel('Secondary Click', { exact: true }).selectOption('play');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    const point = await stagePoint(page);
    expect(await paused(page)).toBe('true');
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(600);
    expect(await paused(page)).toBe('true');
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    expect(await menuOverlayOpen(app)).toBe(false);
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    // Two presses of the first button are still full screen and back.
    await page.mouse.dblclick(point.x, point.y);
    await expect.poll(() => windowFullScreen(app)).toBe(true);
    await page.mouse.dblclick(point.x, point.y);
    await expect.poll(() => windowFullScreen(app)).toBe(false);
    expect(await paused(page)).toBe('true');

    // The Menu key opens the menu whatever the buttons do. "Focus/Play/Pause": the click that brings the keyboard
    // back to the player is not also a command to it; the next one is.
    dialog = await openPreferences(app, page, 'key');
    await dialog.getByLabel('Primary Click', { exact: true }).selectOption('focus-play');
    await dialog.getByLabel('Secondary Click', { exact: true }).selectOption('none');
    await page.keyboard.press('Escape');
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await page.waitForTimeout(400);
    expect(await paused(page)).toBe('true');
    expect(await menuOverlayOpen(app)).toBe(false);
    await page.mouse.click(point.x, point.y);
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    await page.locator('.document-tab[aria-selected="true"]').click();
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(600);
    expect(await paused(page)).toBe('false');
    await page.mouse.click(point.x, point.y);
    await expect(reader).toHaveAttribute('data-video-paused', 'true');

    // The next film starts with the language typed first, whatever the reader's own is; and with the other when that is first.
    await (await control(page, 'Previous')).click();
    await expect(tabTitle(page)).toContainText('film.mkv');
    await expect(reader).toHaveAttribute('data-video-ready', 'true', { timeout: 20_000 });
    await (await control(page, 'Subtitles')).click();
    await expect.poll(async () => (await menuRows(page)).find(row => row.startsWith('*'))).toBe('*film.smi ‣ en');
    await page.keyboard.press('Escape');
    dialog = await openPreferences(app, page, 'key');
    await dialog.getByLabel('Preferred Subtitle Languages', { exact: true }).fill('ko');
    await dialog.getByLabel('Preferred Subtitle Languages', { exact: true }).press('Enter');
    await dialog.getByLabel('Primary Click', { exact: true }).selectOption('play');
    await dialog.getByLabel('Secondary Click', { exact: true }).selectOption('menu');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await (await control(page, 'Next')).click();
    await expect(tabTitle(page)).toContainText('quadrants.mp4');
    await expect(reader).toHaveAttribute('data-video-ready', 'true', { timeout: 20_000 });
    await (await control(page, 'Subtitles')).click();
    await expect.poll(async () => (await menuRows(page)).find(row => row.startsWith('*'))).toBe('*quadrants.smi ‣ ko');
    await page.keyboard.press('Escape');

    // Started again, the application has kept all of it: the dialog says so and the picture shows it.
    await app.close();
    app = await launchVideo(path.join(folder, 'quadrants.mp4'), config); page = await app.firstWindow();
    reader = await ready(page);
    await expect(reader).toHaveAttribute('data-video-normalized', 'true');
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await showControls(page);
    await page.mouse.click(bar.x + bar.width * .45, bar.y + bar.height / 2);
    await expect.poll(() => shownSeconds(page)).toBe(4);
    await expect.poll(async () => (await look()).magenta).toBeGreaterThan(40);
    dialog = await openPreferences(app, page);
    await expect(dialog.getByRole('switch', { name: 'Normalize Volume', exact: true })).toBeChecked();
    await expect(dialog.getByRole('switch', { name: /^Hardware Acceleration/ })).not.toBeChecked();
    await expect(dialog.getByLabel('Subtitle Color', { exact: true })).toHaveValue('#ff00ff');
    await expect(dialog.getByLabel('Preferred Subtitle Languages', { exact: true })).toHaveValue('ko');
    await expect(dialog.getByLabel('Primary Click', { exact: true })).toHaveValue('play');
    await expect(dialog.getByLabel('Secondary Click', { exact: true })).toHaveValue('menu');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('shows the picture under the pointer over the seek bar when thumbnails are switched on', async () => {
  const { root, folder, config } = await films(['film.mkv', 'sideways.mp4']);
  const app = await launchVideo(path.join(folder, 'film.mkv'), config);
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    const pid = await app.evaluate(() => process.pid);
    const hosts = () => execFileSync('sh', ['-c', `pgrep -P ${pid} -f setdown-video-host || true`]).toString().trim().split('\n').filter(Boolean);
    const thumbnail = reader.locator('canvas[data-video-thumbnail]');
    const tip = reader.locator('.time-tooltip');
    const slider = reader.getByRole('slider', { name: 'Position', exact: true });
    const over = async (share: number) => { await showControls(page); const bar = (await slider.boundingBox())!; await page.mouse.move(bar.x + bar.width * share, bar.y + bar.height / 2); };
    const pixels = () => thumbnail.evaluate((canvas: HTMLCanvasElement) => [...canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data]);
    const at = (x: number, y: number) => thumbnail.evaluate((canvas: HTMLCanvasElement, place) => [...canvas.getContext('2d')!.getImageData(Math.round(canvas.width * place.x), Math.round(canvas.height * place.y), 1, 1).data].slice(0, 3), { x, y });

    // Off, as in Cine: the tip is the time alone and one engine runs.
    await over(.3);
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('0:03');
    await expect(thumbnail).toHaveCount(0);
    expect(hosts()).toHaveLength(1);

    const dialog = await openPreferences(app, page);
    await dialog.getByRole('switch', { name: 'Seek Bar Thumbnail', exact: true }).check();
    await page.keyboard.press('Escape');
    // Nothing more runs until the pointer is over the bar.
    expect(hosts()).toHaveLength(1);

    // The film is 320 by 180: Cine's thumbnail of it is 200 wide. It is a picture of the film, not a black one.
    await over(.3);
    await expect(thumbnail).toBeVisible();
    await expect.poll(hosts).toHaveLength(2);
    const scale = await page.evaluate(() => devicePixelRatio);
    expect(await thumbnail.evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height, Math.round(canvas.getBoundingClientRect().width), Math.round(canvas.getBoundingClientRect().height)]))
      .toEqual([Math.round(200 * scale), Math.round(112 * scale), 200, 112]);
    await expect(tip).toContainText('0:03');
    const early = await pixels();
    const colours = new Set<string>();
    for (let index = 0; index < early.length; index += 4) colours.add(`${early[index] >> 6}${early[index + 1] >> 6}${early[index + 2] >> 6}`);
    expect(colours.size).toBeGreaterThan(6);
    // The tip stays inside the bar, and the film itself has not moved.
    const inside = async () => { const [box, bar] = [(await tip.boundingBox())!, (await slider.boundingBox())!]; return box.x >= bar.x - 1 && box.x + box.width <= bar.x + bar.width + 1; };
    expect(await inside()).toBe(true);
    expect(await shownSeconds(page)).toBe(0);

    // Another place is another picture: the film counts its seconds in the middle of the frame, a few dozen pixels of the thumbnail.
    const drawn = Number(await thumbnail.getAttribute('data-video-thumbnail'));
    await over(.8);
    await expect(tip).toContainText('0:09');
    await expect.poll(async () => Number(await thumbnail.getAttribute('data-video-thumbnail'))).toBeGreaterThan(drawn);
    await expect.poll(async () => { const late = await pixels(); let changed = 0; for (let index = 0; index < late.length; index += 4) if (Math.abs(late[index] - early[index]) + Math.abs(late[index + 1] - early[index + 1]) + Math.abs(late[index + 2] - early[index + 2]) > 120) changed++; return changed; }).toBeGreaterThan(20);
    // The very end and the very start of the bar: the tip stays inside, and pictures keep coming afterwards.
    await over(.999);
    expect(await inside()).toBe(true);
    await expect(tip).toContainText('0:12');
    const atEnd = Number(await thumbnail.getAttribute('data-video-thumbnail'));
    await over(.001);
    expect(await inside()).toBe(true);
    await expect(tip).toContainText('0:00');
    await expect.poll(async () => Number(await thumbnail.getAttribute('data-video-thumbnail'))).toBeGreaterThan(atEnd);
    const atStart = Number(await thumbnail.getAttribute('data-video-thumbnail'));
    await over(.3);
    await expect(tip).toContainText('0:03');
    await expect.poll(async () => Number(await thumbnail.getAttribute('data-video-thumbnail'))).toBeGreaterThan(atStart);
    // Back where it first was, the picture is the first one again.
    await expect.poll(async () => { const again = await pixels(); let changed = 0; for (let index = 0; index < again.length; index += 4) if (Math.abs(again[index] - early[index]) + Math.abs(again[index + 1] - early[index + 1]) + Math.abs(again[index + 2] - early[index + 2]) > 120) changed++; return changed; }).toBe(0);
    expect(await shownSeconds(page)).toBe(0);
    expect(await paused(page)).toBe('true');

    // A recording stored on its side: the thumbnail is turned as the picture is, and is the new film's.
    await (await control(page, 'Next')).click();
    await expect(tabTitle(page)).toContainText('sideways.mp4');
    await expect(reader).toHaveAttribute('data-video-ready', 'true', { timeout: 20_000 });
    await over(.5);
    await expect(thumbnail).toBeVisible();
    const red = [255, 0, 0], green = [0, 255, 0], blue = [0, 0, 255], white = [255, 255, 255];
    await expect.poll(async () => [await at(.25, .3), await at(.75, .3), await at(.25, .7), await at(.75, .7)].every((pixel, index) => near(pixel, [red, green, blue, white][index], 60))).toBe(true);
    expect(await thumbnail.evaluate((canvas: HTMLCanvasElement) => [Math.round(canvas.getBoundingClientRect().width), Math.round(canvas.getBoundingClientRect().height)])).toEqual([200, 112]);

    // Switched off, its engine ends; and so do both with the tab.
    const again = await openPreferences(app, page);
    await again.getByRole('switch', { name: 'Seek Bar Thumbnail', exact: true }).uncheck();
    await page.keyboard.press('Escape');
    await expect.poll(hosts).toHaveLength(1);
    await over(.5);
    await expect(thumbnail).toHaveCount(0);
    await expect(tip).toBeVisible();
    const last = await openPreferences(app, page);
    await last.getByRole('switch', { name: 'Seek Bar Thumbnail', exact: true }).check();
    await page.keyboard.press('Escape');
    await over(.4);
    await expect(thumbnail).toBeVisible();
    await expect.poll(hosts).toHaveLength(2);
    await page.locator('.document-tab[aria-selected="true"]').getByTitle('Close tab', { exact: true }).click();
    await expect.poll(hosts).toHaveLength(0);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('steps from a picture to the video after it and on to the next picture, in one tab and without leaving full screen', async () => {
  const { root, folder, config } = await films(['quadrants.mp4']);
  // By name: a picture, the video, a picture.
  await writeFile(path.join(folder, 'a-first.png'), pngFixture(320, 200, [200, 40, 40]));
  await writeFile(path.join(folder, 'z-last.png'), pngFixture(320, 200, [40, 40, 200]));
  await writeFile(path.join(folder, 'notes.md'), '# Not a picture\n');
  const app = await launchVideo(path.join(folder, 'a-first.png'), config);
  const page = await app.firstWindow();
  try {
    const pictures = page.getByRole('region', { name: 'Image reader', exact: true });
    const picture = (name: string, position: string) => Promise.all([expect(pictures.getByRole('img')).toHaveAttribute('alt', name), expect(pictures.locator('.image-position')).toHaveText(position)]);
    const pid = await app.evaluate(() => process.pid);
    const hosts = () => execFileSync('sh', ['-c', `pgrep -P ${pid} -f setdown-video-host || true`]).toString().trim().split('\n').filter(Boolean);
    // The video counts among the files the picture viewer steps through, as in gThumb.
    await picture('a-first.png', '1 / 3');

    // Next from the picture is the video: the same tab, the player, playing because somebody asked for it.
    await pictures.getByRole('button', { name: 'Next picture', exact: true }).click();
    const reader = await ready(page);
    await expect(page.locator('.document-tab')).toHaveCount(1);
    await expect(tabTitle(page)).toContainText('quadrants.mp4');
    await expect(reader).toHaveAttribute('data-video-paused', 'false');
    await expect(pictures).toHaveCount(0);
    // The player's own Previous and Next lead to the pictures on either side, and its engine ends with it.
    await expect(await control(page, 'Previous')).toBeEnabled();
    await (await control(page, 'Next')).click();
    await picture('z-last.png', '3 / 3');
    await expect(page.locator('.document-tab')).toHaveCount(1);
    await expect(page.locator('.video-surface')).toHaveCount(0);
    await expect.poll(hosts).toHaveLength(0);
    await page.keyboard.press('ArrowLeft');
    await ready(page);
    await expect(tabTitle(page)).toContainText('quadrants.mp4');

    // Full screen goes along both ways: the window never leaves it between the two.
    await app.evaluate(({ BrowserWindow }) => {
      const state = globalThis as unknown as { leftFullScreen: number };
      state.leftFullScreen = 0;
      BrowserWindow.getAllWindows()[0].on('leave-full-screen', () => { state.leftFullScreen += 1; });
    });
    const left = () => app.evaluate(() => (globalThis as unknown as { leftFullScreen: number }).leftFullScreen);
    await page.keyboard.press('f');
    await expect.poll(() => windowFullScreen(app)).toBe(true);
    await expect(player(page)).toHaveClass(/\bfullscreen\b/);
    await (await control(page, 'Previous')).click();
    await picture('a-first.png', '1 / 3');
    expect(await windowFullScreen(app)).toBe(true);
    await page.keyboard.press('ArrowRight');
    await ready(page);
    await expect(player(page)).toHaveClass(/\bfullscreen\b/);
    expect(await windowFullScreen(app)).toBe(true);
    await (await control(page, 'Next')).click();
    await picture('z-last.png', '3 / 3');
    expect(await windowFullScreen(app)).toBe(true);
    expect(await left()).toBe(0);
    // It is the picture viewer's to leave now, with its own key.
    await page.keyboard.press('Escape');
    await expect.poll(() => windowFullScreen(app)).toBe(false);
    expect(await left()).toBe(1);

    // A slideshow is of pictures: from the last one it comes round to the first and passes the video on its way back.
    await page.keyboard.press('ArrowLeft');
    await ready(page);
    await (await control(page, 'Previous')).click();
    await picture('a-first.png', '1 / 3');
    await page.keyboard.press('F5');
    await expect.poll(() => windowFullScreen(app)).toBe(true);
    await expect(pictures.getByRole('img')).toHaveAttribute('alt', 'z-last.png', { timeout: 15_000 });
    await expect(page.locator('.video-surface')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect.poll(() => windowFullScreen(app)).toBe(false);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('gives the page\'s own video element the rows of the Preferences it can honour: the look of its subtitle layer', async () => {
  const { root, folder, config } = await films(['quadrants.mp4']);
  await copyFile(path.join(videoFixtures, 'film.smi'), path.join(folder, 'quadrants.smi'));
  const app = await launchVideo(path.join(folder, 'quadrants.mp4'), config, { SETDOWN_VIDEO_ENGINE: 'element' });
  const page = await app.firstWindow();
  try {
    const reader = await ready(page);
    await expect(reader).toHaveAttribute('data-video-engine', 'element');
    await page.keyboard.press('Space');
    await expect(reader).toHaveAttribute('data-video-paused', 'true');
    await showControls(page);
    const bar = (await reader.getByRole('slider', { name: 'Position', exact: true }).boundingBox())!;
    await page.mouse.click(bar.x + bar.width * .45, bar.y + bar.height / 2);
    await expect.poll(() => shownSeconds(page)).toBe(4);
    // The line of the CP949 file at four seconds, drawn by the page over its video.
    const lines = reader.locator('.subtitles');
    await expect(lines).toContainText(/yellow|노란색/);
    const look = () => lines.evaluate(node => {
      const style = getComputedStyle(node), word = getComputedStyle(node.querySelector('span')!);
      return { colour: style.color, size: Number.parseFloat(style.fontSize), family: style.fontFamily, boxed: node.classList.contains('boxed'), behind: word.backgroundColor };
    });
    const plain = await look();
    expect(plain).toMatchObject({ colour: 'rgb(235, 235, 235)', boxed: false, behind: 'rgba(0, 0, 0, 0)' });

    // What Chromium decides is not offered: where pictures are decoded, loudness, a second engine for thumbnails, the audio language.
    const dialog = await openPreferences(app, page);
    for (const name of ['Seek Bar Thumbnail', 'Normalize Volume']) await expect(dialog.getByRole('switch', { name, exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('switch', { name: /^Hardware Acceleration/ })).toHaveCount(0);
    await expect(dialog.getByLabel('Preferred Audio Languages', { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel('Preferred Subtitle Languages', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel('Primary Click', { exact: true })).toHaveValue('play');

    await dialog.getByLabel('Subtitle Color', { exact: true }).fill('#ff00ff');
    await expect.poll(async () => (await look()).colour).toBe('rgb(255, 0, 255)');
    await dialog.getByLabel('Subtitle Scale', { exact: true }).fill('2');
    await dialog.getByLabel('Subtitle Scale', { exact: true }).press('Enter');
    await expect.poll(async () => Math.round((await look()).size / plain.size * 10) / 10).toBe(2);
    await dialog.getByRole('switch', { name: 'Subtitle Background', exact: true }).check();
    await dialog.getByLabel('Subtitle Background Color', { exact: true }).fill('#ff0000');
    // Cine's opacity for the box: 0x97 of 0xff.
    await expect.poll(look).toMatchObject({ boxed: true, behind: 'rgba(255, 0, 0, 0.592)' });
    const families = await dialog.getByLabel('Subtitle Font', { exact: true }).locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
    await dialog.getByLabel('Subtitle Font', { exact: true }).selectOption(families[0]);
    await expect.poll(async () => (await look()).family).toContain(families[0]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // The line is still the one of four seconds, in its new look.
    await expect(lines).toContainText(/yellow|노란색/);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});
