import { marqueeCorner, marqueeIndexes, marqueeMode, marqueeScroll, marqueeSelection, marqueeSpan, type MarqueeLayout, type MarqueeMode } from '../../core/files/folder-marquee';
import type { ExplorerSelection } from '../project/explorer/explorer-selection';

/** The drawn box in the coordinates of the items' viewport: what is in sight, not the scrolled content. */
export type MarqueeRect = { left: number; top: number; width: number; height: number };

export type MarqueeHost = {
  /** The element the items scroll in. */
  viewport(): HTMLElement | null;
  /** Where the first line begins below the top of the scrolled content (a list's own padding). */
  contentTop?(): number;
  layout(): MarqueeLayout;
  /** The items in layout order. */
  paths(): readonly string[];
  read(): { selection: ExplorerSelection; focused: string };
  write(selection: ExplorerSelection, focused: string): void;
  draw(box: MarqueeRect | null): void;
  /** The pointer moved far enough: this press draws a box and is no longer a click. */
  begun?(): void;
  /** A box was drawn and its button released: the selection stands. */
  finished?(): void;
};

type Band = { startX: number; startY: number; x: number; y: number; anchorX: number; anchorY: number; mode: MarqueeMode;
  before: { selection: ExplorerSelection; focused: string }; drawn: boolean; ended: boolean; span: string; frame: number; time: number; carry: number };

/**
 * Rubber-band selection, shared by folder tabs and the Explorer tree: a press on
 * the background that then moves draws a box and selects the items it touches.
 * The caller decides what is background and hands that press over; an item is
 * never one, because a press on an item carries its files (file-drag.ts).
 */
export function createMarqueeDrag(host: MarqueeHost) {
  let band: Band | null = null;

  function press(event: MouseEvent) {
    stop();
    const viewport = host.viewport();
    if (event.button !== 0 || !viewport) return;
    const rect = viewport.getBoundingClientRect();
    // The scrollbar is not background.
    if (event.clientX >= rect.left + viewport.clientWidth) return;
    // The press keeps its default: the pointer focuses the list as any click does.
    band = { startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
      anchorX: Math.max(0, Math.min(viewport.clientWidth, event.clientX - rect.left)), anchorY: Math.max(0, event.clientY - rect.top) + viewport.scrollTop,
      mode: marqueeMode(event), before: host.read(), drawn: false, ended: false, span: 'unset', frame: 0, time: 0, carry: 0 };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', release);
    window.addEventListener('blur', cancel); window.addEventListener('keydown', key, true);
  }
  function move(event: MouseEvent) {
    if (!band) return;
    // A release this window never saw (over a menu, another window) still ends the drag.
    if (!(event.buttons & 1)) { release(); return; }
    band.x = event.clientX; band.y = event.clientY;
    // A press that barely moves is a click: it selects what lies under it or clears the selection.
    if (band.drawn || band.ended || Math.hypot(band.x - band.startX, band.y - band.startY) < 4) return;
    band.drawn = true; band.time = performance.now();
    host.begun?.();
    frame(band.time);
  }
  /** Runs every frame of a drag: the box also grows while the list scrolls under a still pointer. */
  function frame(now: number) {
    const viewport = host.viewport();
    if (!band || band.ended || !viewport) return;
    const rect = viewport.getBoundingClientRect();
    band.carry += marqueeScroll(band.y - rect.top, rect.height, now - band.time); band.time = now;
    const step = Math.trunc(band.carry);
    if (step) { viewport.scrollTop += step; band.carry -= step; }
    const scroll = viewport.scrollTop, width = viewport.clientWidth, origin = host.contentTop?.() ?? 0;
    const x = Math.max(0, Math.min(width, band.x - rect.left)), y = Math.max(0, Math.min(rect.height, band.y - rect.top)) + scroll;
    const box = { left: Math.min(band.anchorX, x), top: Math.min(band.anchorY, y), right: Math.max(band.anchorX, x), bottom: Math.max(band.anchorY, y) };
    host.draw({ left: box.left, top: box.top - scroll, width: box.right - box.left, height: box.bottom - box.top });
    const paths = host.paths(), layout = host.layout();
    const count = paths.length, columns = layout.columns, toward = { down: y >= band.anchorY, right: x >= band.anchorX };
    const span = marqueeSpan({ ...box, top: box.top - origin, bottom: box.bottom - origin }, layout, count);
    const touched = span ? `${span.firstLine}:${span.lastLine}:${span.firstColumn}:${span.lastColumn}:${toward.down}:${toward.right}:${count}` : '';
    if (touched !== band.span) {
      band.span = touched;
      const hits = marqueeIndexes(span, columns, count).map(index => paths[index]);
      // Shift+arrows afterwards extend from where the drag began; the keyboard focus follows the pointer.
      const from = span ? paths[marqueeCorner(span, columns, count, { down: !toward.down, right: !toward.right })] : '';
      host.write({ paths: marqueeSelection(band.before.selection.paths, hits, band.mode),
        anchor: from || (band.mode === 'replace' ? '' : band.before.selection.anchor) },
        span ? paths[marqueeCorner(span, columns, count, toward)] : host.read().focused);
    }
    band.frame = requestAnimationFrame(frame);
  }
  function release() {
    const drawn = band?.drawn, kept = drawn && !band?.ended;
    stop();
    if (!drawn) return;
    // The click that ends a drag is not a click on whatever lies under the pointer.
    const swallow = (event: Event) => { event.stopPropagation(); event.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true));
    if (kept) host.finished?.();
  }
  /** Escape or a lost window gives the selection back. The press stays owned until its release, so that release is not a click. */
  function cancel() {
    if (!band || band.ended) return;
    if (band.drawn) host.write(band.before.selection, band.before.focused);
    band.ended = true; cancelAnimationFrame(band.frame); host.draw(null);
  }
  function key(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !band?.drawn || band.ended) return;
    event.preventDefault(); event.stopPropagation();
    cancel();
  }
  function stop() {
    if (!band) return;
    cancelAnimationFrame(band.frame);
    band = null; host.draw(null);
    window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', release);
    window.removeEventListener('blur', cancel); window.removeEventListener('keydown', key, true);
  }

  return {
    /** Hand over a press on the background. It becomes a box once the pointer moves. */
    press,
    /** Forget the press and the box (the view went away, or changed what it shows). */
    stop,
    /** Whether a press is held that draws, or may yet draw, a box: such a press starts no file drag. */
    get held() { return band !== null; },
  };
}
