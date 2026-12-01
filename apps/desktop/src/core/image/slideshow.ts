/** Seconds a slide stays. Five is the default of both Gwenview and gThumb. */
export const SLIDESHOW_INTERVALS = [1, 2, 3, 5, 10, 20, 30, 60];
export const DEFAULT_SLIDESHOW_INTERVAL = 5;
export const slideshowInterval = (value: unknown): number =>
  typeof value === 'number' && SLIDESHOW_INTERVALS.includes(value) ? value : DEFAULT_SLIDESHOW_INTERVAL;

export type SlideshowTimer = { set(callback: () => void, milliseconds: number): unknown; clear(handle: unknown): void };

/**
 * The clock of a slideshow. A slide's interval is counted from the moment the picture is on
 * screen, so one that takes long to decode is not cut short, and it starts again whenever the
 * picture changes by hand (Gwenview restarts its timer the same way). `advance` shows the next
 * slide and answers false where there is none: without looping the show ends on the last picture.
 */
export class Slideshow {
  private handle: unknown;
  private seconds = DEFAULT_SLIDESHOW_INTERVAL;
  active = false;
  paused = false;
  constructor(private readonly timer: SlideshowTimer, private readonly advance: () => boolean, private readonly changed: () => void = () => {}) {}
  get interval(): number { return this.seconds; }
  start(seconds: number): void {
    this.seconds = slideshowInterval(seconds); this.active = true; this.paused = false;
    this.arm(); this.changed();
  }
  stop(): void {
    if (!this.active) return;
    this.active = this.paused = false; this.disarm(); this.changed();
  }
  /** Pause keeps the show open on the current slide; resuming gives that slide a full interval. */
  toggle(): void {
    if (!this.active) return;
    this.paused = !this.paused;
    if (this.paused) this.disarm(); else this.arm();
    this.changed();
  }
  setInterval(seconds: number): void {
    this.seconds = slideshowInterval(seconds);
    if (this.active && !this.paused && this.handle !== undefined) this.arm();
  }
  /** A picture is being loaded: its time has not begun. */
  loading(): void { this.disarm(); }
  /** The picture is on screen (or failed for good): its interval begins now. */
  shown(): void { if (this.active && !this.paused) this.arm(); }
  private arm(): void {
    this.disarm();
    this.handle = this.timer.set(() => {
      this.handle = undefined;
      if (!this.advance()) this.stop();
    }, this.seconds * 1000);
  }
  private disarm(): void {
    if (this.handle !== undefined) this.timer.clear(this.handle);
    this.handle = undefined;
  }
}
