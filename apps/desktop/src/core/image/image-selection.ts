import type { Rect } from './image-ops';

/**
 * The rectangle drawn on a picture to crop it or to hide a part of it, with gThumb's rules for moving and
 * sizing it (vendor/gthumb/src/Ext/Editor/ImageSelector.vala). Everything is in the picture's pixels.
 */
export type SelectionArea = 'inner' | 'top' | 'bottom' | 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type SelectionRules = { width: number; height: number; /** Width over height; 0 is free. */ ratio: number; /** Sizes are whole multiples of it. */ step: number };

const leftSide = (area: SelectionArea) => area === 'left' || area === 'top-left' || area === 'bottom-left';
const rightSide = (area: SelectionArea) => area === 'right' || area === 'top-right' || area === 'bottom-right';
const topSide = (area: SelectionArea) => area === 'top' || area === 'top-left' || area === 'top-right';
const bottomSide = (area: SelectionArea) => area === 'bottom' || area === 'bottom-left' || area === 'bottom-right';
const round = (value: number) => value < 0 ? -Math.round(-value) : Math.round(value);
/** A rectangle as gThumb keeps it: the corner rounded to a whole pixel, the size cut down to one (ImageSelector.vala:590-595). */
const settled = (rect: Rect): Rect => ({ x: round(rect.x), y: round(rect.y), width: Math.floor(rect.width), height: Math.floor(rect.height) });

/** A step other than one holds only for shapes whose sides stay whole numbers of it (ImageSelector.vala:464-473). */
export const canSnap = (ratio: number): boolean => ratio === 0 || ratio === 1 || Math.floor(ratio) === ratio || Math.floor(1 / ratio) === 1 / ratio;
/** The rectangle a picture starts with: its middle half, in whole pixels (ImageSelector.vala:60-73). */
export const initialSelection = (width: number, height: number): Rect => settled({ x: (width - width / 2) / 2, y: (height - height / 2) / 2, width: width / 2, height: height / 2 });

/**
 * `rect` grown by `dx` and `dy` at the edge or corner `area` (shrunk when negative), or null when no such
 * rectangle lies in the picture. The step, the picture's bounds and the shape are each applied until they
 * agree, ten rounds at most, as there (ImageSelector.vala:202-311, 386-447).
 */
export function resizeSelection(rect: Rect, dx: number, dy: number, area: SelectionArea, rules: SelectionRules): Rect | null {
  const { ratio, step } = rules, snap = step !== 1 && canSnap(ratio);
  let across = leftSide(area) || rightSide(area), down = topSide(area) || bottomSide(area);
  dx = round(dx); dy = round(dy);
  let rounds = 0;
  for (; rounds < 10; rounds++) {
    const beforeX = dx, beforeY = dy;
    if (snap) {
      if (across) { const width = rect.width + dx; dx -= width - Math.round(Math.trunc(Math.trunc(width) / step) * step); }
      if (down) { const height = rect.height + dy; dy -= height - Math.round(Math.trunc(Math.trunc(height) / step) * step); }
    }
    if (across) dx = Math.max(dx, -(rect.width - (ratio > 1 ? step * ratio : step)));
    if (down) dy = Math.max(dy, -(rect.height - (ratio !== 0 && ratio < 1 ? step / ratio : step)));
    if (rightSide(area)) dx = Math.min(dx, rules.width - (rect.x + rect.width)); else if (leftSide(area)) dx = Math.min(dx, rect.x);
    if (bottomSide(area)) dy = Math.min(dy, rules.height - (rect.y + rect.height)); else if (topSide(area)) dy = Math.min(dy, rect.y);
    if (ratio !== 0) {
      // An edge drags its neighbouring corner along; a corner keeps whichever of the two wishes gives the smaller rectangle.
      if (area === 'top') { dx = dy * ratio; area = 'top-right'; }
      else if (area === 'bottom') { dx = dy * ratio; area = 'bottom-right'; }
      else if (area === 'left') { dy = dx / ratio; area = 'bottom-left'; }
      else if (area === 'right') { dy = dx / ratio; area = 'bottom-right'; }
      else if (area !== 'inner') {
        const height = (rect.width + dx) / ratio, width = (rect.height + dy) * ratio;
        if ((rect.width + dx) * height > (rect.height + dy) * width) dx = width - rect.width; else dy = height - rect.height;
      }
      across = leftSide(area) || rightSide(area); down = topSide(area) || bottomSide(area);
    }
    dx = round(dx); dy = round(dy);
    if (dx === beforeX && dy === beforeY) break;
  }
  if (rounds === 10) return null;
  const next = { ...rect };
  if (topSide(area)) { next.y -= dy; next.height += dy; }
  if (bottomSide(area)) next.height += dy;
  if (leftSide(area)) { next.x -= dx; next.width += dx; }
  if (rightSide(area)) next.width += dx;
  return next.x >= 0 && next.y >= 0 && next.width >= 0 && next.height >= 0 && next.x + next.width <= rules.width && next.y + next.height <= rules.height ? next : null;
}
/** The rectangle moved by a drag inside it, stopped at the picture's edges (ImageSelector.vala:320-337). */
export function moveSelection(rect: Rect, dx: number, dy: number, rules: Pick<SelectionRules, 'width' | 'height'>): Rect {
  return { ...rect, x: Math.max(0, Math.min(rules.width - rect.width, rect.x + round(dx))), y: Math.max(0, Math.min(rules.height - rect.height, rect.y + round(dy))) };
}
/** Expand: the largest rectangle of the shape, in the middle (ImageSelector.vala:128-145). */
export function largestSelection(rules: SelectionRules): Rect | null {
  let width = rules.width, height = rules.height;
  if (rules.ratio > 1) width = height * rules.ratio; else if (rules.ratio > 0) height = width / rules.ratio;
  const grown = resizeSelection({ x: 0, y: 0, width: 0, height: 0 }, width, height, 'bottom-right', rules);
  return grown && settled({ ...grown, x: (rules.width - grown.width) / 2, y: (rules.height - grown.height) / 2 });
}
/** Center: the rectangle moved to the middle (ImageSelector.vala:147-152). */
export const centredSelection = (rect: Rect, rules: Pick<SelectionRules, 'width' | 'height'>): Rect => settled({ ...rect, x: (rules.width - rect.width) / 2, y: (rules.height - rect.height) / 2 });
/**
 * The rectangle after a new shape was chosen: its width stays (or, when the shape was turned on its side, its
 * height becomes the width), the middle stays where it can, and when that does not fit the largest
 * rectangle of the shape is taken (ImageSelector.vala:87-126).
 */
export function shapedSelection(rect: Rect, rules: SelectionRules, swapSides = false): Rect {
  if (rules.ratio <= 0) return rect;
  // gThumb's numbers here are single precision, which decides the pixel when the middle lands on a half:
  // 21:9 in a picture of 70 × 16 puts the rectangle at the top row, not one below.
  const single = Math.fround, width = swapSides ? rect.height : rect.width, height = single(width / single(rules.ratio));
  // A corner pushed out at the left or top comes back first, then one out at the right or bottom: a shape
  // larger than the picture ends up outside it, and the largest rectangle is taken instead.
  let x = Math.max(0, single(rect.x + single(rect.width - width) / 2)), y = Math.max(0, single(rect.y + single(rect.height - height) / 2));
  if (x + width > rules.width) x = rules.width - width;
  if (y + height > rules.height) y = rules.height - height;
  const shaped = resizeSelection({ x, y, width: 0, height: 0 }, width, height, 'bottom-right', rules);
  return shaped ? settled(shaped) : largestSelection(rules) ?? rect;
}
/** A rectangle begun by pressing outside the present one: ten screen pixels from the point, then dragged by its far corner (ImageSelector.vala:182-200). */
export function startedSelection(x: number, y: number, screenPixel: number, rules: SelectionRules): Rect | null {
  const size = Math.round(10 * screenPixel);
  return resizeSelection({ x: Math.round(x), y: Math.round(y), width: 0, height: 0 }, size, size, 'bottom-right', rules);
}
/** The four fields beside the picture (ImageSelector.vala:154-181): a position moves the rectangle, a size grows it from its right or lower edge. */
export function typedSelection(rect: Rect, field: 'x' | 'y' | 'width' | 'height', value: number, rules: SelectionRules): Rect {
  if (!Number.isFinite(value) || value === rect[field]) return rect;
  if (field === 'x') return settled({ ...rect, x: Math.max(0, Math.min(rules.width - rect.width, value)) });
  if (field === 'y') return settled({ ...rect, y: Math.max(0, Math.min(rules.height - rect.height, value)) });
  const sized = field === 'width' ? resizeSelection(rect, value - rect.width, 0, 'right', rules) : resizeSelection(rect, 0, value - rect.height, 'bottom', rules);
  return sized ? settled(sized) : rect;
}

/**
 * Which part of the rectangle a point of the screen is on. The edges take a band 40 pixels deep, a third of
 * a small rectangle's side, 3 at least; the corners are where two bands meet (ImageSelector.vala:531-583).
 * `box` is the rectangle in screen pixels. The parts are asked in gThumb's order (ImageSelector.vala:513-520,
 * 615-623) and the first that holds the point wins, its outline included, so a point on the line between an
 * edge's band and the inside belongs to the edge; a part whose size came out below zero is read from its
 * other end, as graphene_rect_contains_point does.
 */
export function selectionAreaAt(px: number, py: number, box: Rect): SelectionArea | null {
  let band = 40;
  if (box.width < band * 3) band = box.width / 3;
  if (box.height < 40 * 3) band = box.height / 3;
  band = Math.max(3, band);
  const { x, y, width, height } = box, across = width - band * 2, down = height - band * 2;
  const parts: Array<[area: SelectionArea, x: number, y: number, width: number, height: number]> = [
    ['top', x + band, y, across, band], ['bottom', x + band, y + height - band, across, band], ['left', x, y + band, band, down], ['right', x + width - band, y + band, band, down],
    ['top-left', x, y, band, band], ['top-right', x + width - band, y, band, band], ['bottom-left', x, y + height - band, band, band], ['bottom-right', x + width - band, y + height - band, band, band],
    ['inner', x, y, width, height],
  ];
  for (const [area, left, top, wide, high] of parts) {
    if (px >= Math.min(left, left + wide) && px <= Math.max(left, left + wide) && py >= Math.min(top, top + high) && py <= Math.max(top, top + high)) return area;
  }
  return null;
}
/** The pointer over each part (ImageSelector.vala:615-623). */
export const SELECTION_CURSORS: Record<SelectionArea, string> = {
  inner: 'grab', top: 'n-resize', bottom: 's-resize', left: 'w-resize', right: 'e-resize', 'top-left': 'nw-resize', 'top-right': 'ne-resize', 'bottom-left': 'sw-resize', 'bottom-right': 'se-resize',
};
/** The rectangle as whole pixels inside the picture, the way a cut takes it (vendor/gthumb/src/Ext/Editor/Crop.vala:165-166). */
export function wholeSelection(rect: Rect, rules: Pick<SelectionRules, 'width' | 'height'>): Rect {
  const x = Math.max(0, Math.min(rules.width - 1, Math.trunc(rect.x))), y = Math.max(0, Math.min(rules.height - 1, Math.trunc(rect.y)));
  return { x, y, width: Math.max(1, Math.min(rules.width - x, Math.trunc(rect.width))), height: Math.max(1, Math.min(rules.height - y, Math.trunc(rect.height))) };
}
