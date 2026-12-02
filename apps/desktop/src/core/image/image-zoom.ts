import { tabZoomPercent } from '../zoom';

/**
 * Zoom of the picture viewer. A scale of 1 shows one picture pixel per CSS pixel.
 *
 * The ways of fitting are gThumb's (vendor/gthumb/src/Ext/Image/ImageView.vala:602-646 and the zoom menu in
 * data/ui/image-viewer.ui), under the names saved places already use:
 * `fit` Full Image (max-size-if-larger), `best` Automatic (best-fit), `max` Maximize Size, `fill` Fill Space,
 * `fit-width` Maximize Width, `fit-height` Maximize Height.
 */
export const AUTO_ZOOMS = ['best', 'fit', 'max', 'fill', 'fit-width', 'fit-height'] as const;
export type AutoZoom = typeof AUTO_ZOOMS[number];
export type ImageZoom = AutoZoom | number;
export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
/** What the zoom menu calls each way of fitting (gThumb's labels). */
export const AUTO_ZOOM_LABELS: Record<AutoZoom, string> = {
  best: 'Automatic', fit: 'Full Image', max: 'Maximize Size', fill: 'Fill Space', 'fit-width': 'Maximize Width', 'fit-height': 'Maximize Height',
};
/** The fixed stops of the zoom menu (gThumb: 50 %, 100 %, 200 %, 300 %). */
export const MENU_ZOOMS = [.5, 1, 2, 3];

/** An explicit zoom is the tab's zoom percentage, so it shares that range (10–1000 %). gThumb's own floor is 5 %. */
export const MIN_SCALE = .1;
export const MAX_SCALE = 10;
/** Up to here a picture is smoothed, above it each pixel is a sharp square (gThumb's MAX_FILTERED_ZOOM, ImageView.vala:491, 1394). */
export const CRISP_SCALE = 2.5;
export const isAutoZoom = (zoom: unknown): zoom is AutoZoom => AUTO_ZOOMS.some(mode => mode === zoom);
export const clampScale = (scale: number): number => Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));

/**
 * The scale of a way of fitting, in a view less its margin.
 * - `fit` shows the whole picture and never enlarges a small one; `max` shows it whole and as large as the view.
 * - `fill` covers the view and lets the longer side run out of it; the width and height modes span one side.
 * - `best` starts from filling and gives up area until picture and view cover about the same surface, and
 *   never enlarges beyond 225 % (vendor/gthumb/src/Misc.vala:318-340).
 */
export function autoScale(mode: AutoZoom, view: Size, picture: Size, margin = 0): number {
  const roomWidth = Math.max(1, view.width - margin), roomHeight = Math.max(1, view.height - margin);
  const width = roomWidth / Math.max(1, picture.width), height = roomHeight / Math.max(1, picture.height);
  switch (mode) {
    case 'fit': return Math.min(1, width, height);
    case 'max': return Math.min(width, height);
    case 'fill': return Math.max(width, height);
    case 'fit-width': return width;
    case 'fit-height': return height;
    case 'best': {
      let ratio = Math.max(width, height);
      const covered = ratio * Math.max(1, picture.width) * ratio * Math.max(1, picture.height) / (roomWidth * roomHeight);
      if (covered > 1.05) ratio *= Math.min(1.05 / covered, 1.05);
      else if (covered < .95) ratio *= Math.min(.95 / covered, 1.05);
      return Math.min(ratio, 2.25);
    }
  }
}

/**
 * The zoom a picture starts with. A step to another picture keeps what the last one had, as gThumb does
 * (ImageView.vala:6-35): a way of fitting is applied to the new picture, an explicit zoom stays the same
 * factor, so a detail can be compared from shot to shot.
 *
 * A picture opened any other way in a tab that has shown pictures is shown as that tab last showed one
 * (`last`): fitted the same way, or at the tab's picture percentage (`tabFactor`), whatever the tab showed in
 * between. That is the tab's zoom for pictures, as it has one for pages and one for folders (decided
 * 2026-12-02; until then a picture seen before came back as that picture had been left, and one never seen
 * was fitted, so a tab that returned to pictures showed now the zoom before, now one from long ago).
 *
 * The first picture of a tab comes back as it was left: fitted the same way, or at an explicit zoom, which
 * is then the tab's (the workspace remembers that for the file and starts a new tab with it). One never seen
 * before is fitted the way last chosen.
 */
export function startingZoom(current: ImageZoom, stepped: boolean, saved: ImageZoom | undefined, tabFactor: number, preferred: AutoZoom = 'fit', last?: ImageZoom): ImageZoom {
  if (stepped) return current;
  if (last !== undefined) return isAutoZoom(last) ? last : clampScale(tabFactor);
  return saved === undefined ? preferred : isAutoZoom(saved) ? saved : clampScale(tabFactor);
}

/**
 * A step of the tab's zoom arithmetic from the scale a picture is seen at: `change` counts ten points
 * of a per cent (0 goes to 100 %), or is a pinch's factor. That range ends at 10 %, above the scale of
 * a very large picture seen whole, so a step out that would enlarge the picture is no step at all.
 */
export function tabZoomStep(scale: number, percent: number, change: number | { scale: number }): number | undefined {
  const next = tabZoomPercent(percent, change);
  const out = typeof change === 'number' ? change < 0 : change.scale < 1;
  return next === undefined || (out && next / 100 >= scale) ? undefined : next / 100;
}

/** One press of Zoom In or Zoom Out: a tenth more or less, or half as much again and half with Alt (vendor/gthumb/src/Ext/Image/ImageView.vala:1186-1207). */
export function zoomStep(scale: number, direction: -1 | 1, coarse = false): number {
  const factor = direction > 0 ? (coarse ? 1.5 : 1.1) : (coarse ? .5 : .9);
  return clampScale(scale * factor);
}

/**
 * The zoom slider runs from 0 to 100 on an exponential curve, so equal travel is an equal change in size
 * wherever the handle stands (vendor/gthumb/src/Ext/Image/ZoomScale.vala:2-20).
 */
export const SLIDER_MAX = 100;
const curve = (x: number) => Math.exp(x / 15 - Math.E);
const curveBack = (zoom: number) => (Math.log(zoom) + Math.E) * 15;
export function sliderScale(value: number, least = MIN_SCALE, most = MAX_SCALE): number {
  const share = (curve(Math.max(0, Math.min(SLIDER_MAX, value))) - curve(0)) / (curve(SLIDER_MAX) - curve(0));
  return least + share * (most - least);
}
export function scaleSlider(scale: number, least = MIN_SCALE, most = MAX_SCALE): number {
  const share = (Math.max(least, Math.min(most, scale)) - least) / (most - least);
  return Math.max(0, Math.min(SLIDER_MAX, curveBack(share * (curve(SLIDER_MAX) - curve(0)) + curve(0))));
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
