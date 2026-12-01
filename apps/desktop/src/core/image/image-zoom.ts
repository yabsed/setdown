/** Zoom of the picture viewer. A scale of 1 shows one picture pixel per CSS pixel. */
export type AutoZoom = 'fit' | 'fill' | 'fit-width';
export type ImageZoom = AutoZoom | number;
export type Size = { width: number; height: number };
export type Point = { x: number; y: number };

/** An explicit zoom is the tab's zoom percentage, so it shares that range (10–1000 %). */
export const MIN_SCALE = .1;
export const MAX_SCALE = 10;
/** From here on a picture pixel is drawn as a sharp square instead of a blur (Gwenview stops smoothing at 400 %). */
export const CRISP_SCALE = 4;
export const isAutoZoom = (zoom: unknown): zoom is AutoZoom => zoom === 'fit' || zoom === 'fill' || zoom === 'fit-width';
export const clampScale = (scale: number): number => Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));

/**
 * The scale of an automatic mode. Fit shows the whole picture; fill covers the view and lets the
 * longer side run out of it. Neither enlarges a picture smaller than the view: that only blurs it
 * (Gwenview's default). Fit width is the older reading mode and always spans the width.
 */
export function autoScale(mode: AutoZoom, view: Size, picture: Size, margin = 0): number {
  const width = Math.max(1, view.width - margin) / Math.max(1, picture.width);
  const height = Math.max(1, view.height - margin) / Math.max(1, picture.height);
  if (mode === 'fit-width') return width;
  return Math.min(1, mode === 'fit' ? Math.min(width, height) : Math.max(width, height));
}

/**
 * The stops of stepped zooming, as in Gwenview: powers of √2 around 100 %, from the scale at which
 * the picture fits (or 100 % for a small picture) up to the maximum.
 */
export function zoomSteps(fit: number): number[] {
  const least = Math.min(fit, 1), steps: number[] = [];
  for (let zoom = Math.SQRT1_2; zoom > least * 1.001; zoom *= Math.SQRT1_2) steps.push(zoom);
  steps.push(least); steps.reverse();
  for (let zoom = 1; zoom < MAX_SCALE * .999; zoom *= Math.SQRT2) if (zoom > least * 1.001) steps.push(zoom);
  steps.push(MAX_SCALE);
  return steps;
}
/** The next stop above or below `scale`; the scale itself at either end. */
export function zoomStep(scale: number, fit: number, direction: -1 | 1): number {
  const steps = zoomSteps(fit);
  const next = direction > 0 ? steps.find(step => step > scale * 1.001) : steps.reverse().find(step => step < scale * .999);
  return next ?? scale;
}

/** The scrollable area: the view itself, or the scaled picture with its margin where that is larger. */
export const stageSize = (view: Size, picture: Size, scale: number, margin: number): Size =>
  ({ width: Math.max(view.width, picture.width * scale + margin), height: Math.max(view.height, picture.height * scale + margin) });

/** The picture point (in picture pixels from its centre) under a pointer at `pointer` in the view. */
export const pointUnder = (scroll: Point, pointer: Point, stage: Size, scale: number): Point =>
  ({ x: (scroll.x + pointer.x - stage.width / 2) / scale, y: (scroll.y + pointer.y - stage.height / 2) / scale });
/** The scroll offset that puts that picture point back under the pointer after the scale changed. */
export const scrollFor = (point: Point, pointer: Point, stage: Size, scale: number): Point =>
  ({ x: point.x * scale + stage.width / 2 - pointer.x, y: point.y * scale + stage.height / 2 - pointer.y });

/** "43%"; below ten per cent one decimal keeps very large pictures apart. */
export const zoomLabel = (scale: number): string => `${scale < .0995 ? (scale * 100).toFixed(1) : Math.round(scale * 100)}%`;
