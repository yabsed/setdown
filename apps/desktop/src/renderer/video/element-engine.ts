import { activeCues, cueLines, type CueSpan } from '../../core/video/subtitle/cue-markup';
import { videoBinding } from '../../core/video/video-bindings';
import { preferredSubtitle, trackLabel, type VideoTrack } from '../../core/video/video-tracks';
import type { SidecarSubtitle, VideoValue } from '../../protocol/video';
import type { EngineSink, VideoEngine } from './video-engine';

export type ElementEngineOptions = {
  url(path: string): string;
  /** The subtitle files beside a video, parsed. */
  subtitles(path: string): Promise<SidecarSubtitle[]>;
  /** The short text mpv would draw in the picture ("Volume: 85%"), and for how many milliseconds. */
  message(text: string, duration: number): void;
  /** The lines of subtitle to show now. */
  cues(lines: CueSpan[][]): void;
  locale: string;
};
const truth = (value: unknown) => value === true || value === 'yes';
const clamp = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value));
/** `1/1.1` and `1.1`, as the key table writes the steps of `multiply`. */
function factor(text: string): number {
  const [top, bottom] = text.split('/').map(Number);
  return bottom ? top / bottom : top;
}
/** One line of the key table as separate commands, each as its words; quotes keep words together. */
function parse(line: string): string[][] {
  const commands: string[][] = [[]];
  for (const token of line.matchAll(/"((?:[^"\\]|\\.)*)"|(;)|([^\s;"]+)/g)) {
    if (token[2]) commands.push([]);
    else commands[commands.length - 1].push(token[1] !== undefined ? token[1].replace(/\\(.)/g, '$1') : token[3]);
  }
  return commands.filter(words => words.length);
}

/**
 * Chromium's own <video> element behind the engine interface: what plays where the mpv host is not available
 * (another system, a build without it, a computer where it cannot start). It reads the same key table as mpv by
 * interpreting the few commands that table uses, and draws subtitles from the files beside the video itself.
 * What Chromium cannot decode it cannot play; audio tracks, chapters and picture settings are mpv's alone.
 */
export class ElementEngine implements VideoEngine {
  readonly kind = 'element';
  private readonly off: (() => void)[] = [];
  private tracks: SidecarSubtitle[] = [];
  private chosen: number | null = null;
  private delay = 0;
  private scale = 1;
  private place = 100;
  private shown = true;
  private a: number | null = null;
  private b: number | null = null;
  private start = 0;
  private startPaused = true;
  private loadId = 0;
  private lastCues = '';
  private dead = false;

  constructor(private readonly video: HTMLVideoElement, private readonly sink: EngineSink, private readonly options: ElementEngineOptions,
    initial: { volume: number; mute: boolean; loop: boolean; subtitleScale: number }) {
    video.volume = clamp(initial.volume, 0, 100) / 100; video.muted = initial.mute; video.loop = initial.loop; this.scale = initial.subtitleScale;
    const on = (name: string, listener: () => void) => { video.addEventListener(name, listener); this.off.push(() => video.removeEventListener(name, listener)); };
    on('loadedmetadata', () => {
      if (this.start > 0 && this.start < video.duration - 1) video.currentTime = this.start;
      sink.property('duration', Number.isFinite(video.duration) ? video.duration : 0);
      sink.property('dwidth', video.videoWidth); sink.property('dheight', video.videoHeight);
    });
    on('loadeddata', () => {
      this.report();
      sink.loaded();
      if (!this.startPaused) void video.play().catch(() => { /* Chromium decides when sound may start by itself. */ });
    });
    on('play', () => { sink.property('eof-reached', false); sink.property('pause', false); });
    on('pause', () => sink.property('pause', true));
    on('ended', () => sink.property('eof-reached', true));
    on('volumechange', () => { sink.property('volume', Math.round(video.volume * 100)); sink.property('mute', video.muted); });
    on('ratechange', () => sink.property('speed', video.playbackRate));
    on('seeking', () => { sink.property('seeking', true); sink.property('eof-reached', false); });
    on('seeked', () => { sink.property('seeking', false); this.tick(); });
    on('waiting', () => sink.property('paused-for-cache', true));
    on('playing', () => sink.property('paused-for-cache', false));
    on('timeupdate', () => this.tick());
    on('error', () => { if (video.error) sink.finished('error', video.error.message || 'the format is not supported'); });
  }

  /** Everything the player shows that does not come with an event of the element. */
  private report(): void {
    const { video, sink } = this;
    sink.property('pause', video.paused); sink.property('volume', Math.round(video.volume * 100)); sink.property('mute', video.muted);
    sink.property('speed', video.playbackRate); sink.property('loop-file', video.loop ? 'inf' : 'no');
    sink.property('sub-scale', this.scale); sink.property('sub-pos', this.place); sink.property('sub-visibility', this.shown);
    sink.property('sub-delay', this.delay); sink.property('ab-loop-a', this.a ?? 'no'); sink.property('ab-loop-b', this.b ?? 'no');
    sink.property('track-list', this.trackList()); sink.property('sid', this.chosen ?? false);
  }
  private trackList(): VideoTrack[] {
    return this.tracks.map((track, index) => ({ id: index + 1, type: 'sub' as const, title: track.title, language: track.language, selected: this.chosen === index + 1, external: true, codec: '' }));
  }
  private tick(): void {
    const { video } = this;
    if (this.a !== null && this.b !== null && this.b > this.a && video.currentTime >= this.b) video.currentTime = this.a;
    this.sink.property('time-pos', video.currentTime);
    const track = this.shown && this.chosen !== null ? this.tracks[this.chosen - 1] : undefined;
    const lines = track ? activeCues(track.cues, (video.currentTime - this.delay) * 1000).flatMap(cue => cueLines(cue.text)) : [];
    const key = JSON.stringify(lines);
    if (key !== this.lastCues) { this.lastCues = key; this.options.cues(lines); }
  }

  load(path: string, start: number, paused: boolean): void {
    const id = ++this.loadId;
    this.start = start; this.startPaused = paused; this.tracks = []; this.chosen = null; this.a = this.b = null; this.lastCues = '';
    this.options.cues([]);
    this.video.src = this.options.url(path);
    this.video.load();
    void this.options.subtitles(path).catch(() => []).then(tracks => {
      if (this.dead || id !== this.loadId) return;
      this.tracks = tracks;
      this.chosen = preferredSubtitle(this.trackList(), this.options.locale);
      this.sink.property('track-list', this.trackList()); this.sink.property('sid', this.chosen ?? false);
      this.tick();
    });
  }

  private get(name: string): VideoValue | undefined {
    const { video } = this;
    switch (name) {
      case 'volume': return Math.round(video.volume * 100);
      case 'mute': return video.muted;
      case 'pause': return video.paused;
      case 'speed': return video.playbackRate;
      case 'time-pos': return video.currentTime;
      case 'loop-file': return video.loop ? 'inf' : 'no';
      case 'sub-delay': return this.delay;
      case 'sub-scale': return this.scale;
      case 'sub-pos': return this.place;
      case 'sub-visibility': return this.shown;
      case 'sid': case 'sub': return this.chosen ?? 'no';
      default: return undefined;
    }
  }
  /** A value as mpv prints it in its own messages. */
  private text(name: string): string {
    const value = this.get(name);
    if (name === 'sub' || name === 'sid') return this.chosen === null ? 'no' : `(${this.chosen}) ${trackLabel(this.trackList()[this.chosen - 1], this.options.locale)}`;
    if (name === 'sub-delay') return `${Math.round(this.delay * 1000)} ms`;
    if (name === 'speed' || name === 'sub-scale') return Number(value).toFixed(2);
    if (typeof value === 'number') return String(Math.round(value));
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
    return value ?? '';
  }
  set(name: string, value: VideoValue): void {
    const { video, sink } = this, number = Number(value);
    switch (name) {
      case 'volume': if (Number.isFinite(number)) video.volume = clamp(number, 0, 100) / 100; break;
      case 'mute': video.muted = truth(value); break;
      case 'pause': if (truth(value)) video.pause(); else void video.play().catch(() => {}); break;
      case 'speed': if (Number.isFinite(number)) video.playbackRate = clamp(number, .25, 10); break;
      case 'time-pos': if (Number.isFinite(number)) video.currentTime = clamp(number, 0, video.duration || 0); break;
      case 'loop-file': video.loop = value === 'inf' || value === true || value === 'yes'; sink.property('loop-file', video.loop ? 'inf' : 'no'); break;
      case 'sub-delay': if (Number.isFinite(number)) { this.delay = number; sink.property(name, number); this.tick(); } break;
      case 'sub-scale': if (Number.isFinite(number)) { this.scale = clamp(number, .1, 10); sink.property(name, this.scale); } break;
      case 'sub-pos': if (Number.isFinite(number)) { this.place = clamp(number, 0, 150); sink.property(name, this.place); } break;
      case 'sub-visibility': this.shown = truth(value); sink.property(name, this.shown); this.tick(); break;
      case 'sid': case 'sub':
        this.chosen = Number.isInteger(number) && number >= 1 && number <= this.tracks.length ? number : null;
        sink.property('track-list', this.trackList()); sink.property('sid', this.chosen ?? false); this.tick(); break;
      case 'ab-loop-a': this.a = Number.isFinite(number) ? number : null; sink.property(name, this.a ?? 'no'); break;
      case 'ab-loop-b': this.b = Number.isFinite(number) ? number : null; sink.property(name, this.b ?? 'no'); break;
      default: /* A property only mpv has. */
    }
  }
  command(name: string, ...args: VideoValue[]): void {
    const { video } = this, first = String(args[0] ?? ''), amount = Number(args[1]);
    switch (name) {
      case 'set': this.set(first, args[1] ?? ''); break;
      case 'add': { const value = this.get(first); if (typeof value === 'number' && Number.isFinite(amount)) this.set(first, Number((value + amount).toFixed(4))); break; }
      case 'multiply': { const value = this.get(first); if (typeof value === 'number') this.set(first, value * factor(String(args[1]))); break; }
      case 'cycle': {
        const value = this.get(first);
        if (typeof value === 'boolean') this.set(first, !value);
        else if (first === 'sub' || first === 'sid') {
          // Off, then each track in turn; `down` goes the other way.
          const count = this.tracks.length + 1, step = args[1] === 'down' ? count - 1 : 1;
          this.set('sid', ((this.chosen ?? 0) + step) % count || 'no');
        }
        break;
      }
      case 'cycle-values': {
        const values = args.slice(1).map(String), current = String(this.get(first));
        if (values.length) this.set(first, values[(values.indexOf(current) + 1) % values.length]);
        break;
      }
      case 'seek': {
        const target = Number(args[0]);
        if (!Number.isFinite(target)) break;
        video.currentTime = clamp(String(args[1] ?? '').includes('absolute') ? target : video.currentTime + target, 0, video.duration || 0);
        break;
      }
      // The element does not say how long a frame is; a thirtieth of a second is one frame of most video.
      case 'frame-step': video.pause(); video.currentTime = clamp(video.currentTime + (Number(args[0]) || 1) / 30, 0, video.duration || 0); break;
      case 'ab-loop':
        if (this.a === null) this.set('ab-loop-a', video.currentTime);
        else if (this.b === null) this.set('ab-loop-b', video.currentTime);
        else { this.set('ab-loop-a', 'no'); this.set('ab-loop-b', 'no'); }
        break;
      case 'show-text': this.options.message(first.replace(/\$\{([a-z-]+)\}/g, (_whole, property: string) => this.text(property)), amount > 0 ? amount : 1000); break;
      default: /* screenshot, vf, script-binding: mpv's alone. */
    }
  }
  key(phase: 'keypress' | 'keyup', key: string): void {
    if (phase !== 'keypress') return;
    for (const words of parse(videoBinding(key)?.command ?? '')) {
      // What mpv puts before a command to say how much of it to draw in the picture.
      while (/^(no-osd|osd-auto|osd-bar|osd-msg|osd-msg-bar)$/.test(words[0] ?? '')) words.shift();
      if (words.length) this.command(words[0], ...words.slice(1));
    }
  }
  addTrack(): Promise<boolean> { return Promise.resolve(false); }
  /** Chromium announces its own media elements to the desktop, without the folder's other files. */
  steps(): void {}
  preview(): void {}
  previewOn(): void {}
  /** The subtitle layer reads the settings itself; decoding and sound are Chromium's. */
  prefer(): void {}
  resize(): void { /* The element sizes itself. */ }
  visible(): void { /* Chromium stops drawing a hidden element by itself. */ }
  destroy(): void {
    this.dead = true;
    for (const off of this.off) off();
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
  }
}
