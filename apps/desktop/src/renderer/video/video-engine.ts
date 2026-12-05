import type { VideoPreferences } from '../../core/video/video-preferences';
import type { VideoEngineMode, VideoRemoteAction, VideoValue } from '../../protocol/video';

/**
 * What plays a video. There are two: libmpv in its own process, and Chromium's <video> element where that is not
 * available. Both speak mpv's language, so the player above them does not know which one it has: commands are
 * mpv commands (`seek -5`) and state is mpv properties (`time-pos`).
 */
export interface VideoEngine {
  readonly kind: 'mpv' | 'element';
  load(path: string, start: number, paused: boolean): void;
  /** A key of core/video/video-bindings.ts, pressed or released. */
  key(phase: 'keypress' | 'keyup', key: string): void;
  command(name: string, ...args: VideoValue[]): void;
  set(property: string, value: VideoValue): void;
  /** False when nothing was added: the person closed the file dialog, or the file is not one this engine reads. */
  addTrack(kind: 'sub' | 'audio', path?: string): Promise<boolean>;
  /** The drawing area in device pixels. */
  resize(width: number, height: number): void;
  visible(on: boolean): void;
  /**
   * Asks for the picture at `seconds` for the seek bar; it is drawn on the canvas given to `previewOn` when it
   * arrives, which is then as large as Cine's thumbnail of that picture. An engine without thumbnails does nothing.
   */
  preview(seconds: number): void;
  previewOn(canvas: HTMLCanvasElement | null): void;
  /** The player's settings changed. */
  prefer(preferences: VideoPreferences): void;
  /** Whether the folder has a video before and after this one: the desktop's media controls show it. */
  steps(previous: boolean, next: boolean): void;
  destroy(): void;
}
export type EngineSink = {
  property(name: string, value: unknown): void;
  loaded(): void;
  /** Playback of the file ended: `eof`, or `error` with the reason. */
  finished(reason: string, error: string): void;
  /** The engine is gone and cannot continue. */
  closed(): void;
  changedMode(mode: VideoEngineMode): void;
  /** A media key or the desktop's media controls asked for this. */
  remote(action: VideoRemoteAction): void;
};
/** What an engine can do; the controls leave out what the engine in use cannot. */
export type EngineAbilities = { audioTracks: boolean; chapters: boolean; picture: boolean; screenshots: boolean; addTracks: boolean; thumbnails: boolean; volumeMax: number };
export const ABILITIES: Record<VideoEngine['kind'], EngineAbilities> = {
  mpv: { audioTracks: true, chapters: true, picture: true, screenshots: true, addTracks: true, thumbnails: true, volumeMax: 130 },
  element: { audioTracks: false, chapters: false, picture: false, screenshots: false, addTracks: false, thumbnails: false, volumeMax: 100 },
};
