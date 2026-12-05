import { execFile } from 'node:child_process';
import path from 'node:path';
import { isVideoDocument } from '../../core/document/document-profile';
import { SUBTITLE_EXTENSIONS } from '../../core/video/subtitle/subtitle-files';
import { readVideoMenuContext } from '../../core/video/video-menu';
import type { SidecarSubtitle, VideoOpening, VideoOpenOptions, VideoValue } from '../../protocol/video';
import { pathDialog } from '../dialogs/path-picker';
import { canonicalPath } from '../documents/file-system';
import type { WindowIpc } from '../ipc/window-ipc';
import { showVideoMenu } from '../menu/video-menu';
import type { WindowState } from '../windows/window-state';
import { readVideoPreferences } from '../../core/video/video-preferences';
import { findSubtitles, readPlainSubtitle } from './subtitle-reader';
import type { VideoEngineManager } from './video-engine-manager';

/** The font families fontconfig knows, which are the ones libass can draw subtitles with. Listed once. */
let families: Promise<string[]> | null = null;
const fontFamilies = (): Promise<string[]> => families ??= new Promise(resolve => {
  execFile('fc-list', ['--format', '%{family[0]}\n'], { maxBuffer: 8 * 1024 * 1024, timeout: 5000 }, (error, stdout) => {
    resolve(error ? [] : [...new Set(String(stdout).split('\n').map(line => line.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)));
  });
});

const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'ac3', 'eac3', 'dts', 'flac', 'ogg', 'opus', 'wav', 'wma', 'mka'];
const isValue = (value: unknown): value is VideoValue => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
const number = (value: unknown, least: number, most: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;

function readOptions(value: unknown): VideoOpenOptions {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const start = number(input.start, 0, 1e7, 0);
  return {
    ...(start > 0 ? { start } : {}), paused: input.paused === true,
    volume: number(input.volume, 0, 150, 100), mute: input.mute === true, loop: input.loop === true,
    subtitleScale: number(input.subtitleScale, .1, 10, 1),
    background: typeof input.background === 'string' && /^#[0-9a-f]{6}$/i.test(input.background) ? input.background : '#000000',
    locale: typeof input.locale === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(input.locale) ? input.locale : 'en',
    preferences: readVideoPreferences(input.preferences),
  };
}

/** The player's side of the window: a video this window shows may be played, and nothing else. */
export function installVideoIpc(channels: WindowIpc, engines: VideoEngineManager): void {
  const owned = (state: WindowState, file: unknown): file is string => typeof file === 'string' && path.isAbsolute(file) && isVideoDocument(file)
    && !state.window.isDestroyed() && (state.currentDocument?.path === file || state.rendererTabs.some(tab => !tab.isUntitled && tab.path === file));
  const session = (state: WindowState, id: unknown) => typeof id === 'number' ? engines.session(id, state.window.webContents) : null;

  channels.handle('video:open', (state, tabId: unknown, file: unknown, options: unknown): Promise<VideoOpening> => {
    if (typeof tabId !== 'string' || !owned(state, file)) throw new Error('Video is not open in this window.');
    return engines.open(state.window.webContents, tabId, canonicalPath(file), readOptions(options));
  });
  channels.handle('video:load', (state, id: unknown, file: unknown, start: unknown, paused: unknown) => {
    const target = session(state, id);
    // Previous and Next: the tab's new file may reach this process before the tab list that names it, so another
    // video of the folder the session already plays from is accepted as well (the picture viewer's rule for siblings).
    const sibling = !!target && typeof file === 'string' && path.isAbsolute(file) && isVideoDocument(file) && path.dirname(canonicalPath(file)) === path.dirname(target.path);
    if (!target || !(sibling || owned(state, file))) throw new Error('Video is not open in this window.');
    return engines.load(target.id, canonicalPath(file as string), number(start, 0, 1e7, 0), paused === true);
  });
  channels.on('video:key', (state, id: unknown, phase: unknown, key: unknown) => {
    const target = session(state, id);
    if (target && (phase === 'keypress' || phase === 'keyup') && typeof key === 'string') engines.key(target, phase, key);
  });
  channels.handle('video:command', (state, id: unknown, name: unknown, args: unknown) => {
    const target = session(state, id);
    if (!target || typeof name !== 'string' || !Array.isArray(args) || !Array.from(args).every(isValue)) throw new Error('Not a player command.');
    return engines.command(target, name, args);
  });
  channels.handle('video:set', (state, id: unknown, property: unknown, value: unknown) => {
    const target = session(state, id);
    if (!target || typeof property !== 'string' || !isValue(value)) throw new Error('Not a player property.');
    return engines.set(target, property, value);
  });
  channels.on('video:resize', (state, id: unknown, width: unknown, height: unknown) => {
    const target = session(state, id);
    if (target && typeof width === 'number' && typeof height === 'number') engines.resize(target, width, height);
  });
  channels.on('video:visible', (state, id: unknown, visible: unknown) => { const target = session(state, id); if (target) engines.visible(target, visible === true); });
  channels.on('video:redraw', (state, id: unknown) => { const target = session(state, id); if (target) engines.redraw(target); });
  channels.on('video:prefer', (state, id: unknown, preferences: unknown) => { const target = session(state, id); if (target) engines.prefer(target, readVideoPreferences(preferences)); });
  channels.handle('video:fonts', () => fontFamilies());
  channels.on('video:preview', (state, id: unknown, seconds: unknown, scale: unknown) => {
    const target = session(state, id);
    if (target && typeof seconds === 'number' && Number.isFinite(seconds)) engines.preview(target, seconds, number(scale, 1, 4, 1));
  });
  channels.on('video:steps', (state, id: unknown, previous: unknown, next: unknown) => { const target = session(state, id); if (target) engines.steps(target, previous === true, next === true); });
  channels.on('video:close', (state, id: unknown) => { const target = session(state, id); if (target) engines.close(target.id); });
  channels.on('video:probe', (state, id: unknown, ok: unknown) => { const target = session(state, id); if (target) engines.probed(target, ok === true); });
  channels.on('video:pixels-shown', (state, id: unknown) => { const target = session(state, id); if (target) engines.pixelsShown(target); });
  channels.on('video:keep-awake', (state, tabId: unknown, on: unknown) => {
    if (typeof tabId === 'string') engines.keepAwake(`${state.webContentsId}:${tabId}`, on === true);
  });

  // "Add Subtitle Track" and "Add Audio Track": a dropped file comes with its path, otherwise the person picks one.
  channels.handle('video:add-track', async (state, id: unknown, kind: unknown, file: unknown): Promise<boolean> => {
    const target = session(state, id);
    if (!target || (kind !== 'sub' && kind !== 'audio')) return false;
    let chosen = typeof file === 'string' && path.isAbsolute(file) ? file : null;
    if (!chosen) {
      const result = await pathDialog.showOpenDialog(state.window, {
        title: kind === 'sub' ? 'Add Subtitle Track' : 'Add Audio Track', properties: ['openFile'], defaultPath: path.dirname(target.path),
        filters: [kind === 'sub' ? { name: 'Subtitles', extensions: [...SUBTITLE_EXTENSIONS] } : { name: 'Audio', extensions: AUDIO_EXTENSIONS }],
      });
      chosen = result.canceled ? null : result.filePaths[0] ?? null;
    }
    return chosen ? engines.addTrack(target, kind, canonicalPath(chosen)) : false;
  });
  // The <video> element draws its own subtitles: the files beside the video, parsed here because the page reads no files.
  channels.handle('video:sidecar-subtitles', async (state, file: unknown): Promise<SidecarSubtitle[]> => {
    if (!owned(state, file)) throw new Error('Video is not open in this window.');
    const tracks: SidecarSubtitle[] = [];
    for (const found of await findSubtitles(canonicalPath(file)))
      tracks.push(...await readPlainSubtitle(found.path, found.language).catch(() => []));
    return tracks;
  });
  channels.handle('video:context-menu', (state, input: unknown, file: unknown, at: { x?: unknown; y?: unknown } | null) => {
    const context = readVideoMenuContext(input);
    if (!context || !owned(state, file)) return null;
    // Page pixels to window pixels. Without a point the menu opens at the pointer.
    const zoom = state.window.webContents.getZoomFactor(), x = Number(at?.x), y = Number(at?.y);
    return showVideoMenu(state, context, file, at && Number.isFinite(x) && Number.isFinite(y) ? { x: x * zoom, y: y * zoom } : undefined);
  });
}
