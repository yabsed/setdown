import EditWorker from './image-edit.worker?worker';
import type { EditReply, EditRequest } from './image-edit.worker';
import { imageSessions, type ImageSession } from './image-edit-sessions';
import {
  ASPECT_RATIOS, EFFECTS, EFFECT_DEFAULTS, ROTATE_FRAMES, centredHalf, censorTile, cloneBitmap, colourTexts, cropBorderRange, fitInside, rotatedKeep, alignAngle,
  type Bitmap, type BrightnessMethod, type CensorMethod, type Colour, type ContrastMethod, type CropGrid, type DitherPattern, type Effect, type GrayMethod, type Rect, type RotateFrame,
} from '../../core/image/image-ops';
import { applyOp, defaultQuality, opSize, recipeKey, recipeSize, withOp, type ImageFormat, type ImageOp, type ImageRecipe, type ImageSize } from '../../core/image/image-recipe';
import {
  centredSelection, initialSelection, largestSelection, moveSelection, resizeSelection, selectionAreaAt, shapedSelection, startedSelection, typedSelection, wholeSelection,
  type SelectionArea, type SelectionRules,
} from '../../core/image/image-selection';
import { readBitmap, sampleBitmap } from '../../image-runtime/render-image';
import { errorReason } from '../../core/ui/error-reason';

/**
 * gThumb's edit palette (vendor/gthumb/data/ui/editor-palette.ui): the tools by the names and in the groups it
 * has them, each with its page of options. `save-as` is the page that stands in for its format dialog.
 */
export const TOOL_GROUPS = [
  { title: 'Colors', tools: ['contrast', 'brightness', 'saturation', 'colors', 'grayscale', 'sharpen', 'effects', 'censor', 'picker'] },
  { title: 'Format', tools: ['resize', 'crop', 'rotate'] },
] as const;
export const TOOL_TITLES = {
  contrast: 'Contrast', brightness: 'Brightness', saturation: 'Saturation', colors: 'Colors', grayscale: 'Grayscale', sharpen: 'Focus',
  effects: 'Special Effects', censor: 'Censor', picker: 'Color Picker', resize: 'Resize', crop: 'Crop', rotate: 'Rotate', 'save-as': 'Save As',
} as const;
export type ToolName = keyof typeof TOOL_TITLES;
/** gThumb's keys for the tools, with Alt (vendor/gthumb/src/Ext/Shortcuts/Shortcuts.vala, IMAGE_EDITOR context); the colour picker is a plain P. */
export const TOOL_KEYS: Record<string, ToolName> = { KeyA: 'contrast', KeyB: 'brightness', KeyT: 'saturation', KeyC: 'colors', KeyG: 'grayscale', KeyF: 'sharpen', KeyE: 'effects', KeyS: 'resize', KeyP: 'crop', KeyR: 'rotate' };

/** The methods a tool shows as small pictures, in gThumb's order, and where each slider starts. */
export const CONTRAST_CHOICES: Array<{ id: ContrastMethod; label: string }> = [{ id: 'balanced', label: 'Balanced' }, { id: 'curves', label: 'Curves' }, { id: 'linear', label: 'Linear' }, { id: 'equalize', label: 'Equalize' }];
export const BRIGHTNESS_CHOICES: Array<{ id: BrightnessMethod; label: string }> = [{ id: 'gamma', label: 'Gamma' }, { id: 'curves', label: 'Curves' }, { id: 'linear', label: 'Linear' }];
export const GRAY_CHOICES: Array<{ id: GrayMethod; label: string }> = [{ id: 'brightness', label: 'Brightness' }, { id: 'lightness', label: 'Lightness' }, { id: 'average', label: 'Average' }];
export const CENSOR_CHOICES: Array<{ id: CensorMethod; label: string }> = [{ id: 'mosaic', label: 'Mosaic' }, { id: 'blur', label: 'Blur' }, { id: 'color', label: 'Color' }];
const CONTRAST_DEFAULTS = { balanced: 5, curves: 30, linear: 10, equalize: 0 };
const BRIGHTNESS_DEFAULTS = { gamma: 1.2, curves: 20, linear: 20 };
const SHARPEN_DEFAULTS = { amount: .5, radius: 2, threshold: 0 };
const BLUR_DEFAULT = .4, BLUR_MOST = 40, MOSAIC_MOST = 50, SAMPLE = 140;
/** Saturation opens a little raised: gThumb's DEFAULT_VALUE of −0.1 is +10 on its slider (AdjustSaturation.vala:43, 146); Reset goes to 0 (29-34). */
const SATURATION_DEFAULT = 10;
/**
 * The mosaic's tile after Reset (SpecialEffects/Pixelize.vala DEFAULT_AMOUNT). gThumb's own Reset hands that
 * 5 to a setter that takes a share of the slider, and is left with a tile of 250 pixels beside a slider at
 * its end (Pixelize.vala:10-20); the 5 it names is used here.
 */
const MOSAIC_RESET = 5;
const ratioOf = (id: string, size: ImageSize, custom: string): number => {
  if (id === 'other') { const value = Number.parseFloat(custom); return Number.isFinite(value) && value > 0 ? value : 0; }
  const entry = ASPECT_RATIOS.find(item => item.id === id)?.ratio ?? 0;
  return entry === 'image' ? size.width / size.height : entry === 'screen' ? window.screen.width / window.screen.height : entry;
};

/**
 * What gThumb keeps from one use of a tool to the next (vendor/gthumb/data/schemas/org.gnome.gthumb.gschema.xml:
 * the size and background of Rotate, the typed shape of Crop). Everything else starts afresh each time.
 */
const KEPT = 'setdown:image-editor';
type Kept = { frame: RotateFrame; background: Colour; ratio: string };
function kept(): Kept {
  let value: Partial<Kept> = {};
  try { value = JSON.parse(localStorage.getItem(KEPT) ?? '{}') ?? {}; } catch { /* Storage is optional. */ }
  const colour = Array.isArray(value.background) && value.background.length === 3 && value.background.every(part => Number.isInteger(part) && part >= 0 && part <= 255);
  return { frame: ROTATE_FRAMES.find(item => item === value.frame) ?? 'bounding', background: colour ? value.background as Colour : [0, 0, 0], ratio: typeof value.ratio === 'string' ? value.ratio.slice(0, 16) : '' };
}
function keep(patch: Partial<Kept>): void { try { localStorage.setItem(KEPT, JSON.stringify({ ...kept(), ...patch })); } catch { /* Storage is optional. */ } }

type Job = { bitmap: Bitmap; ops: ImageOp[]; scale: number; done(bitmap: Bitmap | null, error?: string): void };

/**
 * One picture being edited: the session's recipe, the tool that is open and its settings, and the reduced
 * pixels the preview shows. The surface draws what this holds and sends it the pointer and the keys.
 */
export class ImageEditor {
  recipe = $state.raw<ImageRecipe>({ ops: [], format: 'png', quality: 1 });
  revision = $state(0);
  error = $state('');
  rendering = $state(false);
  ready = $state(false);
  tool = $state<ToolName | null>(null);
  page = $state<'main' | 'options' | 'align'>('main');
  /** The small pictures of a tool's methods, by method. */
  thumbs = $state.raw<Record<string, Bitmap>>({});
  /** Counts up when the canvas got other pixels. */
  drawn = $state(0);
  /** The preview's pixels for one of the picture's: under one while the picture is edited on a reduced copy. */
  baseScale = $state(1);
  /** The width of the pixels the canvas holds. */
  drawnWidth = $state(0);

  contrast = $state({ method: 'balanced' as ContrastMethod | null, amounts: { ...CONTRAST_DEFAULTS } });
  brightness = $state({ method: 'gamma' as BrightnessMethod | null, amounts: { ...BRIGHTNESS_DEFAULTS } });
  saturation = $state({ amount: SATURATION_DEFAULT, method: 'brightness' as GrayMethod, preview: true });
  colors = $state({ red: 0, green: 0, blue: 0, value: 0, preview: true });
  grayscale = $state({ method: 'brightness' as GrayMethod | null });
  sharpen = $state({ ...SHARPEN_DEFAULTS, preview: true });
  effects = $state({ name: null as Effect | null, amounts: Object.fromEntries(EFFECTS.map(name => [name, EFFECT_DEFAULTS[name] ?? 0])) as Record<Effect, number>, pattern: 'ordered' as DitherPattern });
  censor = $state({ method: 'mosaic' as CensorMethod | null, mosaic: 5, blur: BLUR_DEFAULT, colour: [0, 0, 0] as Colour });
  /** The rectangle Crop and Censor draw on the picture, in its pixels. */
  selection = $state<Rect>({ x: 0, y: 0, width: 1, height: 1 });
  hovered = $state<SelectionArea | null>(null);
  crop = $state({ ratio: 'free', rotated: false, custom: '', step: 1, grid: 'thirds' as CropGrid });
  resize = $state({ width: 1, height: 1, ratio: 'image', rotated: false, custom: '', fine: true, repeat: false });
  rotate = $state({ angle: 0, frame: 'bounding' as RotateFrame, position: null as number | null, background: [0, 0, 0] as Colour, upright: true, line: null as null | { start: [number, number]; end: [number, number] } });
  picker = $state({ x: 1, y: 1, colour: null as null | [number, number, number, number] });
  saveAs = $state({ format: 'png' as ImageFormat, quality: 85 });

  /** The size of the picture as edited so far. */
  readonly size = $derived.by<ImageSize>(() => recipeSize(this.recipe, this.session.source.width, this.session.source.height) ?? { width: this.session.source.width, height: this.session.source.height });
  readonly dirty = $derived.by(() => { this.revision; return this.session.history.dirty; });
  readonly canUndo = $derived.by(() => { this.revision; return this.session.history.canUndo; });
  readonly canRedo = $derived.by(() => { this.revision; return this.session.history.canRedo; });
  readonly busy = $derived.by(() => { this.revision; return this.session.busy; });
  /** What Apply would add to the recipe; null when the open tool changes nothing. */
  readonly pending = $derived.by(() => this.pendingOp());
  /** False when the step would leave what can be edited (too large a picture, for one). */
  readonly applicable = $derived(!this.pending || !!opSize(this.pending, this.size));
  /** The size of the picture the canvas holds: the edited size once its pixels have arrived. */
  drawnSize = $state.raw<ImageSize>({ width: 1, height: 1 });
  /**
   * The angle the picture is drawn at while Rotate is open. The Align page shows it unturned, since the line
   * drawn there gives the whole angle, not an addition to it (ImageAlignment.vala, RotateImage.vala:59-64).
   */
  readonly turn = $derived(this.tool === 'rotate' && this.page !== 'align' ? this.rotate.angle : 0);
  /** The size the stage shows: the tool's result where the tool changes it. */
  readonly shownSize = $derived.by<ImageSize>(() => {
    if (this.tool === 'resize') return { width: Math.max(1, this.resize.width), height: Math.max(1, this.resize.height) };
    if (this.tool === 'rotate') return rotatedKeep(this.size.width, this.size.height, this.turn, 'bounding').turned;
    return this.drawnSize;
  });
  /** What Rotate keeps of the turned picture, in the turned picture's pixels. */
  readonly kept = $derived(rotatedKeep(this.size.width, this.size.height, this.rotate.angle, this.rotate.frame, this.rotate.position ?? undefined).keep);
  readonly cropRange = $derived(cropBorderRange(this.size.width, this.size.height, this.rotate.angle));
  readonly cropRatio = $derived.by(() => { const ratio = ratioOf(this.crop.ratio, this.size, this.crop.custom); return ratio > 0 && this.crop.rotated ? 1 / ratio : ratio; });
  readonly resizeRatio = $derived.by(() => { const ratio = ratioOf(this.resize.ratio, this.size, this.resize.custom); return ratio > 0 && this.resize.rotated ? 1 / ratio : ratio; });
  readonly cropRules = $derived<SelectionRules>({ width: this.size.width, height: this.size.height, ratio: this.cropRatio, step: Math.max(1, this.crop.step) });
  readonly maskRules = $derived<SelectionRules>({ width: this.size.width, height: this.size.height, ratio: 0, step: 1 });
  readonly selecting = $derived(this.tool === 'crop' || this.tool === 'censor');
  readonly pickedTexts = $derived(this.picker.colour ? colourTexts(...this.picker.colour) : null);

  private worker: Worker | undefined;
  private running: Job | undefined;
  private waiting: { base?: Job; preview?: Job } = {};
  private nextId = 0;
  private source: Bitmap | undefined;
  /** The picture as edited so far, at the preview's size, and results of shorter lists kept for undo (gThumb keeps three whole pictures, ImageHistory.vala). */
  private base: Bitmap | undefined;
  private cache = new Map<string, Bitmap>();
  private canvas: HTMLCanvasElement | undefined;
  private shown: Bitmap | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dead = false;
  private unsubscribe: () => void;
  private drag: { area: SelectionArea; x: number; y: number; start: Rect } | undefined;

  constructor(readonly tabId: string, readonly session: ImageSession) {
    this.recipe = session.history.current;
    this.unsubscribe = imageSessions.subscribe(() => this.sync());
    void createImageBitmap(new Blob([new Uint8Array(session.source.preview)])).then(bitmap => {
      try { if (!this.dead) { this.source = readBitmap(bitmap); this.rebase(); } } finally { bitmap.close(); }
    }).catch(cause => { this.error = errorReason(cause); });
  }
  dispose(): void {
    this.dead = true; this.unsubscribe(); clearTimeout(this.timer); this.worker?.terminate(); this.worker = undefined;
    this.cache.clear(); this.base = this.source = this.shown = undefined;
  }
  /** How many of its pixels a bitmap has for one of the picture's, when it holds the picture as `ops` leave it. */
  private scaleOf(bitmap: Bitmap, ops: readonly ImageOp[]): number {
    const size = recipeSize({ ops: [...ops] }, this.session.source.width, this.session.source.height);
    return size ? bitmap.width / size.width : 1;
  }

  // -------------------------------------------------------------------------------------------------------
  // The recipe.

  private sync(): void {
    this.revision++; this.error = this.session.error ? errorReason(this.session.error) : '';
    // Notifications also come for other tabs and for saves; only another recipe is another picture.
    if (this.recipe === this.session.history.current) return;
    this.recipe = this.session.history.current;
    this.rebase();
  }
  private commit(next: ImageRecipe): boolean {
    try { imageSessions.edit(this.tabId, structuredClone(next)); this.error = ''; return true; }
    catch (cause) { this.error = errorReason(cause); return false; }
  }
  undo(): void { if (!this.tool) imageSessions.undo(this.tabId); }
  redo(): void { if (!this.tool) imageSessions.redo(this.tabId); }
  /** F4, gThumb's Revert to Saved: the picture as the file has it. */
  revert(): void { if (!this.tool) imageSessions.revert(this.tabId); }
  /** The Transform row: at once, with no page (editor-palette.ui, viewer.rotate-left and its neighbours). */
  transform(kind: 'left' | 'right' | 'horizontal' | 'vertical'): void {
    if (this.tool) return;
    this.commit(withOp(this.recipe, kind === 'left' ? { kind: 'turn', quarters: 3 } : kind === 'right' ? { kind: 'turn', quarters: 1 } : { kind: 'flip', axis: kind }));
  }
  save(): void { void imageSessions.saveFromToolbar(this.tabId, false); }

  // -------------------------------------------------------------------------------------------------------
  // The preview.

  attach(canvas: HTMLCanvasElement): () => void {
    this.canvas = canvas;
    if (this.shown) this.draw(this.shown);
    return () => { if (this.canvas === canvas) this.canvas = undefined; };
  }
  private draw(bitmap: Bitmap): void {
    this.shown = bitmap;
    const canvas = this.canvas;
    if (!canvas) return;
    if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) { canvas.width = bitmap.width; canvas.height = bitmap.height; }
    canvas.getContext('2d')!.putImageData(new ImageData(bitmap.data as Uint8ClampedArray<ArrayBuffer>, bitmap.width, bitmap.height), 0, 0);
    this.ready = true; this.drawn++; this.drawnWidth = bitmap.width;
  }
  private post(kind: 'base' | 'preview', bitmap: Bitmap, ops: ImageOp[], scale: number): Promise<Bitmap | null> {
    return new Promise((resolve, reject) => {
      // A newer request of the same kind replaces one that has not started: only the latest state is worth computing.
      this.waiting[kind]?.done(null);
      this.waiting[kind] = { bitmap, ops, scale, done: (result, error) => error ? reject(Error(error)) : resolve(result) };
      this.pump();
    });
  }
  private pump(): void {
    if (this.running || this.dead) return;
    const kind = this.waiting.base ? 'base' : this.waiting.preview ? 'preview' : null;
    if (!kind) return;
    const job = this.waiting[kind]!; this.waiting[kind] = undefined; this.running = job;
    if (!this.worker) {
      this.worker = new EditWorker();
      this.worker.onmessage = (event: MessageEvent<EditReply>) => {
        const done = this.running; this.running = undefined;
        done?.done(event.data.bitmap ?? null, event.data.error);
        this.pump();
      };
      this.worker.onerror = event => { const done = this.running; this.running = undefined; done?.done(null, event.message || 'The picture could not be processed.'); this.pump(); };
    }
    const request: EditRequest = { id: ++this.nextId, bitmap: job.bitmap, ops: $state.snapshot(job.ops) as ImageOp[], scale: job.scale };
    this.worker.postMessage(request);
  }
  /** Brings the preview's pixels to the recipe, from the longest list already computed. */
  private rebase(): void {
    if (!this.source || this.dead) return;
    const ops = this.recipe.ops, key = JSON.stringify(ops), cached = this.cache.get(key);
    if (cached) { this.setBase(key, cached); return; }
    let from = this.source, done = 0;
    for (let count = ops.length - 1; count > 0; count--) {
      const shorter = this.cache.get(JSON.stringify(ops.slice(0, count)));
      if (shorter) { from = shorter; done = count; break; }
    }
    this.rendering = true;
    void this.post('base', from, ops.slice(done), this.scaleOf(from, ops.slice(0, done))).then(bitmap => {
      if (!bitmap || this.dead) return;
      // The full-size picture may have arrived while the reduced one was being made: it is the better of the two.
      const held = this.cache.get(key), best = held && held.width > bitmap.width ? held : bitmap;
      if (JSON.stringify(this.recipe.ops) !== key) { this.cache.set(key, best); this.trim(); return; }
      this.setBase(key, best);
    }).catch(cause => { this.error = errorReason(cause); this.rendering = false; });
  }
  private setBase(key: string, bitmap: Bitmap): void {
    this.cache.delete(key); this.cache.set(key, bitmap); this.trim();
    this.base = bitmap; this.rendering = false; this.drawnSize = this.size; this.baseScale = Math.min(1, bitmap.width / this.size.width);
    if (this.tool) this.refresh(true); else this.draw(bitmap);
  }
  /**
   * The picture as these steps leave it, at its full size, takes the reduced one's place. A large picture is
   * edited on a reduced copy; once a crop or a new size has made it small, the copy has fewer pixels than the
   * picture, and the tools would be judged on a blur.
   */
  promote(ops: readonly ImageOp[], bitmap: Bitmap): void {
    if (this.dead) return;
    const key = JSON.stringify(ops);
    if (JSON.stringify(this.recipe.ops) === key && !this.rendering) this.setBase(key, bitmap);
    else { this.cache.delete(key); this.cache.set(key, bitmap); this.trim(); }
  }
  private trim(): void { while (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value!); }
  /**
   * The preview follows a change after gThumb's fifty milliseconds (src/Ext/Editor/ImageTool.vala UPDATE_DELAY).
   * There each change starts the wait again; here the wait runs once, so a slider that keeps moving keeps showing.
   */
  queuePreview(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.refresh(); }, 50);
  }
  private refresh(thumbs = false): void {
    const base = this.base;
    if (!base || this.dead) return;
    if (thumbs) this.makeThumbs();
    const op = this.previewOp();
    if (!op) { this.draw(base); return; }
    void this.post('preview', base, [op], this.baseScale).then(bitmap => { if (bitmap && !this.dead && this.base === base && this.tool) this.draw(bitmap); })
      .catch(cause => { this.error = errorReason(cause); });
  }
  /** What the canvas shows beyond the committed picture. Tools that move or frame the picture are drawn by the surface instead. */
  private previewOp(): ImageOp | null {
    const op = this.pending;
    if (!op) return null;
    if (op.kind === 'crop' || op.kind === 'rotate') return null;
    if (op.kind === 'resize') return op.repeat ? op : null;
    if ((op.kind === 'saturation' && !this.saturation.preview) || (op.kind === 'colors' && !this.colors.preview) || (op.kind === 'sharpen' && !this.sharpen.preview)) return null;
    return op;
  }
  private makeThumbs(): void {
    const base = this.base, tool = this.tool;
    if (!base || !tool) { this.thumbs = {}; return; }
    const candidates: Array<[string, ImageOp]> =
      tool === 'contrast' ? CONTRAST_CHOICES.map(({ id }) => [id, { kind: 'contrast', method: id, amount: CONTRAST_DEFAULTS[id] }])
      : tool === 'brightness' ? BRIGHTNESS_CHOICES.map(({ id }) => [id, { kind: 'brightness', method: id, amount: BRIGHTNESS_DEFAULTS[id] }])
      : tool === 'grayscale' ? GRAY_CHOICES.map(({ id }) => [id, { kind: 'grayscale', method: id }])
      : tool === 'effects' ? EFFECTS.map(name => [name, { kind: 'effect', name, amount: EFFECT_DEFAULTS[name] ?? 0, pattern: 'ordered' }])
      // The small pictures of Censor use fixed strengths (Pixelize.vala PREVIEW_AMOUNT, Blur.vala PREVIEW_RADIUS).
      : tool === 'censor' ? CENSOR_CHOICES.map(({ id }) => [id, { kind: 'censor', x: 0, y: 0, width: SAMPLE, height: SAMPLE, method: id, amount: id === 'mosaic' ? 8 : 3, colour: [...this.censor.colour] as Colour }])
      : [];
    if (!candidates.length) { this.thumbs = {}; return; }
    try {
      const sample = sampleBitmap(base, SAMPLE), next: Record<string, Bitmap> = {};
      for (const [id, op] of candidates) {
        const sized = op.kind === 'censor' ? { ...op, width: sample.width, height: sample.height } : op;
        next[id] = applyOp(cloneBitmap(sample), sized, op.kind === 'effect' ? .5 : 1);
      }
      this.thumbs = next;
    } catch (cause) { this.error = errorReason(cause); }
  }

  // -------------------------------------------------------------------------------------------------------
  // The tools.

  open(tool: ToolName): void {
    // A tool works on the picture as edited so far: not before its pixels are there.
    if (this.tool || !this.base || this.rendering) return;
    const size = this.size;
    this.page = 'main'; this.hovered = null; this.error = '';
    if (tool === 'contrast') this.contrast = { method: 'balanced', amounts: { ...CONTRAST_DEFAULTS } };
    else if (tool === 'brightness') this.brightness = { method: 'gamma', amounts: { ...BRIGHTNESS_DEFAULTS } };
    else if (tool === 'saturation') this.saturation = { amount: SATURATION_DEFAULT, method: 'brightness', preview: true };
    else if (tool === 'colors') this.colors = { red: 0, green: 0, blue: 0, value: 0, preview: true };
    else if (tool === 'grayscale') this.grayscale = { method: 'brightness' };
    else if (tool === 'sharpen') this.sharpen = { ...SHARPEN_DEFAULTS, preview: true };
    else if (tool === 'effects') this.effects = { name: null, amounts: Object.fromEntries(EFFECTS.map(name => [name, EFFECT_DEFAULTS[name] ?? 0])) as Record<Effect, number>, pattern: 'ordered' };
    else if (tool === 'censor') { this.censor = { method: 'mosaic', mosaic: censorTile(size.width, size.height), blur: BLUR_DEFAULT, colour: this.censor.colour }; this.selection = centredHalf(size.width, size.height); }
    else if (tool === 'crop') { this.crop = { ratio: 'free', rotated: false, custom: kept().ratio, step: 1, grid: 'thirds' }; this.selection = initialSelection(size.width, size.height); }
    else if (tool === 'resize') this.resize = { ...this.resize, width: size.width, height: size.height, ratio: 'image', rotated: false, fine: true, repeat: false };
    else if (tool === 'rotate') { const { frame, background } = kept(); this.rotate = { angle: 0, frame, background, position: null, line: null, upright: true }; }
    else if (tool === 'picker') { this.picker = { x: 1, y: 1, colour: null }; this.pick(0, 0); }
    else if (tool === 'save-as') this.saveAs = { format: this.recipe.format, quality: Math.round(this.recipe.quality * 100) };
    this.tool = tool;
    this.refresh(true);
  }
  /** Leaves the tool without applying it. From a tool's second page it goes back to the first. */
  back(): void {
    if (this.page !== 'main') { this.page = 'main'; this.rotate.line = null; return; }
    this.close();
  }
  private close(): void {
    this.leave();
    clearTimeout(this.timer); this.timer = undefined;
    this.waiting.preview?.done(null); this.waiting.preview = undefined;
    this.tool = null; this.page = 'main'; this.thumbs = {}; this.hovered = null; this.drag = undefined;
    if (this.base) this.draw(this.base);
  }
  /** The checkmark: the tool's step joins the recipe (editor.ui apply_button). */
  apply(): void {
    if (!this.tool || this.tool === 'picker' || this.tool === 'save-as') return;
    const op = this.pending;
    if (!op) { this.close(); return; }
    if (this.commit(withOp(this.recipe, $state.snapshot(op) as ImageOp))) { this.leave(); this.tool = null; this.page = 'main'; this.thumbs = {}; this.hovered = null; }
  }
  /** A tool is left, applied or not: what it keeps for the next time is written down (RotateImage.vala:105-106, Crop.vala:128). */
  private leave(): void {
    if (this.tool === 'rotate') keep({ frame: this.rotate.frame, background: [...this.rotate.background] as Colour });
    else if (this.tool === 'crop') keep({ ratio: this.crop.custom });
  }
  private pendingOp(): ImageOp | null {
    const size = this.size;
    switch (this.tool) {
      case 'contrast': { const method = this.contrast.method; return method ? { kind: 'contrast', method, amount: this.contrast.amounts[method] } : null; }
      case 'brightness': { const method = this.brightness.method; return method ? { kind: 'brightness', method, amount: this.brightness.amounts[method] } : null; }
      case 'saturation': return this.saturation.amount ? { kind: 'saturation', method: this.saturation.method, amount: this.saturation.amount } : null;
      case 'colors': { const { red, green, blue, value } = this.colors; return red || green || blue || value ? { kind: 'colors', red, green, blue, value } : null; }
      case 'grayscale': return this.grayscale.method ? { kind: 'grayscale', method: this.grayscale.method } : null;
      case 'sharpen': return this.sharpen.amount ? { kind: 'sharpen', amount: this.sharpen.amount, radius: Math.round(this.sharpen.radius), threshold: this.sharpen.threshold } : null;
      case 'effects': { const name = this.effects.name; return name ? { kind: 'effect', name, amount: this.effects.amounts[name], pattern: this.effects.pattern } : null; }
      case 'censor': {
        const method = this.censor.method;
        if (!method) return null;
        const amount = method === 'mosaic' ? Math.trunc(this.censor.mosaic) : method === 'blur' ? Math.round(this.censor.blur * BLUR_MOST) : 0;
        return { kind: 'censor', ...wholeSelection(this.selection, size), method, amount, colour: [...this.censor.colour] as Colour };
      }
      case 'crop': { const rect = wholeSelection(this.selection, size); return rect.width === size.width && rect.height === size.height ? null : { kind: 'crop', ...rect }; }
      case 'resize': {
        const width = Math.trunc(this.resize.width), height = Math.trunc(this.resize.height);
        return width === size.width && height === size.height ? null : { kind: 'resize', width, height, fine: this.resize.fine, repeat: this.resize.repeat };
      }
      case 'rotate': return this.rotate.angle ? { kind: 'rotate', angle: this.rotate.angle, frame: this.rotate.frame, background: [...this.rotate.background] as Colour, position: this.rotate.frame === 'crop' ? this.rotate.position : null } : null;
      default: return null;
    }
  }

  /** A method picture pressed: it becomes the tool's method; pressed again, the tool has none (FilterGrid.vala:84-92). */
  choose(id: string): void {
    if (this.tool === 'contrast') this.contrast.method = this.contrast.method === id ? null : id as ContrastMethod;
    else if (this.tool === 'brightness') this.brightness.method = this.brightness.method === id ? null : id as BrightnessMethod;
    else if (this.tool === 'grayscale') this.grayscale.method = this.grayscale.method === id ? null : id as GrayMethod;
    else if (this.tool === 'effects') this.effects.name = this.effects.name === id ? null : id as Effect;
    else if (this.tool === 'censor') this.censor.method = this.censor.method === id ? null : id as CensorMethod;
    this.queuePreview();
  }
  get chosen(): string | null {
    return this.tool === 'contrast' ? this.contrast.method : this.tool === 'brightness' ? this.brightness.method : this.tool === 'grayscale' ? this.grayscale.method
      : this.tool === 'effects' ? this.effects.name : this.tool === 'censor' ? this.censor.method : null;
  }
  /** The slider under the method pictures: its range, where it stands, and the step, for the method chosen. Null when the method has none. */
  get amount(): { least: number; most: number; step: number; value: number; digits: number; marks?: number[] } | null {
    if (this.tool === 'contrast') {
      const method = this.contrast.method;
      if (!method || method === 'equalize') return null;
      const value = this.contrast.amounts[method];
      return method === 'balanced' ? { least: 0, most: 30, step: 1, value, digits: 0, marks: [5, 15, 25] } : method === 'linear' ? { least: -50, most: 50, step: 1, value, digits: 0 } : { least: -100, most: 100, step: 1, value, digits: 0 };
    }
    if (this.tool === 'brightness') {
      const method = this.brightness.method;
      if (!method) return null;
      const value = this.brightness.amounts[method];
      return method === 'gamma' ? { least: 0, most: 2, step: .1, value, digits: 2 } : method === 'linear' ? { least: -50, most: 50, step: 1, value, digits: 0 } : { least: -100, most: 100, step: 1, value, digits: 0 };
    }
    if (this.tool === 'effects') {
      const name = this.effects.name;
      return name && EFFECT_DEFAULTS[name] !== null ? { least: 0, most: 100, step: 1, value: Math.round(this.effects.amounts[name] * 100), digits: 0 } : null;
    }
    if (this.tool === 'censor') {
      const method = this.censor.method;
      return method === 'mosaic' ? { least: 0, most: 100, step: 1, value: Math.round(this.censor.mosaic / MOSAIC_MOST * 100), digits: 0 }
        : method === 'blur' ? { least: 0, most: 100, step: 1, value: Math.round(this.censor.blur * 100), digits: 0 } : null;
    }
    return null;
  }
  setAmount(value: number): void {
    if (!Number.isFinite(value)) return;
    if (this.tool === 'contrast' && this.contrast.method) this.contrast.amounts[this.contrast.method] = value;
    else if (this.tool === 'brightness' && this.brightness.method) this.brightness.amounts[this.brightness.method] = value;
    else if (this.tool === 'effects' && this.effects.name) this.effects.amounts[this.effects.name] = value / 100;
    else if (this.tool === 'censor' && this.censor.method === 'mosaic') this.censor.mosaic = value / 100 * MOSAIC_MOST;
    else if (this.tool === 'censor' && this.censor.method === 'blur') this.censor.blur = value / 100;
    this.queuePreview();
  }
  /** Reset: the slider of the method chosen goes back to where the tool opened it. */
  resetAmount(): void {
    if (this.tool === 'contrast' && this.contrast.method) this.contrast.amounts[this.contrast.method] = CONTRAST_DEFAULTS[this.contrast.method];
    else if (this.tool === 'brightness' && this.brightness.method) this.brightness.amounts[this.brightness.method] = BRIGHTNESS_DEFAULTS[this.brightness.method];
    else if (this.tool === 'effects' && this.effects.name) this.effects.amounts[this.effects.name] = EFFECT_DEFAULTS[this.effects.name] ?? 0;
    else if (this.tool === 'censor' && this.censor.method === 'mosaic') this.censor.mosaic = MOSAIC_RESET;
    else if (this.tool === 'censor' && this.censor.method === 'blur') this.censor.blur = BLUR_DEFAULT;
    else if (this.tool === 'saturation') this.saturation.amount = 0;
    else if (this.tool === 'colors') Object.assign(this.colors, { red: 0, green: 0, blue: 0, value: 0 });
    else if (this.tool === 'sharpen') Object.assign(this.sharpen, SHARPEN_DEFAULTS);
    else if (this.tool === 'rotate') { this.rotate.angle = 0; this.rotate.position = null; }
    else if (this.tool === 'resize') { Object.assign(this.resize, { ratio: 'image', rotated: false, width: this.size.width, height: this.size.height }); }
    this.queuePreview();
  }

  // Crop and Censor: the rectangle.
  private get rules(): SelectionRules { return this.tool === 'crop' ? this.cropRules : this.maskRules; }
  /** A press at a point of the picture (in its pixels); `box` is the rectangle and `at` the point on the screen. */
  pressSelection(x: number, y: number, at: { x: number; y: number }, box: Rect, screenPixel: number): void {
    const area = selectionAreaAt(at.x, at.y, box);
    if (area) { this.drag = { area, x: at.x, y: at.y, start: { ...this.selection } }; return; }
    // Outside the rectangle a new one starts under the pointer and is dragged by its far corner.
    const started = startedSelection(x, y, screenPixel, this.rules);
    if (!started) return;
    this.selection = started; this.drag = { area: 'bottom-right', x: at.x, y: at.y, start: { ...started } };
    this.queuePreview();
  }
  dragSelection(at: { x: number; y: number }, screenPixel: number): void {
    const drag = this.drag;
    if (!drag) return;
    let dx = Math.round((at.x - drag.x) * screenPixel), dy = Math.round((at.y - drag.y) * screenPixel);
    if (drag.area === 'inner') this.selection = moveSelection(drag.start, dx, dy, this.rules);
    else {
      if (drag.area.includes('left')) dx = -dx;
      if (drag.area.includes('top')) dy = -dy;
      const next = resizeSelection(drag.start, dx, dy, drag.area, this.rules);
      if (next) this.selection = next;
    }
    this.queuePreview();
  }
  releaseSelection(): void { this.drag = undefined; }
  get dragging(): boolean { return !!this.drag; }
  hoverSelection(at: { x: number; y: number } | null, box: Rect): void { if (!this.drag) this.hovered = at ? selectionAreaAt(at.x, at.y, box) : null; }
  typeSelection(field: 'x' | 'y' | 'width' | 'height', value: number): void { this.selection = typedSelection(this.selection, field, value, this.rules); this.queuePreview(); }
  expandSelection(): void { const next = largestSelection(this.rules); if (next) this.selection = next; this.queuePreview(); }
  centreSelection(): void { this.selection = centredSelection(this.selection, this.rules); this.queuePreview(); }
  /** Another shape for the crop: the rectangle takes it where it stands (Crop.vala update_ratio). */
  setCropRatio(id: string, rotated = this.crop.rotated): void {
    const swap = rotated !== this.crop.rotated;
    this.crop.ratio = id; this.crop.rotated = id === 'free' ? false : rotated;
    this.selection = shapedSelection(this.selection, this.cropRules, swap);
  }
  setCropStep(step: number): void { if (Number.isFinite(step)) this.crop.step = Math.max(1, Math.min(1000, Math.trunc(step))); }

  // Resize.
  private get fixedRatio(): number { return this.resize.repeat ? 0 : this.resizeRatio; }
  setResize(field: 'width' | 'height', value: number): void {
    if (!Number.isFinite(value)) return;
    const next = Math.max(1, Math.min(10000, Math.trunc(value))), ratio = this.fixedRatio;
    if (field === 'width') { this.resize.width = next; if (ratio) this.resize.height = Math.max(1, Math.trunc(next / ratio)); }
    else { this.resize.height = next; if (ratio) this.resize.width = Math.max(1, Math.trunc(ratio * next)); }
    this.queuePreview();
  }
  get resizePercent(): number { return this.resize.width / this.size.width * 100; }
  setResizePercent(percent: number): void {
    if (!Number.isFinite(percent)) return;
    const share = Math.max(5, percent) / 100;
    this.resize.width = Math.max(1, Math.trunc(share * this.size.width)); this.resize.height = Math.max(1, Math.trunc(share * this.size.height));
    this.queuePreview();
  }
  /** One of the sizes offered: the picture is fitted inside it, in the shape chosen (ResizeImage.vala:199-211). */
  resizeInto(width: number, height: number): void {
    const ratio = this.fixedRatio, fitted = ratio ? fitInside(ratio, width, height) : { width, height };
    this.resize.width = fitted.width; this.resize.height = fitted.height;
    this.queuePreview();
  }
  setResizeRatio(id: string, rotated = this.resize.rotated): void {
    this.resize.ratio = id; this.resize.rotated = id === 'free' ? false : rotated;
    const ratio = this.fixedRatio;
    if (ratio) this.resize.height = Math.max(1, Math.trunc(this.resize.width / ratio));
    this.queuePreview();
  }
  setRepeat(repeat: boolean): void { this.resize.repeat = repeat; if (!repeat) this.resizeInto(this.resize.width, this.resize.height); else this.queuePreview(); }

  // Rotate.
  setAngle(degrees: number): void {
    if (!Number.isFinite(degrees)) return;
    let angle = degrees;
    while (angle > 180) angle -= 360;
    while (angle < -180) angle += 360;
    this.rotate.angle = Math.round(angle * 10) / 10; this.rotate.position = null;
  }
  /** The line drawn on the Align page made level or upright (RotateImage.vala:49-54). */
  align(): void {
    const line = this.rotate.line;
    if (line) this.setAngle(alignAngle(line.start, line.end, this.rotate.upright));
    this.rotate.line = null; this.page = 'main';
  }

  // The colour picker.
  /** The colour of one pixel, counted from the picture's top left corner. */
  pick(x: number, y: number): void {
    const base = this.base, size = this.size;
    if (!base) return;
    const px = Math.max(0, Math.min(size.width - 1, Math.trunc(x))), py = Math.max(0, Math.min(size.height - 1, Math.trunc(y)));
    const at = (Math.min(base.height - 1, Math.trunc(py * base.height / size.height)) * base.width + Math.min(base.width - 1, Math.trunc(px * base.width / size.width))) * 4;
    this.picker = { x: px + 1, y: py + 1, colour: [base.data[at], base.data[at + 1], base.data[at + 2], base.data[at + 3]] };
  }

  // Save As: the format and its quality, then the file's name.
  setFormat(format: ImageFormat): void { this.saveAs = { format, quality: Math.round((format === this.recipe.format ? this.recipe.quality : defaultQuality(format)) * 100) }; }
  saveCopy(): void {
    const { format, quality } = this.saveAs, next = { ...this.recipe, format, quality: format === 'png' ? this.recipe.quality : Math.max(10, Math.min(100, quality)) / 100 };
    if (recipeKey(next) !== recipeKey(this.recipe) && !this.commit(next)) return;
    this.close();
    void imageSessions.saveFromToolbar(this.tabId, true);
  }
}
