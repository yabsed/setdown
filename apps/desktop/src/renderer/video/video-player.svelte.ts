import { aspectOf, aspectOverride, cropFor, NUMBER_OPTIONS, rotated, type NumberOption } from '../../core/video/video-options';
import type { VideoTrack } from '../../core/video/video-tracks';
import type { VideoEngineMode, VideoRemoteAction, VideoValue } from '../../protocol/video';
import { ABILITIES, type EngineSink, type VideoEngine } from './video-engine';
import { playerPreferences, rememberPlayerPreferences } from './video-state.svelte';

export type Chapter = { title: string; time: number };
/** The one menu or popover of the controls that is open. */
export type VideoPopup = 'volume' | 'subtitles' | 'audio' | 'chapters' | 'options' | null;
const numberOr = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
/** mpv says `false` or "no" for a track that is off and for a loop point that is not set. */
const optional = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * One video tab's player: what the engine last said about itself, and the things a person can ask of it.
 * It knows nothing of the screen; VideoSurface.svelte draws it, and either engine of video-engine.ts drives it.
 */
export class VideoPlayer implements EngineSink {
  engine = $state.raw<VideoEngine | null>(null);
  mode = $state<VideoEngineMode | null>(null);
  /** A file is open and its first state has arrived. */
  ready = $state(false);
  /** Why the file does not play; empty while it does. */
  failure = $state('');
  /** The engine stopped by itself. */
  stopped = $state(false);

  paused = $state(true);
  position = $state(0);
  duration = $state(0);
  seeking = $state(false);
  buffering = $state(false);
  ended = $state(false);
  volume = $state(playerPreferences.volume);
  mute = $state(playerPreferences.mute);
  speed = $state(1);
  loop = $state(playerPreferences.loop);
  loopA = $state<number | null>(null);
  loopB = $state<number | null>(null);
  tracks = $state.raw<VideoTrack[]>([]);
  subtitle = $state<number | null>(null);
  secondSubtitle = $state<number | null>(null);
  audio = $state<number | null>(null);
  chapters = $state.raw<Chapter[]>([]);
  chapter = $state(-1);
  subtitleScale = $state(playerPreferences.subtitleScale);
  subtitlePosition = $state(100);
  subtitlesShown = $state(true);
  /** The picture's size as it is shown, after the file's own aspect; 0 for a file with sound only. */
  width = $state(0);
  height = $state(0);
  /** The rows of the options popover that hold a number, by property name. */
  numbers = $state<Record<string, number>>(Object.fromEntries(NUMBER_OPTIONS.map(option => [option.property, option.initial])));
  rotation = $state(0);
  aspect = $state<number | null>(null);
  crop = $state<number | null>(null);
  /** The loudness filter of the settings is in the engine's chain. */
  normalized = $state(false);
  flippedAcross = $state(false);
  flippedDown = $state(false);
  decoder = $state('');

  readonly abilities = $derived(ABILITIES[this.engine?.kind ?? 'element']);
  readonly subtitles = $derived(this.tracks.filter(track => track.type === 'sub'));
  readonly audios = $derived(this.tracks.filter(track => track.type === 'audio'));
  readonly hasPicture = $derived(this.width > 0 && this.height > 0);
  /** A point A is set and B is not: the next press of the button sets B. */
  readonly loopOpen = $derived(this.loopA !== null && this.loopB === null);
  private decodedWidth = 0;
  private decodedHeight = 0;
  private saveTimer: number | undefined;

  // --- what the engine says -------------------------------------------------------------------------------------
  property(name: string, value: unknown): void {
    switch (name) {
      case 'pause': this.paused = value === true; break;
      case 'time-pos': if (typeof value === 'number') this.position = Math.max(0, value); break;
      case 'duration': this.duration = numberOr(value, 0); break;
      case 'seeking': this.seeking = value === true; break;
      case 'paused-for-cache': this.buffering = value === true; break;
      case 'eof-reached': this.ended = value === true; break;
      case 'volume': this.volume = numberOr(value, this.volume); this.remember(); break;
      case 'mute': this.mute = value === true; this.remember(); break;
      case 'speed': this.numbers.speed = this.speed = numberOr(value, 1); break;
      case 'loop-file': this.loop = value !== false && value !== 'no' && value !== undefined && value !== null; this.remember(); break;
      case 'ab-loop-a': this.loopA = optional(value); break;
      case 'ab-loop-b': this.loopB = optional(value); break;
      case 'track-list': this.tracks = Array.isArray(value) ? value as VideoTrack[] : []; break;
      case 'sid': this.subtitle = optional(value); break;
      case 'secondary-sid': this.secondSubtitle = optional(value); break;
      case 'aid': this.audio = optional(value); break;
      case 'chapter-list': this.chapters = Array.isArray(value)
        ? value.map((entry: { title?: unknown; time?: unknown }, index) => ({ title: typeof entry?.title === 'string' && entry.title ? entry.title : `Chapter ${index + 1}`, time: numberOr(entry?.time, 0) }))
        : []; break;
      case 'chapter': this.chapter = numberOr(value, -1); break;
      case 'sub-scale': this.subtitleScale = numberOr(value, 1); this.remember(); break;
      case 'sub-pos': this.subtitlePosition = numberOr(value, 100); break;
      case 'sub-visibility': this.subtitlesShown = value !== false; break;
      case 'dwidth': this.width = numberOr(value, 0); break;
      case 'dheight': this.height = numberOr(value, 0); break;
      case 'video-params/w': this.decodedWidth = numberOr(value, 0); break;
      case 'video-params/h': this.decodedHeight = numberOr(value, 0); break;
      case 'video-rotate': this.rotation = numberOr(value, 0); break;
      case 'video-aspect-override': this.aspect = aspectOf(value); break;
      case 'video-crop': if (!value) this.crop = null; break;
      case 'vf': {
        const names = Array.isArray(value) ? value.filter((filter: { enabled?: unknown }) => filter?.enabled !== false).map((filter: { name?: unknown }) => filter?.name) : [];
        this.mirrors.filter = [names.includes('hflip'), names.includes('vflip')]; this.readMirrors();
        break;
      }
      case 'af': this.normalized = Array.isArray(value) && value.some((filter: { label?: unknown }) => filter?.label === 'setdown-loudnorm'); break;
      case 'glsl-shaders': {
        // Where the pictures stay on the GPU the same two buttons switch shaders instead of filters.
        const files = Array.isArray(value) ? value.map(String) : [];
        this.mirrors.shader = [files.some(file => file.endsWith('/flip-h.glsl')), files.some(file => file.endsWith('/flip-v.glsl'))]; this.readMirrors();
        break;
      }
      case 'hwdec-current': this.decoder = typeof value === 'string' && value !== 'no' ? value : ''; break;
      default:
        if (name in this.numbers) this.numbers[name] = numberOr(value, NUMBER_OPTIONS.find(option => option.property === name)?.initial ?? 0);
    }
  }
  loaded(): void { this.ready = true; this.failure = ''; this.ended = false; }
  finished(reason: string, error: string): void {
    if (reason !== 'error') return;
    this.ready = false;
    this.failure = error || 'unknown error';
  }
  closed(): void { this.stopped = true; this.ready = false; this.engine = null; }
  changedMode(mode: VideoEngineMode): void { this.mode = mode; }
  /** Set by the surface, which owns playing with its sign, the folder's files and the tab. */
  onRemote: ((action: VideoRemoteAction) => void) | null = null;
  remote(action: VideoRemoteAction): void { this.onRemote?.(action); }

  /** Volume, mute, loop and the subtitle size are the player's settings: the next video opens with them. */
  private remember(): void {
    if (!this.ready) return;
    Object.assign(playerPreferences, { volume: Math.round(this.volume), mute: this.mute, loop: this.loop, subtitleScale: this.subtitleScale });
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(rememberPlayerPreferences, 400);
  }

  // --- what a person asks ---------------------------------------------------------------------------------------
  command(name: string, ...args: VideoValue[]): void { this.engine?.command(name, ...args); }
  set(property: string, value: VideoValue): void { this.engine?.set(property, value); }
  /** Play or pause. At the end of the file "play" starts over (Cine: window.py:2200-2206). */
  toggle(): void {
    if (!this.engine || !this.ready) return;
    if (this.paused && this.ended) { this.command('seek', 0, 'absolute'); this.set('pause', false); return; }
    this.command('cycle', 'pause');
  }
  seek(seconds: number): void { if (this.ready) { this.position = seconds; this.command('seek', Number(seconds.toFixed(3)), 'absolute'); } }
  setVolume(volume: number): void { this.volume = volume; this.set('volume', Math.round(volume)); if (this.mute && volume > 0) this.set('mute', false); }
  toggleMute(): void { this.command('cycle', 'mute'); }
  toggleLoop(): void { this.set('loop-file', this.loop ? 'no' : 'inf'); }
  /** Sets A, then B, then clears both. */
  cycleLoopPoints(): void { this.command('ab-loop'); }
  choose(kind: 'sid' | 'aid' | 'secondary-sid', id: number | null): void { this.set(kind, id ?? 'no'); }
  goToChapter(index: number): void { this.set('chapter', index); }
  setNumber(option: NumberOption, value: number): void { this.numbers[option.property] = value; this.set(option.property, value); }
  setAspect(ratio: number | null): void { this.aspect = ratio; this.set('video-aspect-override', aspectOverride(ratio)); }
  setCrop(ratio: number | null): void { this.crop = ratio; this.set('video-crop', cropFor(ratio, this.decodedWidth, this.decodedHeight)); }
  rotate(direction: -1 | 1): void { this.set('video-rotate', rotated(this.rotation, direction)); }
  flip(filter: 'hflip' | 'vflip'): void { this.command('vf', 'toggle', filter); }
  private mirrors = { filter: [false, false], shader: [false, false] };
  private readMirrors(): void { this.flippedAcross = this.mirrors.filter[0] || this.mirrors.shader[0]; this.flippedDown = this.mirrors.filter[1] || this.mirrors.shader[1]; }
  /** Everything the options popover changes, back to the file's own (Cine's "Reset All", options.py:392-416). */
  resetOptions(): void {
    for (const option of NUMBER_OPTIONS) if (this.numbers[option.property] !== option.initial) this.setNumber(option, option.initial);
    if (this.aspect !== null) this.setAspect(null);
    if (this.crop !== null) this.setCrop(null);
    if (this.rotation) this.set('video-rotate', 0);
    if (this.flippedAcross) this.flip('hflip');
    if (this.flippedDown) this.flip('vflip');
  }
  readonly optionsChanged = $derived(NUMBER_OPTIONS.some(option => this.numbers[option.property] !== option.initial)
    || this.aspect !== null || this.crop !== null || this.rotation !== 0 || this.flippedAcross || this.flippedDown);

  /** The file was replaced by another: what belonged to the old one is forgotten until the new one reports. */
  reset(): void {
    this.ready = false; this.failure = ''; this.ended = false; this.position = 0; this.duration = 0; this.width = this.height = 0;
    this.tracks = []; this.chapters = []; this.chapter = -1; this.loopA = this.loopB = null; this.crop = null;
  }
  destroy(): void {
    clearTimeout(this.saveTimer);
    this.engine?.destroy();
    this.engine = null;
  }
}
