/**
 * The rows of the options popover, from Cine (vendor/cine/src/options.blp, options.py:221-416): what each changes,
 * its range and step, and the value that means "untouched". Zoom is not here: the tab's own zoom does that.
 */
export type NumberOption = { kind: 'number'; id: string; label: string; property: string; min: number; max: number; step: number; initial: number; digits: number };
export const NUMBER_OPTIONS: readonly NumberOption[] = [
  { kind: 'number', id: 'contrast', label: 'Contrast', property: 'contrast', min: -100, max: 100, step: 1, initial: 0, digits: 0 },
  { kind: 'number', id: 'brightness', label: 'Brightness', property: 'brightness', min: -100, max: 100, step: 1, initial: 0, digits: 0 },
  { kind: 'number', id: 'gamma', label: 'Gamma', property: 'gamma', min: -100, max: 100, step: 1, initial: 0, digits: 0 },
  { kind: 'number', id: 'saturation', label: 'Saturation', property: 'saturation', min: -100, max: 100, step: 1, initial: 0, digits: 0 },
  { kind: 'number', id: 'hue', label: 'Hue', property: 'hue', min: -100, max: 100, step: 1, initial: 0, digits: 0 },
  { kind: 'number', id: 'sub-delay', label: 'Subtitle Delay', property: 'sub-delay', min: -999.9, max: 999.9, step: .1, initial: 0, digits: 1 },
  { kind: 'number', id: 'audio-delay', label: 'Audio Delay', property: 'audio-delay', min: -999.9, max: 999.9, step: .1, initial: 0, digits: 1 },
  { kind: 'number', id: 'speed', label: 'Playback Speed', property: 'speed', min: .25, max: 10, step: .25, initial: 1, digits: 2 },
];
/** Rows the <video> element can honour too. */
export const ELEMENT_OPTIONS: ReadonlySet<string> = new Set(['sub-delay', 'speed']);

/** A stepped value: clamped, and rounded to the row's digits so that ten steps of 0.1 give 1.0. */
export function stepOption(option: NumberOption, value: number, direction: -1 | 1): number {
  const next = Math.min(option.max, Math.max(option.min, value + direction * option.step));
  return Number(next.toFixed(Math.max(option.digits, 2)));
}
export function optionText(option: NumberOption, value: number): string {
  const text = value.toFixed(option.digits);
  // A value that rounds to nothing has no sign.
  return Number(text) === 0 ? (0).toFixed(option.digits) : text;
}

/** Cine's shapes for Aspect Ratio and Crop (options.py:28-40). */
export const ASPECTS: readonly { label: string; ratio: number | null }[] = [
  { label: 'Original', ratio: null }, { label: '16:9', ratio: 16 / 9 }, { label: '4:3', ratio: 4 / 3 }, { label: '1:1', ratio: 1 },
  { label: '16:10', ratio: 16 / 10 }, { label: '2.00:1', ratio: 2 }, { label: '2.21:1', ratio: 2.21 }, { label: '2.35:1', ratio: 2.35 },
  { label: '2.39:1', ratio: 2.39 }, { label: '5:4', ratio: 5 / 4 },
];
/**
 * The value of mpv's `video-aspect-override` for a shape. The file's own shape is `-1`, mpv's default. Cine sends
 * `no` there (options.py:225), which mpv reads as "square pixels" and which is wrong for anamorphic video.
 */
export const aspectOverride = (ratio: number | null): string => ratio === null ? '-1' : String(ratio);
/** The shape of ASPECTS that an observed `video-aspect-override` value stands for, or null for the file's own. */
export function aspectOf(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  if (!(number > 0)) return null;
  return ASPECTS.find(aspect => aspect.ratio !== null && Math.abs(aspect.ratio - number) < .005)?.ratio ?? number;
}
/**
 * The middle part of the picture that has the wanted shape, as mpv's `video-crop` takes it (`WxH+X+Y`), or '' for none.
 * Cine computes the same rectangle from the decoded size (options.py:300-330).
 */
export function cropFor(ratio: number | null, width: number, height: number): string {
  if (ratio === null || !(width > 0) || !(height > 0)) return '';
  const current = width / height;
  let w = width, h = height;
  // Chroma is stored at half size in most video, so the side that is cut gets an even length; the other keeps the
  // picture's own. The rectangle stays in the middle: where an odd offset matters mpv moves it to a whole sample itself.
  const even = (value: number) => value - value % 2;
  if (current > ratio) w = even(Math.round(height * ratio)); else h = even(Math.round(width / ratio));
  // A picture that has the shape already, to within a pixel of rounding, is left whole.
  if (w < 2 || h < 2 || (width - w < 2 && height - h < 2)) return '';
  return `${w}x${h}+${Math.floor((width - w) / 2)}+${Math.floor((height - h) / 2)}`;
}
/** A quarter turn from `current` degrees, kept within 0 to 359 as mpv's `video-rotate` wants it. */
export const rotated = (current: number, direction: -1 | 1): number => (((Math.round(current / 90) * 90 + direction * 90) % 360) + 360) % 360;
