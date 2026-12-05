import type { SubtitleCue } from '../core/video/subtitle/sami';
import type { VideoMenuCommand, VideoMenuContext } from '../core/video/video-menu';
import type { VideoPreferences } from '../core/video/video-preferences';

/** How the engine's pictures reach the window: GPU buffers shared without a copy, or bytes read from shared memory. */
export type VideoEngineMode = 'gpu' | 'software';
export type VideoSession = { id: number; mode: VideoEngineMode; engine: string };
/**
 * The answer to opening a video. `session` is null when this build or computer has no engine, and the page plays
 * the file itself. `requested`: somebody just asked the system to open this file with Setdown, so it starts
 * playing; a tab that merely came back with the window does not.
 */
export type VideoOpening = { session: VideoSession | null; requested: boolean };
export type VideoOpenOptions = {
  /** Seconds to start at. */
  start?: number;
  /** Open without playing. A file somebody asked the system to open plays all the same. */
  paused: boolean;
  volume: number;
  mute: boolean;
  loop: boolean;
  subtitleScale: number;
  /** `#rrggbb` shown around the picture. */
  background: string;
  /** The reader's language, for the subtitle track chosen first. */
  locale: string;
  preferences: VideoPreferences;
};
/** What the desktop's media controls ask of the page: the page knows how to play again at the end and which file is next. */
export type VideoRemoteAction = 'play' | 'pause' | 'play-pause' | 'next' | 'previous' | 'raise';
export type VideoEvent =
  | { kind: 'property'; name: string; value: unknown }
  | { kind: 'remote'; action: VideoRemoteAction }
  | { kind: 'loaded' }
  | { kind: 'ended'; reason: string; error: string }
  | { kind: 'mode'; mode: VideoEngineMode }
  | { kind: 'closed'; crashed: boolean };
/** A subtitle file found beside a video, read for the <video> element's own subtitle layer. */
export type SidecarSubtitle = { title: string; language: string; cues: SubtitleCue[] };
export type VideoValue = string | number | boolean;

export interface VideoApi {
  /** Starts the engine for a video this window shows. */
  open(tabId: string, path: string, options: VideoOpenOptions): Promise<VideoOpening>;
  /** Another file in the same engine (Previous and Next). */
  load(session: number, path: string, start: number, paused: boolean): Promise<void>;
  /** A key by mpv's name, as bound in core/video/video-bindings.ts. */
  key(session: number, phase: 'keypress' | 'keyup', key: string): void;
  /** One of the playback commands the engine accepts from a page (seek, add, cycle, set, ab-loop, …). */
  command(session: number, name: string, ...args: VideoValue[]): Promise<void>;
  set(session: number, property: string, value: VideoValue): Promise<void>;
  /** The size of the drawing area in device pixels. */
  resize(session: number, width: number, height: number): void;
  visible(session: number, visible: boolean): void;
  /** The page lost what it had drawn (Chromium gave its canvas back empty): the picture is sent once more. */
  redraw(session: number): void;
  /** The player's settings changed while this video is open. */
  prefer(session: number, preferences: VideoPreferences): void;
  /** The font families installed on this computer, for the subtitle font. */
  fonts(): Promise<string[]>;
  /**
   * Asks for a small picture of the video at `seconds` (the seek bar's thumbnail), `scale` device pixels to a CSS
   * pixel. It arrives at `onPreview` when the engine has it; nothing arrives when thumbnails are off or the file
   * has no picture.
   */
  preview(session: number, seconds: number, scale: number): void;
  /** Each thumbnail, to be drawn at once: it is closed when the listener returns. */
  onPreview(session: number, listener: (frame: VideoFrame) => void): () => void;
  /** Whether the folder has a video before and after this one, for the desktop's Previous and Next. */
  steps(session: number, previous: boolean, next: boolean): void;
  /** Adds a subtitle or audio file; without a path the person is asked for one. False when nothing was added. */
  addTrack(session: number, kind: 'sub' | 'audio', path?: string): Promise<boolean>;
  close(session: number): void;
  onEvent(listener: (session: number, event: VideoEvent) => void): () => void;
  /** Each picture, to be drawn at once: it is closed when the listener returns. */
  onFrame(session: number, listener: (frame: VideoFrame) => void): () => void;
  /** The subtitle files beside a video, parsed; for the <video> element only (mpv reads its own). */
  sidecarSubtitles(path: string): Promise<SidecarSubtitle[]>;
  showMenu(context: VideoMenuContext, path: string, point: { x: number; y: number } | null): Promise<VideoMenuCommand | null>;
  /** Keeps the screen on while a page-played video runs; the engine's own sessions are tracked without this. */
  keepAwake(tabId: string, on: boolean): void;
}
