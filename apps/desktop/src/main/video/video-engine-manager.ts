import { app, BrowserWindow, powerSaveBlocker, sharedTexture, type WebContents } from 'electron';
import { close, mkdtempSync, openSync, promises as fs, read, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inputConfiguration, videoBinding } from '../../core/video/video-bindings';
import { pageCommandAllowed, pagePropertyAllowed } from '../../core/video/video-commands';
import { engineProperties, NORMALIZE_FILTER, NORMALIZE_LABEL, wantedSubtitleLanguages, type VideoPreferences } from '../../core/video/video-preferences';
import { thumbnailSize } from '../../core/video/video-thumbnail';
import { preferredSubtitle, readTracks } from '../../core/video/video-tracks';
import type { VideoEngineMode, VideoEvent, VideoOpening, VideoOpenOptions, VideoValue } from '../../protocol/video';
import { findSubtitles, isSami, isSubtitleFile, readSami, subtitleAsSrt } from './subtitle-reader';
import { VideoHost, videoHostAvailable, videoHostDirectory, type HostEvent, type MpvEvent } from './video-host';
import { VideoMpris, type MprisCall } from './video-mpris';

/** What the page is told about. Cine watches the same properties (vendor/cine/src/window.py:1838-2330). */
const OBSERVED = ['pause', 'time-pos', 'duration', 'seeking', 'volume', 'mute', 'track-list', 'sid', 'aid', 'vid', 'secondary-sid', 'chapter-list', 'chapter',
  'loop-file', 'ab-loop-a', 'ab-loop-b', 'sub-scale', 'sub-delay', 'sub-pos', 'sub-visibility', 'audio-delay', 'speed', 'dwidth', 'dheight',
  'video-params/w', 'video-params/h', 'idle-active', 'eof-reached', 'core-idle', 'paused-for-cache', 'contrast', 'brightness', 'gamma', 'saturation',
  'hue', 'video-rotate', 'video-aspect-override', 'video-crop', 'hwdec-current', 'vf', 'af', 'glsl-shaders', 'video-params/rotate'] as const;
/** The position changes with every picture; the page's slider needs it a few times a second. */
const POSITION_INTERVAL = 100;

/** Pictures drawn into memory are copied twice on their way to the screen: no more of them than a 1080p screen shows. */
const SOFTWARE_PIXELS = 1920 * 1080;
const GPU_SIDE = 8192;
const PROBE_MS = 3000;
const READY_MS = 8000;
/** How long a host that is being replaced may take to say where its film was. */
const HANDOVER_MS = 500;
/** How long after the system's request a tab for that file still counts as its answer. */
const REQUEST_MS = 20000;
/** The desktop works out the position between reports; this often it is told where playback really is. */
const DESKTOP_POSITION_MS = 5000;
/** How long the thumbnail engine may take over one seek before the next one is sent anyway. */
const PREVIEW_SEEK_MS = 1500;

type Pool = { generation: number; width: number; height: number; stride: number; modifier: string; descriptors: number[] };
type Memory = { generation: number; width: number; height: number; stride: number; descriptor: number; buffer: Buffer };
/** The filters that turn a picture by quarter turns where the renderer does not: the turn, then "this is upright now". */
function turnFilters(host: VideoHost, quarters: number): void {
  host.send('vf', 'remove', '@setdown-turn'); host.send('vf', 'remove', '@setdown-upright');
  if (!quarters) return;
  host.send('vf', 'add', `@setdown-turn:lavfi=[${quarters === 1 ? 'transpose=clock' : quarters === 2 ? 'hflip,vflip' : 'transpose=cclock'}]`);
  host.send('vf', 'add', '@setdown-upright:format=rotate=0');
}
/** The second, small engine of a video: it only ever shows the picture at the place the pointer is over on the seek bar. */
type Preview = { host: VideoHost; memory: Memory | null; path: string; width: number; height: number; busy: boolean; dropped: boolean;
  /** A seek is on its way since `sought`; `wanted` is the place asked for meanwhile, shown when that one is done (Cine's `_flush_seek`). */
  seeking: boolean; sought: number; wanted: number | null; turned: number;
  /** The file is open in it; its picture's size, turned upright, once known; device pixels to a CSS pixel. */
  loaded: boolean; natural: { width: number; height: number }; scale: number;
  /** The size asked of the host is the thumbnail's for this picture: what it draws may be shown. */
  sized: boolean };
type Session = {
  id: number; contents: WebContents; tabId: string; path: string; options: VideoOpenOptions; host: VideoHost; mode: VideoEngineMode; engine: string;
  pool: Pool | null; memory: Memory | null; pixelsBusy: boolean; pixelsDropped: boolean;
  position: number; paused: boolean; playing: boolean; positionTimer: NodeJS.Timeout | null; loads: number; closed: boolean;
  size: { width: number; height: number } | null; visible: boolean; probeTimer: NodeJS.Timeout | null; added: string[];
  /** Set while the session goes over to another host (gpuFailed): what the page asks meanwhile waits for it. */
  moving: Promise<void> | null;
  /** Quarter turns the software path's own filter applies now (see turnInSoftware). */
  turned: number;
  /** What the desktop's media controls show (video-mpris.ts); `told` is when they last heard the position. */
  duration: number; volume: number; speed: number; loop: boolean; seeking: boolean; previous: boolean; next: boolean; told: number;
  preview: Preview | null;
};

const hex = (value: unknown) => Number.parseInt(String(value).trim().replace(/^0x/i, ''), 16);
/** The render node of the GPU Chromium draws with: buffers made on another GPU would have to cross between them. */
async function chromiumRenderNode(): Promise<string | undefined> {
  try {
    const info = await app.getGPUInfo('basic') as { gpuDevice?: { vendorId: number; deviceId: number; active: boolean }[] };
    const devices = info.gpuDevice ?? [], active = devices.find(device => device.active) ?? devices[0];
    if (!active) return undefined;
    for (const name of readdirSync('/sys/class/drm').filter(name => /^renderD\d+$/.test(name))) {
      const device = `/sys/class/drm/${name}/device`;
      try { if (hex(readFileSync(`${device}/vendor`, 'utf8')) === active.vendorId && hex(readFileSync(`${device}/device`, 'utf8')) === active.deviceId) return `/dev/dri/${name}`; }
      catch { /* Not a PCI device; it is not the one Chromium named. */ }
    }
  } catch { /* Without GPU information the host looks for a node itself. */ }
  return undefined;
}

/**
 * Every video engine of the application: one host process per video tab. It starts them, checks once that
 * Chromium can really show their GPU buffers, falls back to copied pictures when it cannot, and passes
 * commands, properties and pictures between a host and the page that shows it.
 */
export class VideoEngineManager {
  private readonly sessions = new Map<number, Session>();
  private nextId = 1;
  /** Whether Chromium shows the hosts' buffers. Only a picture read back in the page can tell (the self-test). */
  private gpu: 'untested' | 'testing' | 'works' | 'broken' = process.env.SETDOWN_VIDEO_ENGINE === 'software' ? 'broken' : 'untested';
  private renderNode: Promise<string | undefined> | null = null;
  private scratch: string | null = null;
  private blocker: number | null = null;
  private readonly awake = new Set<string>();
  /** The video the desktop's media controls act on: the one that started playing last. */
  private current: Session | null = null;
  private readonly desktop = new VideoMpris(path.join(__dirname, 'video-mpris.py'), call => this.fromDesktop(call));
  private asked: { file: string; at: number } | null = null;

  /**
   * `SETDOWN_VIDEO_ENGINE` is the way out when a computer's graphics misbehave: `software` copies pictures from the
   * start instead of sharing GPU buffers, `element` leaves the engine out and plays with the page's own video element.
   */
  available(): boolean { return videoHostAvailable() && process.env.SETDOWN_VIDEO_ENGINE !== 'element'; }

  private directory(): string {
    this.scratch ??= mkdtempSync(path.join(os.tmpdir(), 'setdown-video-'));
    return this.scratch;
  }
  private memoryDirectory(): string {
    const runtime = process.env.XDG_RUNTIME_DIR;
    return runtime && path.isAbsolute(runtime) ? runtime : '/dev/shm';
  }
  private emit(session: Session, event: VideoEvent): void {
    if (!session.closed && !session.contents.isDestroyed()) session.contents.send('video:event', session.id, event);
  }

  private mpvOptions(options: VideoOpenOptions, software: boolean): string[] {
    const korean = options.locale.toLowerCase().startsWith('ko');
    return [
      // The window and its keys are ours; nobody's mpv.conf or scripts take part (the player must behave the same for everyone).
      'osc=no', 'input-default-bindings=no', 'input-builtin-bindings=no', 'load-scripts=no', 'load-console=no', 'load-auto-profiles=no',
      'load-select=no', 'load-positioning=no', 'load-commands=no', 'load-context-menu=no',
      'ytdl=no', 'input-media-keys=no', 'save-position-on-quit=no',
      'keep-open=yes', 'audio-display=embedded-first', 'audio-file-auto=fuzzy', 'autocreate-playlist=no',
      // Subtitle files are found here, not by mpv: an SMI file must pass through Setdown's parser first.
      'sub-auto=no', korean ? 'sub-codepage=cp949' : 'sub-codepage=auto',
      // Cine's subtitle and on-screen text settings (vendor/cine/src/window.py:149-168).
      'sub-border-size=2', 'sub-use-margins=no', 'sub-bold=yes',
      // The person's settings: subtitle colour, font and box, preferred languages, decoding on the GPU or not.
      ...engineProperties(options.preferences, options.locale, software).map(([name, value]) => `${name}=${value}`),
      'osd-font=sans-serif', 'osd-bold=yes', 'osd-bar=no', 'osd-blur=1', 'osd-border-size=1.5', 'osd-shadow-offset=0.6',
      // The host tells mpv's text from the untouched surround by its colour (tooling/video-host/video-host.c,
      // software_fill_surround): there the edge of the text is the darkest grey instead of black.
      software ? 'osd-border-color=#BE030303' : 'osd-border-color=#BE000000', 'osd-shadow-color=#1B000000', 'osd-margin-x=66', 'osd-margin-y=66',
      'volume-max=150', 'audio-client-name=Setdown',
      // Tests play without a sound device.
      ...(process.env.SETDOWN_VIDEO_AUDIO_OUTPUT ? [`ao=${process.env.SETDOWN_VIDEO_AUDIO_OUTPUT}`] : []),
      'video-sync=audio', 'video-timing-offset=0',
      'background=color', `background-color=${options.background}`,
      `screenshot-directory=${path.join(app.getPath('pictures'), 'Setdown Screenshots')}`, 'screenshot-format=jpg', 'screenshot-jpeg-quality=92',
      `volume=${options.volume}`, `mute=${options.mute ? 'yes' : 'no'}`, `loop-file=${options.loop ? 'inf' : 'no'}`, `sub-scale=${options.subtitleScale}`,
    ];
  }

  /** A file the system was just asked to open with Setdown (a double-click in a file manager): it plays when its tab appears. */
  requested(file: string): void { this.asked = { file, at: Date.now() }; }
  private wasRequested(file: string): boolean {
    const asked = this.asked;
    if (!asked || asked.file !== file || Date.now() - asked.at > REQUEST_MS) return false;
    this.asked = null;
    return true;
  }

  async open(contents: WebContents, tabId: string, file: string, options: VideoOpenOptions): Promise<VideoOpening> {
    const requested = this.wasRequested(file);
    if (!this.available()) return { session: null, requested };
    for (const session of this.sessions.values()) if (session.contents === contents && session.tabId === tabId) this.close(session.id);
    const session = { id: this.nextId++, contents, tabId, path: file, options, mode: 'software', engine: '', pool: null, memory: null, pixelsBusy: false, pixelsDropped: false,
      position: options.start ?? 0, paused: false, playing: false, positionTimer: null, loads: 0, closed: false, size: null, visible: true, probeTimer: null, added: [], turned: 0,
      duration: 0, volume: options.volume, speed: 1, loop: options.loop, seeking: false, previous: false, next: false, told: 0, preview: null, moving: null } as unknown as Session;
    this.sessions.set(session.id, session);
    contents.once('destroyed', () => this.close(session.id));
    if (!await this.start(session)) { this.close(session.id); return { session: null, requested }; }
    session.paused = options.paused && !requested;
    this.current = session;
    void this.load(session.id, file, options.start ?? 0, session.paused);
    return { session: { id: session.id, mode: session.mode, engine: session.engine }, requested };
  }

  /** Starts (or restarts) a session's host and waits until it says it is ready. */
  private async start(session: Session): Promise<boolean> {
    const software = this.gpu === 'broken';
    this.renderNode ??= chromiumRenderNode();
    const renderNode = software ? undefined : await this.renderNode;
    if (session.closed) return false;
    let ready: (value: boolean) => void = () => {};
    const started = new Promise<boolean>(resolve => { ready = resolve; });
    const host: VideoHost = new VideoHost({
      software, renderNode, memoryDirectory: this.memoryDirectory(), options: this.mpvOptions(session.options, software),
      onHostEvent: event => {
        if (session.host !== host) return;
        if (event.event === 'ready') { session.mode = event.mode; session.engine = event.mpv; if (event.mode === 'software' && !software) console.warn('[video] no usable GPU for the host, pictures are copied'); ready(true); }
        else if (event.event === 'fatal') { console.warn('[video] host:', event.message); ready(false); }
        else this.fromHost(session, event);
      },
      onMpvEvent: event => { if (session.host === host) this.fromMpv(session, event); },
      onExit: (code, signal) => {
        ready(false);
        if (session.host !== host || session.closed) return;
        console.warn(`[video] the host of ${path.basename(session.path)} ended (${signal ?? code})`);
        this.emit(session, { kind: 'closed', crashed: true });
        this.close(session.id);
      },
    });
    session.host = host;
    session.pool = null; session.memory = null; session.pixelsBusy = false; session.turned = 0;
    const timer = setTimeout(() => ready(false), READY_MS);
    const ok = await started;
    clearTimeout(timer);
    if (!ok || session.closed || session.host !== host) { host.stop(); return false; }
    // Another session found out, while this host was starting, that its buffers cannot be shown: start again with copies.
    if (session.mode === 'gpu' && this.gpu === 'broken') { host.stop(); return this.start(session); }
    host.send('load-input-conf', `memory://${inputConfiguration()}`);
    if (session.options.preferences.normalize) host.send('af', 'add', NORMALIZE_FILTER);
    OBSERVED.forEach((name, index) => host.send('observe_property', index + 1, name));
    if (session.size) this.applySize(session);
    if (!session.visible) host.tell('visible 0');
    return true;
  }

  private owned(session: Session | undefined, contents: WebContents): session is Session { return !!session && !session.closed && session.contents === contents; }
  session(id: number, contents: WebContents): Session | null { const session = this.sessions.get(id); return this.owned(session, contents) ? session : null; }

  async load(id: number, file: string, start: number, paused: boolean): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || session.closed) return;
    session.path = file; session.position = start; session.duration = 0; session.loads++;
    this.announce(session);
    for (const added of session.added.splice(0)) rmSync(added, { force: true });
    // The name of the file is part of each screenshot's name: which video a picture came from stays readable.
    const name = path.basename(file, path.extname(file)).replace(/%/g, '%%').replace(/[\\/]/g, '_');
    session.host.send('set', 'screenshot-template', `${name}-%04n`);
    session.host.send('set', 'pause', paused ? 'yes' : 'no');
    await session.host.command('loadfile', file, 'replace', -1, start > 0 ? { start: String(start) } : {}).catch(error => {
      this.emit(session, { kind: 'ended', reason: 'error', error: String(error instanceof Error ? error.message : error) });
    });
  }

  /** The subtitle files beside the video, added once it is open; then the track in the reader's language is chosen. */
  private async addSidecars(session: Session): Promise<void> {
    const load = session.loads, host = session.host, file = session.path;
    const current = () => !session.closed && session.loads === load && session.host === host;
    let found: Awaited<ReturnType<typeof findSubtitles>> = [];
    try { found = await findSubtitles(file); } catch { /* A folder that cannot be listed has no subtitles to offer. */ }
    for (const subtitle of found) {
      if (!current()) return;
      await this.addSubtitle(session, subtitle.path, subtitle.language).catch(error => { if (current()) console.warn(`[video] ${path.basename(subtitle.path)}:`, error instanceof Error ? error.message : error); });
    }
    if (!current()) return;
    const tracks = readTracks(await host.command('get_property', 'track-list').catch(() => []));
    const wanted = preferredSubtitle(tracks, wantedSubtitleLanguages(session.options.preferences, session.options.locale));
    if (wanted !== null && current()) host.send('set', 'sid', String(wanted));
  }

  /** One subtitle file: an SMI file through Setdown's parser, one track per language it holds; any other as it is. */
  async addSubtitle(session: Session, file: string, language = ''): Promise<boolean> {
    const host = session.host;
    if (!isSami(file)) { await host.command('sub-add', file, 'auto', '', language); return true; }
    const tracks = await readSami(file, language);
    // The session went over to another host while the file was read: that host adds the files itself once it has the video open.
    if (session.closed || session.host !== host) return false;
    for (const [index, track] of tracks.entries()) {
      // SubRip, not ASS: mpv then treats it as plain text and applies the reader's font, colour and size to it.
      const text = subtitleAsSrt(track);
      if (!text) continue;
      const target = path.join(this.directory(), `${session.id}-${session.loads}-${session.added.length}-${index}.srt`);
      writeFileSync(target, text, { mode: 0o600 });
      session.added.push(target);
      // The row in the menu names the file the lines came from, as it does for every other subtitle file; mpv
      // would name the temporary one. A class without a known language adds its own name.
      await host.command('sub-add', target, 'auto', track.title ? `${path.basename(file)} (${track.title})` : path.basename(file), track.language);
    }
    return tracks.length > 0;
  }
  async addTrack(session: Session, kind: 'sub' | 'audio', file: string): Promise<boolean> {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return false;
    if (kind === 'audio') { await session.host.command('audio-add', file, 'select'); return true; }
    if (!isSubtitleFile(file)) return false;
    const before = readTracks(await session.host.command('get_property', 'track-list').catch(() => []));
    if (!await this.addSubtitle(session, file)) return false;
    // A file somebody added is the one they want to read now.
    const added = readTracks(await session.host.command('get_property', 'track-list').catch(() => []))
      .find(track => track.type === 'sub' && !before.some(old => old.type === 'sub' && old.id === track.id));
    if (added) session.host.send('set', 'sid', String(added.id));
    return true;
  }

  // A key, a command or a property that arrives while the session goes over to another host waits until the film
  // is open there: sent at once it would meet an engine without keys or file, or be undone by the state the new
  // host starts with. They then go in the order they came.
  key(session: Session, phase: 'keypress' | 'keyup', key: string): void {
    if (!videoBinding(key)) return;
    if (session.moving) void session.moving.then(() => { if (!session.closed) session.host.send(phase, key); });
    else session.host.send(phase, key);
  }
  async command(session: Session, name: string, args: VideoValue[]): Promise<void> {
    if (!pageCommandAllowed(name, args)) throw new Error(`The player does not take "${String(name).slice(0, 40)}".`);
    if (session.moving) await session.moving;
    if (name === 'vf' && session.mode === 'gpu') {
      // A filter cannot reach pictures that are decoded on the GPU and stay there. The GPU mirrors them itself,
      // with the shaders Cine uses for the same two buttons; they too come before the turn.
      await session.host.command('change-list', 'glsl-shaders', 'toggle', path.join(videoHostDirectory(), 'shaders', args[1] === 'hflip' ? 'flip-h.glsl' : 'flip-v.glsl'));
      return;
    }
    await session.host.command(name, ...args);
    // A mirror switched on now would come after the turn; the turn goes back to the end of the chain.
    if (name === 'vf') this.turnInSoftware(session, session.turned * 90, true);
  }
  async set(session: Session, property: string, value: VideoValue): Promise<void> {
    if (!pagePropertyAllowed(property)) throw new Error(`The player does not set "${String(property).slice(0, 40)}".`);
    if (session.moving) await session.moving;
    await session.host.command('set_property', property, value);
  }

  /**
   * mpv's renderer into memory does not turn the picture, though mpv believes its output does (video/out/
   * vo_libmpv.c claims VO_CAP_ROTATE90 for both renderers, and only the GPU one turns): a phone's upright
   * recording would lie on its side and Rotate would do nothing. Where pictures are copied the turn is
   * therefore a filter of ours. It is the last of the chain, as the GPU's turn comes after every filter, so a
   * mirrored picture turns the same way in both; the second filter tells mpv the picture is upright now.
   */
  private turnInSoftware(session: Session, degrees: number, again = false): void {
    if (session.mode !== 'software') return;
    const quarters = ((Math.round(degrees / 90) % 4) + 4) % 4;
    if (quarters === session.turned && !(again && quarters)) return;
    session.turned = quarters;
    turnFilters(session.host, quarters);
  }

  resize(session: Session, width: number, height: number): void {
    if (!(width >= 1) || !(height >= 1)) return;
    session.size = { width: Math.round(width), height: Math.round(height) };
    this.applySize(session);
  }
  private applySize(session: Session): void {
    let { width, height } = session.size!;
    if (session.mode === 'software') {
      const scale = Math.min(1, Math.sqrt(SOFTWARE_PIXELS / (width * height)));
      width = Math.max(2, Math.round(width * scale)); height = Math.max(2, Math.round(height * scale));
    }
    session.host.tell(`size ${Math.min(GPU_SIDE, width)} ${Math.min(GPU_SIDE, height)}`);
  }
  visible(session: Session, visible: boolean): void {
    session.visible = visible; session.host.tell(`visible ${visible ? 1 : 0}`);
    // A tab nobody looks at has no pointer over its seek bar: its thumbnail engine is not kept waiting.
    if (!visible) this.closePreview(session);
  }

  private fromMpv(session: Session, event: MpvEvent): void {
    if (event.event === 'property-change' && typeof event.name === 'string') {
      const { name } = event, value = name === 'track-list' ? readTracks(event.data) : event.data ?? null;
      if (name === 'time-pos') {
        if (typeof value === 'number') session.position = value;
        if (this.current === session && !session.paused && Date.now() - session.told > DESKTOP_POSITION_MS) this.announce(session);
        // The newest position is sent at the end of each interval, so the last one of a seek or a pause is never lost.
        session.positionTimer ??= setTimeout(() => { session.positionTimer = null; this.emit(session, { kind: 'property', name, value: session.position }); }, POSITION_INTERVAL);
        return;
      }
      if (name === 'pause') session.paused = value === true;
      this.noteForDesktop(session, name, value);
      // What the decoder says the picture needs, the file's own turn and the person's together.
      if (name === 'video-params/rotate') { if (typeof value === 'number') this.turnInSoftware(session, value); return; }
      if (name === 'core-idle') { session.playing = value === false; this.keepScreenOn(); }
      this.emit(session, { kind: 'property', name, value });
    } else if (event.event === 'file-loaded') {
      this.emit(session, { kind: 'loaded' });
      void this.addSidecars(session);
    } else if (event.event === 'end-file') {
      // A file replaced by the next one ended for no reason the page needs to hear.
      if (event.reason === 'error') this.emit(session, { kind: 'ended', reason: 'error', error: String(event.file_error ?? '') });
      else if (event.reason === 'eof') this.emit(session, { kind: 'ended', reason: 'eof', error: '' });
    }
  }

  private fromHost(session: Session, event: HostEvent): void {
    const { host } = session;
    if (event.event === 'pool') {
      if (session.pool) host.closeDescriptors(session.pool.descriptors);
      const descriptors = host.receiveDescriptors();
      if (descriptors.length !== event.slots) { host.closeDescriptors(descriptors); this.gpuFailed(session, 'the buffers did not arrive'); return; }
      session.pool = { generation: event.generation, width: event.width, height: event.height, stride: event.stride, modifier: event.modifier, descriptors };
      // Chromium shows a buffer without an explicit modifier as a black picture and reports nothing.
      if (!event.explicitModifier) { this.gpuFailed(session, 'the driver gives buffers without a modifier'); return; }
      if (this.gpu === 'untested') {
        this.gpu = 'testing';
        host.tell('probe');
        session.probeTimer = setTimeout(() => { if (this.gpu === 'testing') this.gpuFailed(session, 'the test picture never reached the page'); }, PROBE_MS);
      }
    } else if (event.event === 'memory') {
      if (session.memory) close(session.memory.descriptor, () => {});
      try {
        const descriptor = openSync(event.path, 'r');
        // The memory lives on while both processes hold it; its name is not needed again.
        unlinkSync(event.path);
        session.memory = { generation: event.generation, width: event.width, height: event.height, stride: event.stride, descriptor, buffer: Buffer.allocUnsafe(event.stride * event.height) };
      } catch (error) { console.warn('[video] cannot open the picture memory:', error); session.memory = null; }
    } else if (event.event === 'frame') {
      if (session.mode === 'gpu') this.gpuFrame(session, event.generation, event.slot, event.probe === true);
      else this.softwareFrame(session, event.generation, event.slot);
    }
  }

  private gpuFrame(session: Session, generation: number, slot: number, probe: boolean): void {
    const pool = session.pool, host = session.host;
    let released = false;
    const release = () => { if (!released) { released = true; host.tell(`release ${generation} ${slot}`); } };
    if (!pool || pool.generation !== generation || session.contents.isDestroyed() || this.gpu === 'broken') { release(); return; }
    // Until the page has seen the test picture right, no picture of a film goes this way: where Chromium cannot
    // show these buffers, drawing one costs the page its canvas (it comes back empty a moment later).
    if (this.gpu === 'testing' && !probe) { release(); return; }
    try {
      const imported = sharedTexture.importSharedTexture({
        textureInfo: {
          pixelFormat: 'bgra', codedSize: { width: pool.width, height: pool.height }, visibleRect: { x: 0, y: 0, width: pool.width, height: pool.height },
          timestamp: Math.round((performance.timeOrigin + performance.now()) * 1000),
          handle: { nativePixmap: { planes: [{ fd: pool.descriptors[slot], stride: pool.stride, offset: 0, size: pool.stride * pool.height }], modifier: pool.modifier, supportsZeroCopyWebGpuImport: false } },
        },
        // The host may draw into the buffer again once Chromium no longer shows it.
        allReferencesReleased: release,
      });
      void sharedTexture.sendSharedTexture({ frame: session.contents.mainFrame, importedSharedTexture: imported }, session.id, probe)
        .catch(() => {}).finally(() => imported.release());
    } catch (error) {
      release();
      this.gpuFailed(session, error instanceof Error ? error.message : String(error));
    }
  }

  private softwareFrame(session: Session, generation: number, slot: number): void {
    const memory = session.memory, host = session.host;
    const release = () => host.tell(`release ${generation} ${slot}`);
    if (!memory || memory.generation !== generation || session.contents.isDestroyed()) { release(); return; }
    // One picture travels at a time. A newer one that arrives meanwhile is dropped, and drawn again when the page is free.
    if (session.pixelsBusy) { session.pixelsDropped = true; release(); return; }
    session.pixelsBusy = true;
    const size = memory.stride * memory.height;
    read(memory.descriptor, memory.buffer, 0, size, slot * size, error => {
      release();
      if (error || session.closed || session.memory !== memory || session.contents.isDestroyed()) { session.pixelsBusy = false; return; }
      session.contents.send('video:pixels', session.id, { width: memory.width, height: memory.height, stride: memory.stride }, memory.buffer);
    });
  }
  /** The page's canvas came back empty: the picture it showed is drawn and sent once more. */
  redraw(session: Session): void { session.host.tell('redraw'); }
  /** The page drew the copied picture it was sent. */
  pixelsShown(session: Session): void {
    session.pixelsBusy = false;
    if (session.pixelsDropped) { session.pixelsDropped = false; session.host.tell('redraw'); }
  }

  /** The page's verdict on the self-test picture. */
  probed(session: Session, ok: boolean): void {
    if (this.gpu !== 'testing') return;
    if (session.probeTimer) clearTimeout(session.probeTimer);
    // SETDOWN_VIDEO_GPU_TEST=fail: a driver whose buffers Chromium imports and then shows wrong, for tests on a GPU that works.
    if (ok && process.env.SETDOWN_VIDEO_GPU_TEST !== 'fail') {
      this.gpu = 'works';
      // The pictures held back while the verdict was out, in every video that started meanwhile.
      for (const other of this.sessions.values()) if (!other.closed && other.mode === 'gpu') other.host.tell('redraw');
    } else this.gpuFailed(session, 'the page saw another picture than the one drawn');
  }

  /** Chromium cannot show the hosts' buffers on this computer: from now on pictures are copied, in every session. */
  private gpuFailed(failed: Session, reason: string): void {
    if (this.gpu === 'broken') return;
    this.gpu = 'broken';
    console.warn(`[video] shared GPU buffers do not work here (${reason}); pictures are copied instead`);
    for (const session of [...this.sessions.values()]) {
      if (session.closed || session.mode !== 'gpu') continue;
      if (session.probeTimer) clearTimeout(session.probeTimer);
      const old = session.host;
      session.moving = (async () => {
        // Where the film is and whether it is paused, asked of the old host itself: a key it was sent a moment
        // ago has then taken effect, though its report of that may not have arrived. A host that does not answer
        // leaves what it last reported.
        const asked = <T>(name: string, known: T) => Promise.race([
          old.command('get_property', name).then(value => typeof value === typeof known ? value as T : known, () => known),
          new Promise<T>(resolve => { setTimeout(() => resolve(known), HANDOVER_MS).unref(); }),
        ]);
        const [paused, position] = await Promise.all([asked('pause', session.paused), asked('time-pos', session.position)]);
        if (session.closed) return;
        if (session.pool) { old.closeDescriptors(session.pool.descriptors); session.pool = null; }
        // The session moves to a new host; the old one's exit is then not the session's end.
        if (!await this.start(session)) { old.stop(); this.emit(session, { kind: 'closed', crashed: true }); this.close(session.id); return; }
        old.stop();
        this.emit(session, { kind: 'mode', mode: session.mode });
        await this.load(session.id, session.path, position, paused);
      })().finally(() => { session.moving = null; });
    }
    void failed;
  }

  // --- the seek bar's thumbnail (Cine: ThumbPreviewGLArea in vendor/cine/src/mpv_gl_area.py) -------------------
  /**
   * The picture at `seconds`, for the seek bar. A second engine shows it: the one that plays cannot be somewhere
   * else at the same time. It decodes only key pictures, has no sound and no subtitles, draws into memory at the
   * thumbnail's size, and exists from the first time the pointer rests on the bar of a video.
   */
  preview(session: Session, seconds: number, scale: number): void {
    if (session.closed || !session.options.preferences.thumbnails) return;
    const preview = session.preview ?? this.startPreview(session);
    if (preview.scale !== scale) { preview.scale = scale; this.sizePreview(preview); }
    if (preview.path !== session.path) {
      Object.assign(preview, { path: session.path, seeking: false, loaded: false, sized: false, natural: { width: 0, height: 0 } });
      preview.host.send('loadfile', session.path, 'replace');
    }
    preview.wanted = Math.max(0, seconds);
    this.seekPreview(preview);
  }
  /** The host draws at the thumbnail's size for the picture it has open. */
  private sizePreview(preview: Preview): void {
    const size = thumbnailSize(preview.natural.width, preview.natural.height);
    preview.sized = false;
    if (!size) return;
    const width = Math.round(size.width * preview.scale), height = Math.round(size.height * preview.scale);
    if (preview.width !== width || preview.height !== height) { preview.width = width; preview.height = height; preview.host.tell(`size ${width} ${height}`); }
    preview.sized = true;
  }
  /** One seek at a time: a pointer that sweeps the bar asks for many places, and only the last one matters. */
  private seekPreview(preview: Preview): void {
    // A seek the engine never reported as done (one past the last key picture ends in the file's end instead) does
    // not hold the next one back for ever.
    if (!preview.loaded || preview.wanted === null || (preview.seeking && Date.now() - preview.sought < PREVIEW_SEEK_MS)) return;
    const seconds = preview.wanted;
    preview.wanted = null; preview.seeking = true; preview.sought = Date.now();
    void preview.host.command('seek', seconds, 'absolute+keyframes').catch(() => { preview.seeking = false; });
  }
  private startPreview(session: Session): Preview {
    const hardware = session.options.preferences.hardware;
    const host: VideoHost = new VideoHost({
      software: true, memoryDirectory: this.memoryDirectory(),
      // Cine's options for its thumbnail player, and none of the person's settings but where pictures are decoded.
      options: ['osc=no', 'input-default-bindings=no', 'input-builtin-bindings=no', 'load-scripts=no', 'load-console=no', 'load-auto-profiles=no', 'load-select=no',
        'load-positioning=no', 'load-commands=no', 'load-context-menu=no', 'load-stats-overlay=no', 'ytdl=no', 'input-media-keys=no',
        'aid=no', 'ao=null', 'sid=no', 'sub-auto=no', 'audio-file-auto=no', 'pause=yes', 'keep-open=yes', 'hr-seek=no', 'osd-level=0',
        'vd-lavc-threads=2', 'vd-lavc-fast=yes', 'vd-lavc-skiploopfilter=all', 'vd-lavc-software-fallback=1', 'sws-scaler=fast-bilinear',
        'demuxer-readahead-secs=0', 'demuxer-max-bytes=128KiB', `hwdec=${hardware ? 'vaapi-copy,auto-copy-safe' : 'no'}`, 'background=color', 'background-color=#000000'],
      onHostEvent: event => { if (session.preview === preview) this.fromPreview(session, preview, event); },
      onMpvEvent: event => {
        if (session.preview !== preview) return;
        if (event.event === 'file-loaded') { preview.loaded = true; preview.seeking = false; this.seekPreview(preview); return; }
        if (event.event === 'playback-restart') { preview.seeking = false; this.seekPreview(preview); return; }
        if (event.event !== 'property-change') return;
        if (event.name === 'dwidth' || event.name === 'dheight') {
          preview.natural = { ...preview.natural, [event.name === 'dwidth' ? 'width' : 'height']: typeof event.data === 'number' ? event.data : 0 };
          this.sizePreview(preview);
        }
        // A recording made sideways: the renderer that copies pictures does not turn them (see `turnInSoftware`).
        else if (event.name === 'video-params/rotate') {
          const quarters = ((Math.round((typeof event.data === 'number' ? event.data : 0) / 90) % 4) + 4) % 4;
          if (quarters !== preview.turned) { preview.turned = quarters; turnFilters(host, quarters); }
        }
      },
      onExit: () => { if (session.preview === preview) this.closePreview(session); },
    });
    const preview: Preview = { host, memory: null, path: session.path, width: 0, height: 0, busy: false, dropped: false, seeking: false, sought: 0, wanted: null, turned: 0,
      loaded: false, natural: { width: 0, height: 0 }, scale: 1, sized: false };
    session.preview = preview;
    host.send('observe_property', 1, 'dwidth'); host.send('observe_property', 2, 'dheight'); host.send('observe_property', 3, 'video-params/rotate');
    host.send('loadfile', session.path, 'replace');
    return preview;
  }
  private fromPreview(session: Session, preview: Preview, event: HostEvent): void {
    if (event.event === 'memory') {
      if (preview.memory) close(preview.memory.descriptor, () => {});
      try {
        const descriptor = openSync(event.path, 'r');
        unlinkSync(event.path);
        preview.memory = { generation: event.generation, width: event.width, height: event.height, stride: event.stride, descriptor, buffer: Buffer.allocUnsafe(event.stride * event.height) };
      } catch { preview.memory = null; }
    } else if (event.event === 'frame') {
      const memory = preview.memory, { generation, slot } = event;
      const release = () => preview.host.tell(`release ${generation} ${slot}`);
      // A picture drawn before the size was the thumbnail's, or at an older size, is not one to show.
      if (!memory || memory.generation !== generation || session.contents.isDestroyed() || !preview.sized
        || memory.width !== preview.width || memory.height !== preview.height) { release(); return; }
      // One picture is read at a time; a newer one that came meanwhile is drawn again afterwards.
      if (preview.busy) { preview.dropped = true; release(); return; }
      preview.busy = true;
      const size = memory.stride * memory.height;
      read(memory.descriptor, memory.buffer, 0, size, slot * size, error => {
        release();
        preview.busy = false;
        if (preview.dropped) { preview.dropped = false; preview.host.tell('redraw'); }
        if (error || session.closed || session.preview !== preview || preview.memory !== memory || session.contents.isDestroyed()) return;
        session.contents.send('video:preview-pixels', session.id, { width: memory.width, height: memory.height, stride: memory.stride }, memory.buffer);
      });
    } else if (event.event === 'fatal') this.closePreview(session);
  }
  private closePreview(session: Session): void {
    const preview = session.preview;
    if (!preview) return;
    session.preview = null;
    preview.host.stop();
    if (preview.memory) close(preview.memory.descriptor, () => {});
  }

  /** The player's settings changed: a video that is open takes what differs (Cine: preferences.py, its change handlers). */
  prefer(session: Session, preferences: VideoPreferences): void {
    const before = session.options.preferences, copied = session.mode === 'software';
    session.options = { ...session.options, preferences };
    const old = new Map(engineProperties(before, session.options.locale, copied));
    for (const [name, value] of engineProperties(preferences, session.options.locale, copied))
      if (old.get(name) !== value) session.host.send('set_property', name, value);
    if (before.normalize !== preferences.normalize) session.host.send('af', preferences.normalize ? 'add' : 'remove', preferences.normalize ? NORMALIZE_FILTER : NORMALIZE_LABEL);
    // The thumbnail engine goes with its switch, and starts again with the other decoder when that one changes.
    if (!preferences.thumbnails || before.hardware !== preferences.hardware) this.closePreview(session);
  }

  // --- the desktop's media controls (Cine: vendor/cine/src/mpris.py) -------------------------------------------
  /** Tells the desktop about the video its controls act on. */
  private announce(session: Session, seeked = false): void {
    if (this.current !== session || session.closed) return;
    session.told = Date.now();
    this.desktop.update({
      status: session.paused ? 'Paused' : 'Playing', title: path.basename(session.path), url: pathToFileURL(session.path).href,
      length: session.duration, position: session.position, rate: session.speed, volume: session.volume / 100, loop: session.loop,
      previous: session.previous, next: session.next,
    }, seeked);
  }
  steps(session: Session, previous: boolean, next: boolean): void {
    if (session.previous === previous && session.next === next) return;
    session.previous = previous; session.next = next;
    this.announce(session);
  }
  private fromDesktop(call: MprisCall): void {
    const session = this.current;
    if (!session || session.closed) return;
    const { host } = session;
    if ('set' in call) {
      if (call.set === 'Volume') host.send('set', 'volume', String(Math.round(call.value * 100)));
      else host.send('set', 'loop-file', call.value ? 'inf' : 'no');
      return;
    }
    switch (call.method) {
      case 'Seek': host.send('seek', call.offset, 'relative'); break;
      // A position outside the file is ignored, as the specification says.
      case 'SetPosition': if (!session.duration || call.position <= session.duration) host.send('seek', call.position, 'absolute'); break;
      case 'Stop': host.send('set', 'pause', 'yes'); host.send('seek', 0, 'absolute'); break;
      case 'Raise': {
        const window = BrowserWindow.fromWebContents(session.contents);
        if (window && !window.isDestroyed()) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
        this.emit(session, { kind: 'remote', action: 'raise' });
        break;
      }
      // Playing and the folder's files are the page's: it plays a finished film again from its start and knows the next file.
      case 'PlayPause': this.emit(session, { kind: 'remote', action: 'play-pause' }); break;
      case 'Play': this.emit(session, { kind: 'remote', action: 'play' }); break;
      case 'Pause': this.emit(session, { kind: 'remote', action: 'pause' }); break;
      case 'Next': this.emit(session, { kind: 'remote', action: 'next' }); break;
      case 'Previous': this.emit(session, { kind: 'remote', action: 'previous' }); break;
    }
  }
  /** What the desktop's controls need of a property the engine reports. */
  private noteForDesktop(session: Session, name: string, value: unknown): void {
    switch (name) {
      case 'pause': {
        // The video that starts playing is the one a media key means from then on.
        if (value === false && this.current !== session) this.current = session;
        this.announce(session);
        break;
      }
      case 'duration': { const duration = typeof value === 'number' ? value : 0; if (duration !== session.duration) { session.duration = duration; this.announce(session); } break; }
      case 'volume': if (typeof value === 'number' && value !== session.volume) { session.volume = value; this.announce(session); } break;
      case 'speed': if (typeof value === 'number' && value !== session.speed) { session.speed = value; this.announce(session); } break;
      case 'loop-file': { const loop = value !== false && value !== 'no' && value !== null; if (loop !== session.loop) { session.loop = loop; this.announce(session); } break; }
      case 'seeking': {
        const seeking = value === true, ended = session.seeking && !seeking;
        session.seeking = seeking;
        // A jump is announced with the place it ended at, which the engine is asked for: the position's own report may be behind.
        if (ended && this.current === session) void session.host.command('get_property', 'time-pos').then(position => {
          if (typeof position === 'number') session.position = position;
          this.announce(session, true);
        }).catch(() => { /* The file closed during the jump. */ });
        break;
      }
    }
  }

  /** The screen stays on while a video plays (Cine: vendor/cine/src/window.py:1733-1747). */
  keepAwake(key: string, on: boolean): void { if (on) this.awake.add(key); else this.awake.delete(key); this.keepScreenOn(); }
  private keepScreenOn(): void {
    const wanted = this.awake.size > 0 || [...this.sessions.values()].some(session => session.playing && session.visible && !session.closed);
    if (wanted && this.blocker === null) this.blocker = powerSaveBlocker.start('prevent-display-sleep');
    else if (!wanted && this.blocker !== null) { powerSaveBlocker.stop(this.blocker); this.blocker = null; }
  }

  close(id: number): void {
    const session = this.sessions.get(id);
    if (!session || session.closed) return;
    session.closed = true;
    this.sessions.delete(id);
    if (session.positionTimer) clearTimeout(session.positionTimer);
    if (session.probeTimer) clearTimeout(session.probeTimer);
    if (this.gpu === 'testing') this.gpu = 'untested';
    session.host?.stop();
    this.closePreview(session);
    if (session.pool) session.host.closeDescriptors(session.pool.descriptors);
    if (session.memory) close(session.memory.descriptor, () => {});
    for (const added of session.added) rmSync(added, { force: true });
    this.keepScreenOn();
    if (this.current === session) {
      // Another video that is open takes the media keys; with none the player leaves the desktop's controls.
      this.current = [...this.sessions.values()].at(-1) ?? null;
      if (this.current) this.announce(this.current); else this.desktop.update(null);
    }
  }
  dispose(): void {
    for (const id of [...this.sessions.keys()]) this.close(id);
    this.desktop.stop();
    if (this.scratch) rmSync(this.scratch, { recursive: true, force: true });
    if (this.blocker !== null) powerSaveBlocker.stop(this.blocker);
  }
}
