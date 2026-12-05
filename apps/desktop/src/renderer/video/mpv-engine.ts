import { errorReason } from '../../core/ui/error-reason';
import type { VideoPreferences } from '../../core/video/video-preferences';
import type { VideoEngineMode, VideoEvent, VideoOpenOptions, VideoSession, VideoValue } from '../../protocol/video';
import type { VideoPort } from '../ports/desktop-port';
import type { EngineSink, VideoEngine } from './video-engine';

/** libmpv in the video host process. Its pictures arrive as frames and are drawn on a canvas as they come. */
export class MpvEngine implements VideoEngine {
  readonly kind = 'mpv';
  mode: VideoEngineMode;
  private readonly context: CanvasRenderingContext2D | null;
  private readonly offFrame: () => void;
  private readonly offPreview: () => void;
  private thumbnail: HTMLCanvasElement | null = null;
  private previewScale = 1;
  private dead = false;

  private constructor(private readonly api: VideoPort['video'], readonly session: VideoSession, private readonly canvas: HTMLCanvasElement,
    private readonly sink: EngineSink, private readonly offEvent: () => void) {
    this.mode = session.mode;
    // Opaque and unsynchronised: the picture has no transparency, and should not wait for the page's own drawing.
    this.context = canvas.getContext('2d', { alpha: false, desynchronized: true });
    canvas.addEventListener('contextrestored', this.restored);
    this.offFrame = api.onFrame(session.id, frame => this.draw(frame));
    this.offPreview = api.onPreview(session.id, frame => this.drawPreview(frame));
  }

  /** Starts an engine for the file. Null when the window has none; `requested` then still says whether to play at once. */
  static async open(api: VideoPort['video'], tabId: string, path: string, options: VideoOpenOptions, canvas: HTMLCanvasElement, sink: EngineSink):
    Promise<{ engine: MpvEngine | null; requested: boolean }> {
    // The engine reports its first state while the answer to `open` is still on its way: nothing of it may be lost.
    const early: [number, VideoEvent][] = [];
    let engine: MpvEngine | null = null;
    const off = api.onEvent((id, event) => { if (engine) { if (id === engine.session.id) engine.event(event); } else early.push([id, event]); });
    let opening;
    try { opening = await api.open(tabId, path, options); } catch (error) { off(); throw error; }
    if (!opening.session) { off(); return { engine: null, requested: opening.requested }; }
    engine = new MpvEngine(api, opening.session, canvas, sink, off);
    for (const [id, event] of early) if (id === opening.session.id) engine.event(event);
    return { engine, requested: opening.requested };
  }

  /**
   * Chromium gives a canvas back empty when it lost what it drew with: its GPU process started again, or a GPU
   * buffer it could not show took the context with it (seen with the NVIDIA driver, right after the engine went
   * over to copied pictures). A film that plays paints over it with its next picture; a paused one would stay
   * blank, so the engine sends its picture once more.
   */
  private readonly restored = (): void => { if (!this.dead) this.api.redraw(this.session.id); };
  /** Paints the canvas in one colour: what is seen until the first picture of a file arrives. */
  clear(colour: string): void {
    if (!this.context) return;
    this.context.fillStyle = colour;
    this.context.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }
  private draw(frame: VideoFrame): void {
    try {
      if (this.dead || !this.context) return;
      const { displayWidth: width, displayHeight: height } = frame;
      if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
      this.context.drawImage(frame, 0, 0);
    } finally { frame.close(); }
  }
  /** The seek bar's thumbnail: drawn on the canvas the controls hold while the pointer is over the bar. */
  private drawPreview(frame: VideoFrame): void {
    const canvas = this.thumbnail;
    if (this.dead || !canvas) return;
    const { displayWidth: width, displayHeight: height } = frame;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    // The engine drew it for this many device pixels to a CSS pixel.
    canvas.style.width = `${width / this.previewScale}px`; canvas.style.height = `${height / this.previewScale}px`;
    canvas.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0);
    canvas.hidden = false;
    canvas.dataset.videoThumbnail = String(Number(canvas.dataset.videoThumbnail ?? 0) + 1);
  }
  private event(event: VideoEvent): void {
    if (this.dead) return;
    if (event.kind === 'property') this.sink.property(event.name, event.value);
    else if (event.kind === 'loaded') this.sink.loaded();
    else if (event.kind === 'ended') this.sink.finished(event.reason, event.error);
    else if (event.kind === 'mode') { this.mode = event.mode; this.sink.changedMode(event.mode); }
    else if (event.kind === 'closed') this.sink.closed();
    else if (event.kind === 'remote') this.sink.remote(event.action);
  }

  load(path: string, start: number, paused: boolean): void { void this.api.load(this.session.id, path, start, paused).catch(error => this.sink.finished('error', errorReason(error))); }
  key(phase: 'keypress' | 'keyup', key: string): void { this.api.key(this.session.id, phase, key); }
  command(name: string, ...args: VideoValue[]): void { void this.api.command(this.session.id, name, ...args).catch(() => { /* A command for a file that just closed. */ }); }
  set(property: string, value: VideoValue): void { void this.api.set(this.session.id, property, value).catch(() => { /* As above. */ }); }
  addTrack(kind: 'sub' | 'audio', path?: string): Promise<boolean> { return this.api.addTrack(this.session.id, kind, path); }
  resize(width: number, height: number): void { this.api.resize(this.session.id, width, height); }
  visible(on: boolean): void { this.api.visible(this.session.id, on); }
  steps(previous: boolean, next: boolean): void { this.api.steps(this.session.id, previous, next); }
  prefer(preferences: VideoPreferences): void { this.api.prefer(this.session.id, preferences); }
  preview(seconds: number): void {
    this.previewScale = Math.min(4, Math.max(1, window.devicePixelRatio || 1));
    this.api.preview(this.session.id, seconds, this.previewScale);
  }
  previewOn(canvas: HTMLCanvasElement | null): void { this.thumbnail = canvas; }
  destroy(): void {
    if (this.dead) return;
    this.dead = true;
    this.offFrame(); this.offPreview(); this.offEvent();
    this.canvas.removeEventListener('contextrestored', this.restored);
    this.api.close(this.session.id);
  }
}
