import {
  brightness, censor, colors, contrast, crop, effect, flip, formerColours, grayscale, repeat, resize, rotate, rotatedSize, saturation, sharpen, turn,
  BRIGHTNESS_METHODS, CENSOR_METHODS, CONTRAST_METHODS, DITHER_PATTERNS, EFFECTS, GRAY_METHODS, ROTATE_FRAMES,
  type Bitmap, type BrightnessMethod, type CensorMethod, type Colour, type ContrastMethod, type DitherPattern, type Effect, type GrayMethod, type RotateFrame,
} from './image-ops';

/**
 * An edit is the list of what was done to the picture, in the order it was done, as in gThumb, where every
 * tool is applied to the result of the one before (vendor/gthumb/src/Ext/Editor). The list is small and
 * says everything: the preview runs it on a reduced copy, saving runs it on the original, and undo drops
 * its last entry. Positions and sizes are in the pixels the picture has at that point of the list;
 * display scale never enters.
 */
export type ImageFormat = 'png' | 'jpeg' | 'webp';
export type ImageOp =
  | { kind: 'turn'; quarters: 1 | 2 | 3 }
  | { kind: 'flip'; axis: 'horizontal' | 'vertical' }
  | { kind: 'crop'; x: number; y: number; width: number; height: number }
  | { kind: 'resize'; width: number; height: number; fine: boolean; repeat: boolean }
  | { kind: 'rotate'; angle: number; frame: RotateFrame; background: Colour; position: number | null }
  | { kind: 'contrast'; method: ContrastMethod; amount: number }
  | { kind: 'brightness'; method: BrightnessMethod; amount: number }
  | { kind: 'saturation'; method: GrayMethod; amount: number }
  | { kind: 'colors'; red: number; green: number; blue: number; value: number }
  | { kind: 'grayscale'; method: GrayMethod }
  | { kind: 'sharpen'; amount: number; radius: number; threshold: number }
  | { kind: 'effect'; name: Effect; amount: number; pattern: DitherPattern }
  | { kind: 'censor'; x: number; y: number; width: number; height: number; method: CensorMethod; amount: number; colour: Colour }
  /** The colour sliders of the editor before this one; only a restored snapshot holds it. */
  | { kind: 'former-colours'; brightness: number; contrast: number; saturation: number };
export type ImageRecipe = { ops: ImageOp[]; format: ImageFormat; quality: number };
export type ImageSize = { width: number; height: number };

export const MAX_EDIT_PIXELS = 24_000_000;
export const MAX_EDIT_EDGE = 8192;
/** More steps than anyone takes by hand; a list from outside is not run without an end. */
export const MAX_EDIT_OPS = 512;
const FORMATS: readonly ImageFormat[] = ['png', 'jpeg', 'webp'];
/** gThumb's savers start at these (vendor/gthumb/data/schemas/org.gnome.gthumb.savers.gschema.xml: JPEG 85, WebP 75). */
export const defaultQuality = (format: ImageFormat): number => format === 'jpeg' ? .85 : format === 'webp' ? .75 : 1;
export function initialRecipe(format: ImageFormat): ImageRecipe { return { ops: [], format, quality: defaultQuality(format) }; }
export const withOp = (recipe: ImageRecipe, op: ImageOp): ImageRecipe => ({ ...recipe, ops: [...recipe.ops, op] });

const whole = (value: unknown, least: number, most: number): value is number => Number.isInteger(value) && (value as number) >= least && (value as number) <= most;
const within = (value: unknown, least: number, most: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= least && value <= most;
const colour = (value: unknown): value is Colour => Array.isArray(value) && value.length === 3 && value.every(part => whole(part, 0, 255));
const fits = (size: ImageSize): boolean => whole(size.width, 1, MAX_EDIT_EDGE) && whole(size.height, 1, MAX_EDIT_EDGE) && size.width * size.height <= MAX_EDIT_PIXELS;
const inside = (rect: { x: unknown; y: unknown; width: unknown; height: unknown }, size: ImageSize): boolean =>
  whole(rect.x, 0, size.width - 1) && whole(rect.y, 0, size.height - 1) && whole(rect.width, 1, size.width - rect.x) && whole(rect.height, 1, size.height - rect.y);

/** The least and most of each method's slider (vendor/gthumb/src/Ext/Editor/AdjustContrast.vala:27-59, AdjustBrightness.vala:17-42). Equalize has none. */
export const AMOUNTS: { contrast: Record<ContrastMethod, [number, number]>; brightness: Record<BrightnessMethod, [number, number]> } = {
  contrast: { balanced: [0, 30], curves: [-100, 100], linear: [-50, 50], equalize: [0, 0] },
  brightness: { gamma: [0, 2], curves: [-100, 100], linear: [-50, 50] },
};

/**
 * The size a picture of `size` has after `op`, or null when the step is not one this editor can run on it:
 * a field of the wrong kind or out of its tool's range, a rectangle outside the picture, a result too large.
 * The ranges are the tools' own (their sliders in gThumb), a little wider where a preset may exceed a slider.
 */
export function opSize(op: ImageOp, size: ImageSize): ImageSize | null {
  if (!op || typeof op !== 'object') return null;
  switch (op.kind) {
    case 'turn': return [1, 2, 3].includes(op.quarters) ? (op.quarters === 2 ? size : { width: size.height, height: size.width }) : null;
    case 'flip': return op.axis === 'horizontal' || op.axis === 'vertical' ? size : null;
    case 'crop': return inside(op, size) ? { width: op.width, height: op.height } : null;
    case 'resize': { const next = { width: op.width, height: op.height }; return fits(next) && typeof op.fine === 'boolean' && typeof op.repeat === 'boolean' ? next : null; }
    case 'rotate': {
      if (!within(op.angle, -180, 180) || !ROTATE_FRAMES.includes(op.frame) || !colour(op.background) || !(op.position === null || within(op.position, 0, 2))) return null;
      const next = rotatedSize(size.width, size.height, op.angle, op.frame, op.position ?? undefined);
      return fits(next) ? next : null;
    }
    case 'contrast': return CONTRAST_METHODS.includes(op.method) && within(op.amount, ...AMOUNTS.contrast[op.method]) ? size : null;
    case 'brightness': return BRIGHTNESS_METHODS.includes(op.method) && within(op.amount, ...AMOUNTS.brightness[op.method]) ? size : null;
    case 'saturation': return GRAY_METHODS.includes(op.method) && within(op.amount, -100, 100) ? size : null;
    case 'colors': return [op.red, op.green, op.blue, op.value].every(part => within(part, -100, 100)) ? size : null;
    case 'grayscale': return GRAY_METHODS.includes(op.method) ? size : null;
    case 'sharpen': return within(op.amount, 0, 3) && within(op.radius, 0, 10) && within(op.threshold, 0, 255) ? size : null;
    case 'effect': return EFFECTS.includes(op.name) && within(op.amount, 0, 1) && DITHER_PATTERNS.includes(op.pattern) ? size : null;
    case 'censor': return inside(op, size) && CENSOR_METHODS.includes(op.method) && within(op.amount, 0, 50) && colour(op.colour) ? size : null;
    case 'former-colours': return [op.brightness, op.contrast, op.saturation].every(part => within(part, -1, 1)) ? size : null;
    default: return null;
  }
}
/** The size of the picture a recipe makes from one of `width` × `height`; null when a step cannot be run. */
export function recipeSize(recipe: Pick<ImageRecipe, 'ops'>, width: number, height: number): ImageSize | null {
  let size: ImageSize | null = { width, height };
  for (const op of recipe.ops) { size = opSize(op, size); if (!size) return null; }
  return size;
}
export function validRecipe(value: unknown, sourceWidth: number, sourceHeight: number): value is ImageRecipe {
  if (!value || typeof value !== 'object') return false;
  const recipe = value as ImageRecipe;
  return Array.isArray(recipe.ops) && recipe.ops.length <= MAX_EDIT_OPS && FORMATS.includes(recipe.format) && within(recipe.quality, .1, 1)
    && !!recipeSize(recipe, sourceWidth, sourceHeight);
}
export function recipeKey(recipe: ImageRecipe): string {
  return JSON.stringify([recipe.ops, recipe.format, recipe.format === 'png' ? null : recipe.quality]);
}

/**
 * One step on pixels. `scale` is how many of this bitmap's pixels stand for one of the picture's: 1 when
 * saving, less on the editor's reduced preview, where positions and distances shrink with it.
 * Colour steps change the bitmap they are given; steps that change the size return another.
 */
export function applyOp(bitmap: Bitmap, op: ImageOp, scale = 1): Bitmap {
  const length = (value: number) => scale === 1 ? value : Math.max(1, Math.round(value * scale));
  const rect = (r: { x: number; y: number; width: number; height: number }) => scale === 1 ? r
    : { x: Math.min(bitmap.width - 1, Math.round(r.x * scale)), y: Math.min(bitmap.height - 1, Math.round(r.y * scale)), width: length(r.width), height: length(r.height) };
  switch (op.kind) {
    case 'turn': return turn(bitmap, op.quarters);
    case 'flip': return flip(bitmap, op.axis);
    case 'crop': return crop(bitmap, rect(op));
    case 'resize': return op.repeat ? repeat(bitmap, length(op.width), length(op.height)) : resize(bitmap, length(op.width), length(op.height), op.fine);
    case 'rotate': return rotate(bitmap, op.angle, op.frame, op.background, op.position ?? undefined);
    case 'contrast': contrast(bitmap, op.method, op.amount); return bitmap;
    case 'brightness': brightness(bitmap, op.method, op.amount); return bitmap;
    case 'saturation': saturation(bitmap, op.method, op.amount); return bitmap;
    case 'colors': colors(bitmap, op.red, op.green, op.blue, op.value); return bitmap;
    case 'grayscale': grayscale(bitmap, op.method); return bitmap;
    case 'sharpen': sharpen(bitmap, op.amount, op.radius ? length(op.radius) : 0, op.threshold); return bitmap;
    case 'effect': effect(bitmap, op.name, op.amount, op.pattern, scale); return bitmap;
    case 'censor': censor(bitmap, rect(op), op.method, op.method === 'color' || op.amount <= 1 ? op.amount : Math.max(2, length(op.amount)), op.colour); return bitmap;
    case 'former-colours': formerColours(bitmap, op.brightness, op.contrast, op.saturation); return bitmap;
  }
}
/** Every step of a list in turn. The bitmap given is used up: colour steps write into it. */
export function applyOps(bitmap: Bitmap, ops: readonly ImageOp[], scale = 1): Bitmap {
  let current = bitmap;
  for (const op of ops) current = applyOp(current, op, scale);
  return current;
}

/**
 * A recipe as a snapshot holds it. Snapshots written by the editor before this one describe an edit by fixed
 * fields (quarter turns, flips, a crop, a size, three colour sliders, applied in that order); they become the
 * same steps here, so an unsaved edit from then opens as it was. Anything else unreadable is null.
 */
export function readRecipe(value: unknown, sourceWidth: number, sourceHeight: number): ImageRecipe | null {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray((value as ImageRecipe).ops)) return validRecipe(value, sourceWidth, sourceHeight) ? value : null;
  const old = value as { turns?: number; flipX?: boolean; flipY?: boolean; crop?: { x: number; y: number; width: number; height: number }; width?: number; height?: number;
    brightness?: number; contrast?: number; saturation?: number; format?: ImageFormat; quality?: number };
  if (!old.crop || !FORMATS.includes(old.format as ImageFormat) || ![0, 1, 2, 3].includes(old.turns as number)) return null;
  const ops: ImageOp[] = [], turned = old.turns! % 2 ? { width: sourceHeight, height: sourceWidth } : { width: sourceWidth, height: sourceHeight };
  if (old.turns) ops.push({ kind: 'turn', quarters: old.turns as 1 | 2 | 3 });
  if (old.flipX) ops.push({ kind: 'flip', axis: 'horizontal' });
  if (old.flipY) ops.push({ kind: 'flip', axis: 'vertical' });
  const { x, y, width, height } = old.crop;
  if (x !== 0 || y !== 0 || width !== turned.width || height !== turned.height) ops.push({ kind: 'crop', x, y, width, height });
  if (old.width !== width || old.height !== height) ops.push({ kind: 'resize', width: old.width!, height: old.height!, fine: true, repeat: false });
  if (old.brightness || old.contrast || old.saturation) ops.push({ kind: 'former-colours', brightness: old.brightness ?? 0, contrast: old.contrast ?? 0, saturation: old.saturation ?? 0 });
  const recipe = { ops, format: old.format!, quality: old.quality ?? defaultQuality(old.format!) };
  return validRecipe(recipe, sourceWidth, sourceHeight) ? recipe : null;
}

/** Small immutable recipes only; saved is a content checkpoint, not a history index. */
export class ImageHistory {
  private past: ImageRecipe[] = [];
  private future: ImageRecipe[] = [];
  private checkpoint: string;
  private kept: ImageRecipe;
  current: ImageRecipe;
  constructor(initial: ImageRecipe) { this.current = structuredClone(initial); this.kept = structuredClone(initial); this.checkpoint = recipeKey(initial); }
  get dirty() { return recipeKey(this.current) !== this.checkpoint; }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  commit(recipe: ImageRecipe): boolean {
    if (recipeKey(recipe) === recipeKey(this.current)) return false;
    this.past.push(this.current); if (this.past.length > 100) this.past.shift();
    this.current = structuredClone(recipe); this.future = []; return true;
  }
  undo() { const r = this.past.pop(); if (r) { this.future.push(this.current); this.current = r; } return !!r; }
  redo() { const r = this.future.pop(); if (r) { this.past.push(this.current); this.current = r; } return !!r; }
  saved(recipe: ImageRecipe) { this.checkpoint = recipeKey(recipe); this.kept = structuredClone(recipe); }
  /**
   * Back to what was last saved (gThumb's Revert to Saved, src/Ext/Image/ImageHistory.vala:75-79). gThumb
   * forgets the history with it; here the return is one more step, so Undo brings the edits back.
   */
  revert(): boolean { return this.commit(this.kept); }
}
