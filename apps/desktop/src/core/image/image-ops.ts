/**
 * The picture editor's pixel work: gThumb's tools with gThumb's arithmetic (vendor/gthumb at a241fe3; each
 * function names the file it follows). gThumb is the specification here: which tools there are, what each
 * slider means and what a value does to a pixel are its choices, not this file's.
 *
 * A bitmap is straight-alpha RGBA, eight bits a channel, as a canvas hands it out. gThumb stores
 * premultiplied pixels and reads them un-premultiplied for nearly every operation (src/lib/pixel.h:56-82),
 * so the arithmetic is the same; alpha is left as it is unless a function says otherwise.
 * C converts a double to a byte by cutting the fraction off, which `byte` does; `cround` is C's round().
 */
import { largestSelection } from './image-selection';

export type Bitmap = { width: number; height: number; data: Uint8ClampedArray };
export type Rect = { x: number; y: number; width: number; height: number };
type Point = readonly [x: number, y: number];

const byte = (value: number): number => value <= 0 ? 0 : value >= 255 ? 255 : value | 0;
const cround = (value: number): number => value < 0 ? -Math.round(-value) : Math.round(value);
const mix = (from: Point, to: Point, share: number): Point => [from[0] * (1 - share) + to[0] * share, from[1] * (1 - share) + to[1] * share];
// gThumb's two tables between a colour and the same colour multiplied by its alpha (src/lib/pixel.c:9-27).
const addAlpha = (value: number, alpha: number): number => alpha === 0 ? 0 : alpha === 255 ? value : Math.min(255, Math.round(value * alpha / 255));
const removeAlpha = (value: number, alpha: number): number => alpha === 0 ? 0 : alpha === 255 ? value : Math.min(255, Math.round(value * 255 / alpha));
/** A colour as gThumb's storage hands it back beside an alpha below 255: multiplied by the alpha, rounded, divided again (src/lib/pixel.h:56-82). */
const kept = (value: number, alpha: number): number => alpha === 255 ? value : removeAlpha(addAlpha(value, alpha), alpha);
const opaque = (data: Uint8ClampedArray): boolean => { for (let at = 3; at < data.length; at += 4) if (data[at] !== 255) return false; return true; };
/** Every colour of a picture as that storage hands it back: less exact the more transparent, and none under full transparency. */
function throughStorage(data: Uint8ClampedArray): void {
  for (let at = 0; at < data.length; at += 4) {
    const alpha = data[at + 3];
    if (alpha !== 255) { data[at] = kept(data[at], alpha); data[at + 1] = kept(data[at + 1], alpha); data[at + 2] = kept(data[at + 2], alpha); }
  }
}
const blank = (width: number, height: number): Bitmap => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
export const cloneBitmap = (bitmap: Bitmap): Bitmap => ({ width: bitmap.width, height: bitmap.height, data: new Uint8ClampedArray(bitmap.data) });

// ---------------------------------------------------------------------------------------------------------
// Curves: the lookup tables behind Contrast, Brightness, Colors and several effects.

/**
 * A curve through `points` as a table of 256 values. Only the height is a Bézier; the position between two
 * points runs evenly (src/lib/gth-curve.c:408-481). No points is the straight line. A single point gives
 * its own position for every value, because a value is first brought between the first point and the last
 * (gth-curve.c:42-48, 463-467).
 */
export function curveTable(points: readonly Point[]): Uint8Array {
  const table = new Uint8Array(256), count = points.length;
  for (let value = 0; value < 256; value++) {
    if (!count) { table[value] = value; continue; }
    const x = Math.max(points[0][0], Math.min(points[count - 1][0], value));
    if (count === 1) { table[value] = byte(x); continue; }
    let index = 1;
    while (index < count - 1 && points[index][0] < x) index++;
    index--;
    const p1 = points[index], p2 = points[index + 1], before = index === 0 ? null : points[index - 1], after = index === count - 2 ? null : points[index + 2];
    const span = p2[0] - p1[0];
    let c1: number, c2: number;
    if (before && after) {
      c1 = p1[1] + (p2[1] - before[1]) / (p2[0] - before[0]) * span / 3;
      c2 = p2[1] - (after[1] - p1[1]) / (after[0] - p1[0]) * span / 3;
    } else if (after) {
      c2 = p2[1] - (after[1] - p1[1]) / (after[0] - p1[0]) * span / 3;
      c1 = p1[1] + (c2 - p1[1]) / 2;
    } else if (before) {
      c1 = p1[1] + (p2[1] - before[1]) / (p2[0] - before[0]) * span / 3;
      c2 = p2[1] + (c1 - p2[1]) / 2;
    } else {
      c1 = p1[1] + (p2[1] - p1[1]) / 3;
      c2 = p1[1] + 2 * (p2[1] - p1[1]) / 3;
    }
    // The products are taken in gThumb's order (gth-curve.c:476-480): where the height lands on a half, as it
    // does all along a straight curve between points at half values, the last bit decides which way it rounds.
    const t = span ? (x - p1[0]) / span : 0, t2 = t * t, s = 1 - t, s2 = s * s;
    table[value] = Math.max(0, Math.min(255, cround(s2 * s * p1[1] + 3 * s2 * t * c1 + 3 * s * t2 * c2 + t2 * t * p2[1])));
  }
  return table;
}

type Curves = { value?: readonly Point[]; red?: readonly Point[]; green?: readonly Point[]; blue?: readonly Point[] };
/** Each channel through its own curve and then through the value curve (src/lib/gth-points.c:83-107). */
function applyCurves(bitmap: Bitmap, curves: Curves): void {
  const value = curveTable(curves.value ?? []);
  const table = (points: readonly Point[] | undefined) => { const own = curveTable(points ?? []), out = new Uint8Array(256); for (let i = 0; i < 256; i++) out[i] = value[own[i]]; return out; };
  applyTables(bitmap, table(curves.red), table(curves.green), table(curves.blue));
}
function applyTables(bitmap: Bitmap, red: Uint8Array, green: Uint8Array, blue: Uint8Array): void {
  const data = bitmap.data;
  for (let at = 0; at < data.length; at += 4) { data[at] = red[data[at]]; data[at + 1] = green[data[at + 1]]; data[at + 2] = blue[data[at + 2]]; }
}
function histogram(bitmap: Bitmap): [Uint32Array, Uint32Array, Uint32Array] {
  const counts: [Uint32Array, Uint32Array, Uint32Array] = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], data = bitmap.data;
  for (let at = 0; at < data.length; at += 4) { counts[0][data[at]]++; counts[1][data[at + 1]]++; counts[2][data[at + 2]]++; }
  return counts;
}

// ---------------------------------------------------------------------------------------------------------
// Colours.

export const CONTRAST_METHODS = ['balanced', 'curves', 'linear', 'equalize'] as const;
export type ContrastMethod = typeof CONTRAST_METHODS[number];
/**
 * Contrast (src/Ext/Editor/AdjustContrast.vala). `amount` is the slider's value.
 * - balanced: stretch each channel between the values that leave `amount` thousandths of the pixels outside (0…30, 5).
 * - curves: an S curve, or its reverse below zero (−100…100, 30).
 * - linear: away from the middle grey, or towards it below zero (−50…50, 10).
 * - equalize: spread the values by how often they occur.
 */
export function contrast(bitmap: Bitmap, method: ContrastMethod, amount: number): void {
  if (method === 'curves') {
    const a = amount / 100;
    const low = a >= 0 ? mix([62, 62], [75, 45], a) : mix([62, 62], [53, 91], -a), high = a >= 0 ? mix([186, 186], [184, 213], a) : mix([186, 186], [194, 172], -a);
    applyCurves(bitmap, { value: [[0, 0], low, high, [255, 255]] });
    return;
  }
  if (method === 'linear') {
    // src/lib/gth-image-edit.c:373-411. The slider's sign is turned: gThumb's amount pulls towards grey.
    let pull = -amount / 100;
    if (pull === 0) return;
    if (pull < 0) pull = Math.tan(pull * Math.PI / 2);
    const table = new Uint8Array(256);
    for (let value = 0; value < 256; value++) table[value] = byte((1 - pull) * value + pull * 127);
    applyTables(bitmap, table, table, table);
    return;
  }
  const counts = histogram(bitmap), total = bitmap.width * bitmap.height;
  const tables = counts.map(count => {
    const table = new Uint8Array(256);
    if (method === 'balanced') {
      // src/lib/gth-image-histogram.c:7-49
      const crop = amount / 1000, low = Math.trunc(crop * total), high = Math.trunc((1 - crop) * total);
      let least = 0, most = 0, sum = 0;
      for (let value = 0; value < 256; value++) { sum += count[value]; if (sum >= low) { least = value; break; } }
      sum = 0;
      for (let value = 0; value < 256; value++) { sum += count[value]; if (sum <= high) most = value; }
      const scale = 255 / (most - least);
      for (let value = least + 1; value < most; value++) table[value] = Math.max(0, Math.min(255, cround(scale * (value - least))));
      for (let value = Math.max(0, most); value < 256; value++) table[value] = 255;
    } else {
      // src/lib/gth-image-histogram.c:64-94: the square root tames a value most of the picture has.
      const weight = (value: number) => count[value] < 2 ? count[value] : Math.sqrt(count[value]);
      let all = weight(255);
      for (let value = 0; value < 255; value++) all += 2 * weight(value);
      const scale = all ? 255 / all : 0;
      let sum = weight(0);
      for (let value = 1; value < 255; value++) { sum += weight(value); table[value] = Math.max(0, Math.min(255, cround(sum * scale))); sum += weight(value); }
      table[255] = 255;
    }
    return table;
  });
  applyTables(bitmap, tables[0], tables[1], tables[2]);
}

export const BRIGHTNESS_METHODS = ['gamma', 'curves', 'linear'] as const;
export type BrightnessMethod = typeof BRIGHTNESS_METHODS[number];
/**
 * Brightness (src/Ext/Editor/AdjustBrightness.vala). `amount` is gThumb's slider value, where more is darker:
 * gamma is the exponent (0…2, 1.2), curves and linear run −100…100 (20) and −50…50 (20).
 */
export function brightness(bitmap: Bitmap, method: BrightnessMethod, amount: number): void {
  const table = new Uint8Array(256);
  if (method === 'gamma') {
    // src/lib/gth-image-edit.c:287-322
    if (amount === 1) return;
    for (let value = 0; value < 256; value++) table[value] = byte(255 * Math.pow(value / 255, amount));
  } else if (method === 'linear') {
    // src/lib/gth-image-edit.c:324-371
    const a = amount / 100;
    if (a === 0) return;
    for (let value = 0; value < 256; value++) table[value] = a > 0 ? byte((1 - a) * value) : byte((1 + a) * value - a * 255);
  } else {
    const a = amount / 100;
    applyCurves(bitmap, { value: a >= 0 ? [mix([0, 0], [95, 0], a), mix([255, 255], [255, 160], a)] : [mix([0, 0], [0, 65], -a), mix([255, 255], [190, 255], -a)] });
    return;
  }
  applyTables(bitmap, table, table, table);
}

export const GRAY_METHODS = ['brightness', 'lightness', 'average'] as const;
export type GrayMethod = typeof GRAY_METHODS[number];
/** Towards grey by `share` (1 is grey, below zero is away from it): src/lib/gth-image-edit.c:209-285. */
function towardsGray(bitmap: Bitmap, method: GrayMethod, share: number): void {
  const data = bitmap.data, keep = 1 - share;
  const [wr, wg, wb] = method === 'average' ? [.3333, .3333, .3333] : [.2125, .7154, .072];
  for (let at = 0; at < data.length; at += 4) {
    const r = data[at], g = data[at + 1], b = data[at + 2];
    const gray = method === 'lightness' ? (Math.max(r, g, b) + Math.min(r, g, b)) >> 1 : (wr * r + wg * g + wb * b) | 0;
    data[at] = byte(keep * r + share * gray); data[at + 1] = byte(keep * g + share * gray); data[at + 2] = byte(keep * b + share * gray);
  }
}
/** Saturation, −100…100 (src/Ext/Editor/AdjustSaturation.vala:65-106): more is further from the grey the method names. */
export function saturation(bitmap: Bitmap, method: GrayMethod, amount: number): void {
  let share = -(amount / 100);
  if (share === 0) return;
  if (share < 0) share = Math.tan(share) * Math.PI;
  towardsGray(bitmap, method, share);
}
/** Grayscale (src/Ext/Editor/Grayscale.vala:74-86). */
export function grayscale(bitmap: Bitmap, method: GrayMethod): void { towardsGray(bitmap, method, 1); }

/** Colors: red, green, blue and brightness, each −100…100 (src/Ext/Editor/AdjustColors.vala:115-131). */
export function colors(bitmap: Bitmap, red: number, green: number, blue: number, value: number): void {
  const bend = (amount: number): Point[] => [[0, 0], mix([127, 127], [77, 169], amount / 100), [255, 255]];
  applyCurves(bitmap, { value: bend(value), red: bend(red), green: bend(green), blue: bend(blue) });
}

// ---------------------------------------------------------------------------------------------------------
// Blur and sharpening.

/**
 * Three passes of a box of 2r+1 pixels each way, every sum divided down to whole numbers
 * (src/lib/gth-image-blur.c:318-497). Each pass along the rows and along the columns reads its pixels out of
 * gThumb's storage and writes them back (343-354, 414-422), so in a picture that is not opaque a colour
 * passes through that storage seven times: a transparent pixel adds black to its neighbours, whatever colour
 * the file kept under it.
 */
export function boxBlur(bitmap: Bitmap, radius: number): void {
  const r = Math.max(0, Math.trunc(radius));
  if (!r) return;
  const { width, height, data } = bitmap, size = 2 * r + 1, other = new Uint8ClampedArray(data.length);
  const stored = opaque(data) ? null : throughStorage;
  stored?.(data);
  const pass = (from: Uint8ClampedArray, to: Uint8ClampedArray, count: number, lines: number, step: number, line: number) => {
    for (let y = 0; y < lines; y++) for (let channel = 0; channel < 4; channel++) {
      const base = y * line + channel;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += from[base + Math.max(0, Math.min(count - 1, i)) * step];
      for (let x = 0; x < count; x++) {
        to[base + x * step] = (sum / size) | 0;
        sum += from[base + Math.min(count - 1, x + r + 1) * step] - from[base + Math.max(0, x - r) * step];
      }
    }
  };
  for (let round = 0; round < 3; round++) {
    pass(data, other, width, height, 4, width * 4); stored?.(other);
    pass(other, data, height, width, width * 4, 4); stored?.(data);
  }
}

/**
 * Focus (src/Ext/Editor/SharpenImage.vala, src/lib/gth-image-blur.c:499-562): what the picture has more of
 * than its blur is added again `amount` times (0…3, 0.5), where the two differ by `threshold` or more
 * (0…255, 0); `radius` is the blur's (0…10, 2).
 */
export function sharpen(bitmap: Bitmap, amount: number, radius: number, threshold: number): void {
  const blurred = cloneBitmap(bitmap);
  boxBlur(blurred, radius);
  const data = bitmap.data, soft = blurred.data;
  for (let at = 0; at < data.length; at += 4) {
    // The picture and its blur are compared and mixed as gThumb stores them, each colour multiplied by its
    // own alpha (gth-image-blur.c:528-542 reads the stored bytes): beside a transparent part the blur is
    // darker, and the edge gains more.
    const alpha = data[at + 3], softAlpha = soft[at + 3];
    for (let channel = 0; channel < 3; channel++) {
      const sharp = addAlpha(data[at + channel], alpha), dull = addAlpha(soft[at + channel], softAlpha);
      if (Math.abs(sharp - dull) >= threshold) data[at + channel] = removeAlpha(byte((1 + amount) * sharp - amount * dull), alpha);
    }
  }
}

/**
 * A blur that grows from the middle to the edges, up to `most` pixels (src/lib/gth-image-blur.c:131-316).
 * The weights are a bell curve's and are not brought to a sum of one, as there, so a blurred pixel of an
 * opaque picture ends a little below full alpha (253 or 254); its colours then pass through gThumb's
 * storage beside that alpha, which `kept` repeats.
 */
export function progressiveBlur(bitmap: Bitmap, most: number): void {
  const { width, height, data } = bitmap;
  if (most <= 1) return;
  const near = Math.floor(Math.floor(Math.min(width, height) / 2) / 4), far = near + 100, cx = Math.floor(width / 2), cy = Math.floor(height / 2);
  const radii = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let distance = Math.round(Math.hypot(x - cx, y - cy));
    distance = Math.min(far, Math.max(near, distance) - near);
    // The share is taken first, as there (gth-image-blur.c:180): the other order rounds a few halves the other way.
    radii[y * width + x] = Math.round(most * (distance / far));
  }
  const weights = new Map<number, Float64Array>();
  const weightsOf = (r: number) => {
    let list = weights.get(r);
    if (!list) {
      const sigma = (2 * r + 1) / 6, k1 = 1 / Math.sqrt(2 * Math.PI * sigma * sigma), k2 = -1 / (2 * sigma * sigma);
      list = new Float64Array(2 * r + 1);
      for (let i = -r; i <= r; i++) list[i + r] = k1 * Math.exp(k2 * i * i);
      weights.set(r, list);
    }
    return list;
  };
  const other = new Uint8ClampedArray(data.length);
  const pass = (from: Uint8ClampedArray, to: Uint8ClampedArray, horizontal: boolean) => {
    const count = horizontal ? width : height, step = horizontal ? 4 : width * 4;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4, r = radii[y * width + x];
      if (r <= 1) { to[at] = from[at]; to[at + 1] = from[at + 1]; to[at + 2] = from[at + 2]; to[at + 3] = from[at + 3]; continue; }
      const list = weightsOf(r), place = horizontal ? x : y, start = at - place * step;
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let i = -r; i <= r; i++) {
        const sample = start + Math.max(0, Math.min(count - 1, place + i)) * step, weight = list[i + r];
        red += weight * from[sample]; green += weight * from[sample + 1]; blue += weight * from[sample + 2]; alpha += weight * from[sample + 3];
      }
      const solid = byte(Math.round(alpha));
      to[at] = kept(byte(Math.round(red)), solid); to[at + 1] = kept(byte(Math.round(green)), solid); to[at + 2] = kept(byte(Math.round(blue)), solid); to[at + 3] = solid;
    }
  };
  pass(data, other, true);
  pass(other, data, false);
}

// ---------------------------------------------------------------------------------------------------------
// Special effects (src/Ext/Editor/SpecialEffects.vala:9-31 lists them in this order).

export const EFFECTS = ['warmer', 'cooler', 'vignette', 'blurred-edges', 'vintage', 'lomo', 'dither', 'negative'] as const;
export type Effect = typeof EFFECTS[number];
export const EFFECT_LABELS: Record<Effect, string> = {
  warmer: 'Warmer', cooler: 'Cooler', vignette: 'Darker Edges', 'blurred-edges': 'Blurred Edges', vintage: 'Vintage', lomo: 'Lomography', dither: '8 Colors', negative: 'Negative',
};
/** The strength each effect starts with, as a share (its slider shows a hundred times this); null where it has none. */
export const EFFECT_DEFAULTS: Record<Effect, number | null> = {
  warmer: .158730159, cooler: .158730159, vignette: .5, 'blurred-edges': .5, vintage: .3, lomo: null, dither: null, negative: null,
};
export const DITHER_PATTERNS = ['ordered', 'dots'] as const;
export type DitherPattern = typeof DITHER_PATTERNS[number];

/** Darker (or, below zero, lighter) towards the corners (src/lib/gth-image-edit.c:413-549). */
function vignette(bitmap: Bitmap, amount: number): void {
  const table = curveTable([mix([0, 0], [190, 0], amount), mix([255, 255], [255, 65], amount)]);
  const { width, height, data } = bitmap, a = Math.abs(amount);
  const least = 2 * (Math.min(width, height) / 6) * (1 - .05 * a), most = Math.hypot(width, height) * (1 - .05 * a);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const distance = 2 * Math.hypot(x - width / 2, y - height / 2);
    if (distance < least) continue;
    const mask = distance >= most ? 255 : byte((distance - least) / (most - least) * 255), at = (y * width + x) * 4;
    for (let channel = 0; channel < 3; channel++) { const value = data[at + channel]; data[at + channel] = byte(addAlpha(value, 255 - mask) + addAlpha(table[value], mask)); }
  }
}
// src/lib/gth-image-dither.c:18-27
const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
/** Every channel fully on or off, which leaves eight colours: by a fixed pattern, or by passing each pixel's error on (src/lib/gth-image-dither.c:29-174). */
function dither(bitmap: Bitmap, pattern: DitherPattern): void {
  const { width, height, data } = bitmap;
  if (pattern === 'ordered') {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4, threshold = BAYER[(y % 8) * 8 + x % 8];
      for (let channel = 0; channel < 3; channel++) data[at + channel] = (data[at + channel] >> 2) > threshold ? 255 : 0;
    }
    return;
  }
  // Jarvis, Judice and Ninke: the error of a pixel goes to twelve neighbours, in forty-eighths.
  for (let channel = 0; channel < 3; channel++) {
    let now = new Float64Array(width), next = new Float64Array(width), last = new Float64Array(width);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4 + channel, value = data[at] + now[x], out = value < 127 ? 0 : 255, part = (value - out) / 48;
        data[at] = out;
        if (x < width - 1) { now[x + 1] += part * 7; next[x + 1] += part * 5; last[x + 1] += part * 3; }
        if (x < width - 2) { now[x + 2] += part * 5; next[x + 2] += part * 3; last[x + 2] += part; }
        if (x > 1) { next[x - 2] += part * 3; last[x - 2] += part; }
        if (x > 0) { next[x - 1] += part * 5; last[x - 1] += part * 3; }
        next[x] += part * 7; last[x] += part * 5;
      }
      const free = now; now = next; next = last; last = free.fill(0);
    }
  }
}
/** One of gThumb's special effects. `amount` is a share from 0 to 1; `scale` shrinks pixel distances for a reduced preview. */
export function effect(bitmap: Bitmap, name: Effect, amount: number, pattern: DitherPattern = 'ordered', scale = 1): void {
  const warm = mix([127, 127], [77, 169], amount), cool = mix([127, 127], [183, 74], amount);
  switch (name) {
    // src/Ext/Editor/SpecialEffects/WarmerColors.vala:6-15, CoolerColors.vala:6-15
    case 'warmer': applyCurves(bitmap, { red: [[0, 0], warm, [255, 255]], blue: [[0, 0], cool, [255, 255]] }); return;
    case 'cooler': applyCurves(bitmap, { red: [[0, 0], cool, [255, 255]], blue: [[0, 0], warm, [255, 255]] }); return;
    case 'vignette': vignette(bitmap, amount); return;
    // BlurredEdges.vala:21-30
    case 'blurred-edges': progressiveBlur(bitmap, Math.round(amount * 20 * scale)); return;
    case 'vintage': {
      // Vintage.vala:24-31: grey, a sepia tint, less contrast, lighter corners.
      towardsGray(bitmap, 'average', 1);
      const tint = (share: number): Point[] | undefined => share > 0 ? [[0, 0], mix([127, 127], [82, 187], share), [255, 255]] : undefined;
      applyCurves(bitmap, { red: tint(.5 + .15 * amount), green: tint(.2 + .2 * amount), blue: tint(.2 * amount) });
      const pull = .2 + .3 * amount, table = new Uint8Array(256);
      for (let value = 0; value < 256; value++) table[value] = byte((1 - pull) * value + pull * 127);
      applyTables(bitmap, table, table, table);
      vignette(bitmap, -.2 - .3 * amount);
      return;
    }
    case 'lomo': {
      // Lomo.vala: its colour curves, blurred edges, and a soft light that is brightest in the middle (gth-image-edit.c:686-722).
      applyCurves(bitmap, { red: [[0, 0], [56, 45], [195, 197], [255, 216]], green: [[0, 0], [65, 40], [162, 174], [238, 255]], blue: [[0, 0], [68, 79], [210, 174], [255, 255]] });
      progressiveBlur(bitmap, Math.round(6 * scale));
      const { width, height, data } = bitmap, radius = Math.max(width, height) / 2;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const distance = Math.hypot(x - width / 2, y - height / 2), light = byte(distance >= radius ? 0 : 255 - 255 * (distance / radius)), at = (y * width + x) * 4;
        for (let channel = 0; channel < 3; channel++) { const value = data[at + channel]; data[at + channel] = kept(byte(value * value / 255 + 2 * (light * (value * (255 - value) / 255) / 255)), data[at + 3]); }
      }
      return;
    }
    case 'dither': dither(bitmap, pattern); return;
    // gth-image-edit.c:102-123
    case 'negative': { const data = bitmap.data; for (let at = 0; at < data.length; at += 4) { data[at] = 255 - data[at]; data[at + 1] = 255 - data[at + 1]; data[at + 2] = 255 - data[at + 2]; } }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Censor: hide a rectangle (src/Ext/Editor/Censor.vala).

export const CENSOR_METHODS = ['mosaic', 'blur', 'color'] as const;
export type CensorMethod = typeof CENSOR_METHODS[number];
/**
 * The tile gThumb starts the mosaic with: three quarters of a hundredth of the longer side, fifty at most
 * (Censor.vala:8-9, SpecialEffects/Pixelize.vala:2-4). A picture under 267 pixels starts at 1 or 0, where
 * the mosaic changes nothing until its slider is moved.
 */
export const censorTile = (width: number, height: number): number => Math.max(0, Math.min(50, Math.trunc(Math.max(width, height) * .75 / 100)));
/** The rectangle the selection starts as: the middle half of the picture (ImageSelector.vala:61-74). */
export const centredHalf = (width: number, height: number): Rect =>
  ({ x: Math.round((width - width / 2) / 2), y: Math.round((height - height / 2) / 2), width: Math.max(1, Math.floor(width / 2)), height: Math.max(1, Math.floor(height / 2)) });
export type Colour = [red: number, green: number, blue: number];
/**
 * - mosaic: every tile of `amount` pixels takes the colour of its middle pixel; the tiles are counted from the
 *   picture's corner, not the rectangle's (src/lib/gth-image-edit.c:724-764).
 * - blur: the box blur of `amount` pixels, which takes in what lies around the rectangle (Blur.vala:20).
 * - color: one colour.
 */
export function censor(bitmap: Bitmap, rect: Rect, method: CensorMethod, amount: number, colour: Colour = [0, 0, 0]): void {
  const { width, height, data } = bitmap;
  const x0 = Math.max(0, Math.trunc(rect.x)), y0 = Math.max(0, Math.trunc(rect.y)), x1 = Math.min(width, x0 + Math.trunc(rect.width)), y1 = Math.min(height, y0 + Math.trunc(rect.height));
  if (x1 <= x0 || y1 <= y0) return;
  if (method === 'color') {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const at = (y * width + x) * 4; data[at] = colour[0]; data[at + 1] = colour[1]; data[at + 2] = colour[2]; data[at + 3] = 255; }
    return;
  }
  if (method === 'mosaic') {
    const tile = Math.trunc(amount);
    if (tile <= 1) return;
    const source = new Uint8ClampedArray(data), half = Math.floor(tile / 2);
    for (let y = y0; y < y1; y++) {
      const sy = Math.min(height - 1, Math.floor(y / tile) * tile + half);
      for (let x = x0; x < x1; x++) {
        const from = (sy * width + Math.min(width - 1, Math.floor(x / tile) * tile + half)) * 4, at = (y * width + x) * 4;
        data[at] = source[from]; data[at + 1] = source[from + 1]; data[at + 2] = source[from + 2]; data[at + 3] = source[from + 3];
      }
    }
    return;
  }
  // Three box passes reach three radii far: that much of the surroundings gives the same pixels as blurring the whole picture.
  const radius = Math.max(0, Math.trunc(amount)), reach = radius * 3;
  if (!radius) return;
  const px = Math.max(0, x0 - reach), py = Math.max(0, y0 - reach), part = crop(bitmap, { x: px, y: py, width: Math.min(width, x1 + reach) - px, height: Math.min(height, y1 + reach) - py });
  boxBlur(part, radius);
  for (let y = y0; y < y1; y++) {
    const from = ((y - py) * part.width + (x0 - px)) * 4;
    data.set(part.data.subarray(from, from + (x1 - x0) * 4), (y * width + x0) * 4);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Geometry.

/** Quarter turns to the right (1, 2 or 3) and flips move pixels and change none (src/lib/util.c:167-257). */
export function turn(bitmap: Bitmap, quarters: number): Bitmap {
  const { width, height, data } = bitmap, steps = ((quarters % 4) + 4) % 4;
  if (!steps) return bitmap;
  const out = steps === 2 ? blank(width, height) : blank(height, width), from = new Uint32Array(data.buffer, data.byteOffset, width * height), to = new Uint32Array(out.data.buffer);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = steps === 1 ? x * height + (height - 1 - y) : steps === 2 ? (height - 1 - y) * width + (width - 1 - x) : (width - 1 - x) * height + y;
    to[at] = from[y * width + x];
  }
  return out;
}
export function flip(bitmap: Bitmap, axis: 'horizontal' | 'vertical'): Bitmap {
  const { width, height, data } = bitmap, out = blank(width, height), from = new Uint32Array(data.buffer, data.byteOffset, width * height), to = new Uint32Array(out.data.buffer);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) to[axis === 'horizontal' ? y * width + (width - 1 - x) : (height - 1 - y) * width + x] = from[y * width + x];
  return out;
}
/** The part of the picture inside `rect`, which is cut to the picture (src/lib/gth-image-cut.c:6-30). */
export function crop(bitmap: Bitmap, rect: Rect): Bitmap {
  const x = Math.max(0, Math.min(bitmap.width - 1, Math.trunc(rect.x))), y = Math.max(0, Math.min(bitmap.height - 1, Math.trunc(rect.y)));
  const width = Math.max(1, Math.min(bitmap.width - x, Math.trunc(rect.width))), height = Math.max(1, Math.min(bitmap.height - y, Math.trunc(rect.height)));
  const out = blank(width, height);
  for (let row = 0; row < height; row++) { const from = ((y + row) * bitmap.width + x) * 4; out.data.set(bitmap.data.subarray(from, from + width * 4), row * width * 4); }
  return out;
}

const sinc = (x: number): number => x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
/**
 * Another size. High quality weighs the pixels around each new one by a Lanczos window three wide; otherwise
 * the nearest pixel is taken. One pass along the rows and one along the columns, each rounded to whole
 * bytes, on colours multiplied by their alpha, as there (src/lib/gth-image-resize.c:186-321).
 */
export function resize(bitmap: Bitmap, width: number, height: number, fine = true): Bitmap {
  width = Math.max(1, Math.trunc(width)); height = Math.max(1, Math.trunc(height));
  if (width === bitmap.width && height === bitmap.height) return bitmap;
  const support = fine ? 3 : 0;
  const weigh = (distance: number) => { const x = Math.abs(distance); return fine ? (x < support ? sinc(x / support) * sinc(x) : 0) : 1; };
  /** For every new position along a side of `count` pixels made `target` long: the first old pixel it takes from, and how much of each. */
  const plan = (count: number, target: number): Array<{ start: number; weights: Float32Array }> => {
    const factor = target / count;
    let scale = Math.max(1 / factor, 1), reach = scale * support;
    if (reach < .5) { reach = .5; scale = 1; }
    scale = 1 / scale;
    return Array.from({ length: target }, (_, index) => {
      const middle = (index + .5) / factor, start = Math.max(Math.trunc(middle - reach + .5), 0), stop = Math.max(start + 1, Math.min(Math.trunc(middle + reach + .5), count));
      const weights = new Float32Array(Math.min(stop, count) - Math.min(start, count - 1));
      let sum = 0;
      for (let n = 0; n < weights.length; n++) { weights[n] = weigh(scale * (Math.min(start, count - 1) + n - middle + .5)); sum += weights[n]; }
      if (!sum) { weights.fill(1); sum = weights.length; }
      for (let n = 0; n < weights.length; n++) weights[n] /= sum;
      return { start: Math.min(start, count - 1), weights };
    });
  };
  const along = (from: Uint8ClampedArray, fromWidth: number, lines: number, target: number): Uint8ClampedArray => {
    const to = new Uint8ClampedArray(target * lines * 4), taps = plan(fromWidth, target);
    for (let y = 0; y < lines; y++) for (let x = 0; x < target; x++) {
      const { start, weights } = taps[x];
      let red = 0, green = 0, blue = 0, alpha = 0, at = (y * fromWidth + start) * 4;
      for (let n = 0; n < weights.length; n++, at += 4) { const weight = weights[n]; red += weight * from[at]; green += weight * from[at + 1]; blue += weight * from[at + 2]; alpha += weight * from[at + 3]; }
      const out = (y * target + x) * 4;
      to[out] = byte(red + .5); to[out + 1] = byte(green + .5); to[out + 2] = byte(blue + .5); to[out + 3] = byte(alpha + .5);
    }
    return to;
  };
  const down = (from: Uint8ClampedArray, fromWidth: number, fromHeight: number, target: number): Uint8ClampedArray => {
    const to = new Uint8ClampedArray(fromWidth * target * 4), taps = plan(fromHeight, target), row = new Float32Array(fromWidth * 4), line = fromWidth * 4;
    for (let y = 0; y < target; y++) {
      const { start, weights } = taps[y];
      row.fill(0);
      for (let n = 0; n < weights.length; n++) { const weight = weights[n], base = (start + n) * line; for (let i = 0; i < line; i++) row[i] += weight * from[base + i]; }
      const out = y * line;
      for (let i = 0; i < line; i++) to[out + i] = byte(row[i] + .5);
    }
    return to;
  };
  const plain = opaque(bitmap.data);
  let data = bitmap.data;
  if (!plain) {
    data = new Uint8ClampedArray(bitmap.data);
    for (let at = 0; at < data.length; at += 4) { const alpha = data[at + 3]; if (alpha !== 255) { data[at] = addAlpha(data[at], alpha); data[at + 1] = addAlpha(data[at + 1], alpha); data[at + 2] = addAlpha(data[at + 2], alpha); } }
  }
  // The width first, then the height, as there (gth-image-resize.c:305-310): the bytes rounded in between differ the other way round.
  const done = down(along(data, bitmap.width, bitmap.height, width), width, bitmap.height, height);
  if (!plain) for (let at = 0; at < done.length; at += 4) {
    const alpha = done[at + 3];
    if (alpha && alpha !== 255) { done[at] = Math.min(255, Math.round(done[at] * 255 / alpha)); done[at + 1] = Math.min(255, Math.round(done[at + 1] * 255 / alpha)); done[at + 2] = Math.min(255, Math.round(done[at + 2] * 255 / alpha)); }
  }
  return { width, height, data: done };
}

/**
 * A canvas of another size laid with the picture side by side from the top left corner, not scaled: Resize's
 * Repeated method (src/Ext/Editor/ResizeImage.vala:288-294, src/lib/gth-image-edit.c:10-73).
 */
export function repeat(bitmap: Bitmap, width: number, height: number): Bitmap {
  width = Math.max(1, Math.trunc(width)); height = Math.max(1, Math.trunc(height));
  const out = blank(width, height), from = new Uint32Array(bitmap.data.buffer, bitmap.data.byteOffset, bitmap.width * bitmap.height), to = new Uint32Array(out.data.buffer);
  for (let y = 0; y < height; y++) { const row = (y % bitmap.height) * bitmap.width; for (let x = 0; x < width; x++) to[y * width + x] = from[row + x % bitmap.width]; }
  return out;
}

/**
 * The three colour sliders of the editor this one replaced, each from −1 to 1, with the arithmetic that
 * editor used (fabric's Brightness, Contrast and Saturation filters on a canvas). Only an edit left unsaved
 * by that editor and restored from a snapshot comes through here.
 */
export function formerColours(bitmap: Bitmap, brightness: number, contrast: number, saturation: number): void {
  const data = bitmap.data;
  if (brightness) { const add = Math.round(brightness * 255); for (let at = 0; at < data.length; at += 4) { data[at] += add; data[at + 1] += add; data[at + 2] += add; } }
  if (contrast) {
    const amount = Math.floor(contrast * 255), factor = 259 * (amount + 255) / (255 * (259 - amount));
    for (let at = 0; at < data.length; at += 4) for (let channel = 0; channel < 3; channel++) data[at + channel] = factor * (data[at + channel] - 128) + 128;
  }
  if (saturation) {
    const adjust = -saturation;
    for (let at = 0; at < data.length; at += 4) {
      const r = data[at], g = data[at + 1], b = data[at + 2], most = Math.max(r, g, b);
      data[at] += most !== r ? (most - r) * adjust : 0; data[at + 1] += most !== g ? (most - g) * adjust : 0; data[at + 2] += most !== b ? (most - b) * adjust : 0;
    }
  }
}

export const ROTATE_FRAMES = ['bounding', 'crop', 'original'] as const;
export type RotateFrame = typeof ROTATE_FRAMES[number];
export const ROTATE_FRAME_LABELS: Record<RotateFrame, string> = { original: 'Original Size', bounding: 'Bounding Box', crop: 'Crop Borders' };

/** The size a picture has after a turn by `angle` degrees, before any framing (src/lib/gth-image-rotate.c:375-434). */
function turnedSize(width: number, height: number, angle: number): { width: number; height: number; quarter: number; rest: number } {
  let quarter = 0, rest = angle;
  if (rest >= 90) { quarter = 1; rest -= 90; } else if (rest <= -90) { quarter = 3; rest += 90; }
  const w = quarter ? height : width, h = quarter ? width : height, radians = Math.max(-90, Math.min(90, -rest)) * Math.PI / 180, cos = Math.cos(radians), sin = Math.abs(Math.sin(radians));
  return { width: Math.max(1, Math.round(cos * w + sin * h)), height: Math.max(1, Math.round(sin * w + cos * h)), quarter, rest };
}
/** gThumb folds an angle past a quarter turn back by a half turn before it looks for the borders (ImageRotator.vala:195-200, 228-233). */
const foldedAngle = (angle: number): number => angle < -90 ? angle + 180 : angle > 90 ? angle - 180 : angle;
/**
 * Where the rectangle Crop Borders keeps may sit: it slides along the longer side between `least` and `most`
 * and starts at `middle` (src/Ext/Editor/ImageRotator.vala:187-226, the Position slider).
 */
export function cropBorderRange(width: number, height: number, angle: number): { least: number; most: number; middle: number; sum: number } {
  const radians = Math.abs(foldedAngle(angle)) * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians), w = width - 1, h = height - 1;
  if (w <= 0 || h <= 0) return { least: .5, most: .5, middle: .5, sum: 1 };
  const wide = w > h, long = wide ? w : h, short = wide ? h : w;
  const sum = 1 + ((cos * long - sin * short) * short) / ((sin * long + cos * short) * long);
  const least = short / long * sin * cos + (sum - 1) * cos * cos, most = sum - least;
  return { least, most: most - least < .001 ? least : most, middle: sum / 2, sum };
}
/**
 * The upright rectangle without any background in a picture of `width` × `height` turned by `angle`, in the
 * turned picture's pixels (src/Ext/Editor/ImageRotator.vala:228-275). `position` is the Position slider's value.
 */
export function cropBorders(width: number, height: number, angle: number, position?: number): Rect {
  const degrees = foldedAngle(angle), range = cropBorderRange(width, height, angle);
  const radians = Math.abs(degrees) * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians), w = width - 1, h = height - 1, wide = w > h;
  const share = (value: number) => Math.max(0, Math.min(1, value)), first = position ?? range.middle;
  let p1 = share(first), p2 = share(range.sum - first);
  if (degrees < 0) [p1, p2] = [p2, p1];
  let xx1: number, yy1: number, xx2: number, yy2: number;
  if (wide) { xx1 = p1 * w * cos + h * sin; yy1 = p1 * w * sin; xx2 = (1 - p2) * w * cos; yy2 = (1 - p2) * w * sin + h * cos; }
  else { xx1 = p1 * h * sin; yy1 = (1 - p1) * h * cos; xx2 = (1 - p2) * h * sin + w * cos; yy2 = p2 * h * cos + w * sin; }
  if (degrees < 0) { const across = cos * w + sin * h; xx1 = across - xx1; xx2 = across - xx2; }
  const x = cround(Math.min(xx1, xx2)), y = cround(Math.min(yy1, yy2));
  return { x, y, width: Math.max(1, cround(Math.max(xx1, xx2)) - x + 1), height: Math.max(1, cround(Math.max(yy1, yy2)) - y + 1) };
}
/** What `frame` keeps of the turned picture (ImageRotator.vala:83-110). */
function rotatedFrame(width: number, height: number, angle: number, frame: RotateFrame, position?: number): { turned: { width: number; height: number }; keep: Rect } {
  const turned = turnedSize(width, height, angle);
  if (frame === 'bounding') return { turned, keep: { x: 0, y: 0, width: turned.width, height: turned.height } };
  const fit = (rect: Rect): Rect => {
    const x = Math.max(0, Math.min(turned.width - 1, Math.trunc(rect.x))), y = Math.max(0, Math.min(turned.height - 1, Math.trunc(rect.y)));
    return { x, y, width: Math.max(1, Math.min(turned.width - x, Math.trunc(rect.width))), height: Math.max(1, Math.min(turned.height - y, Math.trunc(rect.height))) };
  };
  if (frame === 'original') return { turned, keep: fit({ x: Math.max(0, (turned.width - width) / 2), y: Math.max(0, (turned.height - height) / 2), width, height }) };
  return { turned, keep: fit(cropBorders(width, height, angle, position)) };
}
/** The rectangle a turn by `angle` keeps, in the turned picture's pixels, and that turned picture's size. */
export const rotatedKeep = (width: number, height: number, angle: number, frame: RotateFrame, position?: number): { turned: { width: number; height: number }; keep: Rect } =>
  angle ? rotatedFrame(width, height, angle, frame, position) : { turned: { width, height }, keep: { x: 0, y: 0, width, height } };
export const rotatedSize = (width: number, height: number, angle: number, frame: RotateFrame, position?: number): { width: number; height: number } => {
  const { keep } = rotatedKeep(width, height, angle, frame, position);
  return { width: keep.width, height: keep.height };
};
const cubic = (t: number): number => t < 1 ? (3 * t * t * t - 5 * t * t + 2) / 2 : t < 2 ? (-t * t * t + 5 * t * t - 8 * t + 4) / 2 : 0;
/**
 * Turn by `angle` degrees, clockwise for a positive one (−180…180), sampling sixteen pixels a point
 * (Catmull-Rom, src/lib/gth-image-rotate.c:232-370). What the turn uncovers is `background`; a picture with
 * transparent parts is laid on it first.
 */
export function rotate(bitmap: Bitmap, angle: number, frame: RotateFrame, background: Colour = [0, 0, 0], position?: number): Bitmap {
  if (!angle) return bitmap;
  const plan = rotatedFrame(bitmap.width, bitmap.height, angle, frame, position), turned = turnedSize(bitmap.width, bitmap.height, angle);
  const source = turned.quarter ? turn(bitmap, turned.quarter) : bitmap, { width, height, data } = source;
  const radians = Math.max(-90, Math.min(90, -turned.rest)) * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const out = blank(plan.keep.width, plan.keep.height), wx = new Float64Array(4), wy = new Float64Array(4);
  // A picture with transparent parts is laid on the background first; an opaque one is read as it is.
  let flat = data;
  if (!opaque(data)) {
    flat = new Uint8ClampedArray(data);
    for (let at = 0; at < flat.length; at += 4) {
      const alpha = flat[at + 3];
      if (alpha !== 255) for (let channel = 0; channel < 3; channel++) flat[at + channel] = byte(addAlpha(background[channel], 255 - alpha) + addAlpha(flat[at + channel], alpha));
    }
  }
  for (let yi = 0; yi < plan.keep.height; yi++) for (let xi = 0; xi < plan.keep.width; xi++) {
    const x = xi + plan.keep.x - plan.turned.width / 2, y = yi + plan.keep.y - plan.turned.height / 2;
    const sx = cos * x - sin * y + width / 2, sy = sin * x + cos * y + height / 2, x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
    const at = (yi * plan.keep.width + xi) * 4;
    out.data[at + 3] = 255;
    if (x0 < -2 || y0 < -2 || x0 > width + 1 || y0 > height + 1) { out.data[at] = background[0]; out.data[at + 1] = background[1]; out.data[at + 2] = background[2]; continue; }
    wx[0] = cubic(1 + fx); wx[1] = cubic(fx); wx[2] = cubic(1 - fx); wx[3] = cubic(2 - fx);
    wy[0] = cubic(1 + fy); wy[1] = cubic(fy); wy[2] = cubic(1 - fy); wy[3] = cubic(2 - fy);
    let red = 0, green = 0, blue = 0;
    for (let j = 0; j < 4; j++) {
      const py = y0 - 1 + j, inside = py >= 0 && py < height;
      for (let i = 0; i < 4; i++) {
        const px = x0 - 1 + i, weight = wx[i] * wy[j];
        if (inside && px >= 0 && px < width) { const from = (py * width + px) * 4; red += weight * flat[from]; green += weight * flat[from + 1]; blue += weight * flat[from + 2]; }
        else { red += weight * background[0]; green += weight * background[1]; blue += weight * background[2]; }
      }
    }
    out.data[at] = byte(red); out.data[at + 1] = byte(green); out.data[at + 2] = byte(blue);
  }
  return out;
}
/** The angle that makes a line drawn from `start` to `end` level or upright (src/Ext/Editor/ImageAlignment.vala:30-55). */
export function alignAngle(start: Point, end: Point, upright: boolean): number {
  const [sx, sy] = start, [ex, ey] = end;
  const radians = upright ? (sx === ex ? 0 : ey > sy ? Math.atan2(ex - sx, ey - sy) : Math.atan2(sx - ex, sy - ey))
    : (sy === ey ? 0 : ex > sx ? -Math.atan2(ey - sy, ex - sx) : -Math.atan2(sy - ey, sx - ex));
  return radians * 180 / Math.PI;
}

// ---------------------------------------------------------------------------------------------------------
// The colour picker's rows (src/Ext/Editor/ColorPicker.vala:86-161).

/** A pixel as the four texts gThumb shows: hex, rgb, rgb in per cent, hsl. Its hue arithmetic is kept, yellow at 61° and all. */
export function colourTexts(red: number, green: number, blue: number, alpha = 255): { hex: string; rgb: string; percent: string; hsl: string } {
  const most = Math.max(red, green, blue), least = Math.min(red, green, blue), light = (most + least) / 2;
  let hue = 0, saturated = 0;
  if (most !== least) {
    saturated = light < 128 ? 255 * (most - least) / (most + least) : 255 * (most - least) / (512 - most - least);
    hue = most === red ? 43 * (green - blue) / (most - least) : most === green ? 85 + 43 * (blue - red) / (most - least) : 171 + 43 * (red - green) / (most - least);
    if (hue < 0) hue += 255;
  }
  const two = (value: number) => value.toString(16).padStart(2, '0'), share = (value: number) => Math.round(value / 255 * 100), opaque = alpha === 255, a = (alpha / 255).toFixed(2);
  const h = Math.round(hue / 255 * 360), s = share(saturated), l = share(light);
  return {
    hex: `#${two(red)}${two(green)}${two(blue)}${opaque ? '' : two(alpha)}`,
    rgb: opaque ? `rgb(${red}, ${green}, ${blue})` : `rgba(${red}, ${green}, ${blue}, ${a})`,
    percent: opaque ? `rgb(${share(red)}%, ${share(green)}%, ${share(blue)}%)` : `rgba(${share(red)}%, ${share(green)}%, ${share(blue)}%, ${a})`,
    hsl: opaque ? `hsl(${h}, ${s}%, ${l}%)` : `hsla(${h}, ${s}%, ${l}%, ${a})`,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Cropping: the proportions and the guides (src/Ext/Editor/AspectRatioGroup.vala:36-85, src/Types.vala:48-55, ImageSelector.vala:750-838).

/** Width over height; 0 is free, 'image' the picture's own, 'screen' the display's. */
export const ASPECT_RATIOS: Array<{ id: string; label: string; ratio: number | 'image' | 'screen' }> = [
  { id: 'free', label: 'Disabled', ratio: 0 }, { id: 'screen', label: 'Screen', ratio: 'screen' }, { id: 'image', label: 'Image', ratio: 'image' }, { id: 'square', label: 'Square', ratio: 1 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 }, { id: '16:10', label: '16:10', ratio: 1.6 }, { id: '21:9', label: '21:9', ratio: 21 / 9 }, { id: '5:4', label: '5:4', ratio: 1.25 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 }, { id: '3:2', label: '3:2', ratio: 1.5 }, { id: 'a4', label: 'A4', ratio: Math.SQRT1_2 },
];
export const CROP_GRIDS = ['none', 'thirds', 'golden', 'center', 'uniform'] as const;
export type CropGrid = typeof CROP_GRIDS[number];
export const CROP_GRID_LABELS: Record<CropGrid, string> = { none: 'None', thirds: 'Rule of Thirds', golden: 'Golden Ratio', center: 'Center Lines', uniform: 'Uniform' };
/** Where a guide's lines cross a side, as shares of it: the strong ones and the faint ones. */
export function gridLines(grid: CropGrid): { strong: number[]; faint: number[] } {
  const golden = (1 + Math.sqrt(5)) / 2, share = golden / (1 + 2 * golden);
  if (grid === 'thirds') return { strong: [1 / 3, 2 / 3], faint: [1, 2, 4, 5, 7, 8].map(k => k / 9) };
  if (grid === 'golden') return { strong: [share, 1 - share], faint: [] };
  if (grid === 'center') return { strong: [.5], faint: [.25, .75] };
  return { strong: [], faint: [] };
}
/**
 * The largest rectangle of `ratio` (0: any) in a picture, in its middle: the selection's Expand
 * (ImageSelector.vala:128-145), whose sides are rounded and not cut down, so 53 × 101 at 16:9 gives 53 × 30.
 */
export function largestCrop(width: number, height: number, ratio: number): Rect {
  return largestSelection({ width, height, ratio, step: 1 }) ?? { x: 0, y: 0, width, height };
}
/** A rectangle dragged from `anchor` to `corner`, kept in the picture and, with a ratio, in that shape. */
export function dragCrop(anchor: Point, corner: Point, width: number, height: number, ratio: number): Rect {
  const cx = Math.max(0, Math.min(width, corner[0])), cy = Math.max(0, Math.min(height, corner[1])), ax = Math.max(0, Math.min(width, anchor[0])), ay = Math.max(0, Math.min(height, anchor[1]));
  let w = Math.abs(cx - ax), h = Math.abs(cy - ay);
  if (ratio > 0) {
    // The shorter of the two wishes wins, so the rectangle never leaves the picture.
    if (w / ratio > h) w = h * ratio; else h = w / ratio;
  }
  const x = cx < ax ? ax - w : ax, y = cy < ay ? ay - h : ay;
  return { x: Math.round(x), y: Math.round(y), width: Math.max(1, Math.floor(w)), height: Math.max(1, Math.floor(h)) };
}

/** The sizes Resize offers beside the screen's (src/Ext/Editor/ResizeImage.vala:95-97). */
export const RESIZE_PRESETS: Array<{ label: string; width: number; height: number }> = [
  { label: '4K', width: 3840, height: 2160 }, { label: '1080p', width: 1920, height: 1080 }, { label: '720p', width: 1280, height: 720 },
];
/**
 * The size of a picture of `ratio` (width over height) that fits a box, the way a preset is applied
 * (ResizeImage.vala:199-211). The ratio and both products are single precision there, which cuts some sizes
 * a pixel short: a picture of 50 × 144 fits 1280 × 720 as 249 × 720.
 */
export function fitInside(ratio: number, boxWidth: number, boxHeight: number): { width: number; height: number } {
  const single = Math.fround(ratio);
  let height = boxHeight, width = Math.trunc(Math.fround(single * boxHeight));
  if (width > boxWidth) { width = boxWidth; height = Math.trunc(Math.fround(boxWidth / single)); }
  return { width: Math.max(1, width), height: Math.max(1, height) };
}
