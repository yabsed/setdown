import { expect, test } from 'vitest';
import { applyOps, initialRecipe, ImageHistory, readRecipe, recipeKey, recipeSize, validRecipe, withOp, type ImageOp, type ImageRecipe } from './image-recipe';
import type { Bitmap } from './image-ops';

const turnRight: ImageOp = { kind: 'turn', quarters: 1 };
/** A bitmap whose every pixel names its own place: red is the column, green the row. */
const numbered = (width: number, height: number): Bitmap => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([x, y, 0, 255], (y * width + x) * 4);
  return { width, height, data };
};
const at = (bitmap: Bitmap, x: number, y: number) => [...bitmap.data.subarray((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 2)];

test('the steps run in the order they were taken, and the size follows them', () => {
  const recipe: ImageRecipe = { ...initialRecipe('png'), ops: [turnRight, { kind: 'crop', x: 10, y: 20, width: 30, height: 50 }, { kind: 'resize', width: 15, height: 25, fine: true, repeat: false }] };
  expect(recipeSize(recipe, 800, 400)).toEqual({ width: 15, height: 25 });
  // A crop is in the pixels the picture has after the turn before it: 400 × 800, so one 500 high does not fit a picture turned back.
  expect(recipeSize({ ops: [{ kind: 'crop', x: 0, y: 0, width: 400, height: 500 }] }, 800, 400)).toBeNull();
  expect(recipeSize({ ops: [turnRight, { kind: 'crop', x: 0, y: 0, width: 400, height: 500 }] }, 800, 400)).toEqual({ width: 400, height: 500 });
  // Four quarter turns bring every pixel back; a flip twice does too.
  const picture = numbered(5, 3);
  const round = applyOps({ ...picture, data: new Uint8ClampedArray(picture.data) }, [turnRight, turnRight, turnRight, turnRight, { kind: 'flip', axis: 'horizontal' }, { kind: 'flip', axis: 'horizontal' }]);
  expect([...round.data]).toEqual([...picture.data]);
  // One turn to the right: the left column becomes the top row, read from the bottom up.
  const turned = applyOps({ ...picture, data: new Uint8ClampedArray(picture.data) }, [turnRight]);
  expect([turned.width, turned.height]).toEqual([3, 5]);
  expect(at(turned, 2, 0)).toEqual([0, 0]); expect(at(turned, 0, 0)).toEqual([0, 2]); expect(at(turned, 2, 4)).toEqual([4, 0]);
  // A crop after the turn takes the turned picture's pixels.
  const cut = applyOps({ ...picture, data: new Uint8ClampedArray(picture.data) }, [turnRight, { kind: 'crop', x: 1, y: 1, width: 2, height: 2 }]);
  expect(at(cut, 0, 0)).toEqual(at(turned, 1, 1));
});
test('history includes color edits, returns to saved content and acknowledges only the captured save', () => {
  const initial = initialRecipe('png'), h = new ImageHistory(initial);
  h.commit(withOp(h.current, turnRight)); const first = h.current;
  h.commit(withOp(h.current, turnRight)); expect(h.current.ops).toHaveLength(2);
  h.undo(); expect(h.current.ops).toHaveLength(1); h.redo(); expect(h.current.ops).toHaveLength(2);
  h.saved(first); expect(h.dirty).toBe(true); h.undo(); expect(h.dirty).toBe(false);
  h.commit(withOp(h.current, { kind: 'brightness', method: 'linear', amount: -20 })); expect(h.dirty).toBe(true); expect(h.canRedo).toBe(false);
  h.undo(); expect(h.dirty).toBe(false); h.undo(); expect(h.current).toEqual(initial); expect(h.dirty).toBe(true);
  // Revert to Saved is a step to what was saved: clean again, and Undo brings back what it replaced.
  expect(h.revert()).toBe(true); expect(h.current).toEqual(first); expect(h.dirty).toBe(false);
  expect(h.revert()).toBe(false);
  h.undo(); expect(h.current).toEqual(initial); expect(h.dirty).toBe(true);
  // The format is part of what is saved; the quality only where the format has one.
  expect(recipeKey({ ...initial, format: 'jpeg' })).not.toBe(recipeKey(initial));
  expect(recipeKey({ ...initial, quality: .5 })).toBe(recipeKey(initial));
  expect(recipeKey({ ...initial, format: 'jpeg', quality: .5 })).not.toBe(recipeKey({ ...initial, format: 'jpeg', quality: .6 }));
});
test('rejects invalid geometry, excessive allocations and non-finite adjustments', () => {
  const r = initialRecipe('png'); expect(validRecipe(r, 800, 400)).toBe(true);
  const bad: ImageOp[] = [
    { kind: 'resize', width: 0, height: 10, fine: true, repeat: false }, { kind: 'resize', width: 8192, height: 8192, fine: true, repeat: false },
    { kind: 'saturation', method: 'brightness', amount: NaN }, { kind: 'turn', quarters: 1.5 as 1 }, { kind: 'crop', x: 1, y: 0, width: 800, height: 400 },
    { kind: 'crop', x: 0, y: 0, width: 10.5, height: 10 }, { kind: 'brightness', method: 'gamma', amount: 3 }, { kind: 'contrast', method: 'balanced', amount: -1 },
    { kind: 'censor', x: 700, y: 0, width: 200, height: 10, method: 'mosaic', amount: 5, colour: [0, 0, 0] }, { kind: 'effect', name: 'sepia' as 'vintage', amount: .5, pattern: 'ordered' },
    // A bounding box that outgrows the largest side an edit may have.
    { kind: 'rotate', angle: 45, frame: 'bounding', background: [0, 0, 0], position: null }, { kind: 'rotate', angle: 200, frame: 'bounding', background: [0, 0, 0], position: null },
    { kind: 'unknown' } as unknown as ImageOp,
  ];
  for (const op of bad) expect(validRecipe({ ...r, ops: [op] }, op.kind === 'rotate' && op.angle === 45 ? 8000 : 800, op.kind === 'rotate' && op.angle === 45 ? 3000 : 400), JSON.stringify(op)).toBe(false);
  expect(validRecipe({ ...r, ops: [{ kind: 'rotate', angle: 45, frame: 'bounding', background: [0, 0, 0], position: null }] }, 800, 400)).toBe(true);
  for (const broken of [{ ...r, format: 'gif' }, { ...r, quality: 0 }, { ...r, ops: 'turn' }, { ...r, ops: Array.from({ length: 600 }, () => turnRight) }, null, 'recipe']) expect(validRecipe(broken, 800, 400)).toBe(false);
});
test('an edit left unsaved by the editor before this one is read as the same steps', () => {
  const old = { turns: 1, flipX: true, flipY: false, crop: { x: 100, y: 200, width: 200, height: 300 }, width: 100, height: 150, brightness: .1, contrast: 0, saturation: -.2, format: 'jpeg', quality: .92 };
  expect(readRecipe(old, 800, 400)).toEqual({ format: 'jpeg', quality: .92, ops: [
    { kind: 'turn', quarters: 1 }, { kind: 'flip', axis: 'horizontal' }, { kind: 'crop', x: 100, y: 200, width: 200, height: 300 },
    { kind: 'resize', width: 100, height: 150, fine: true, repeat: false }, { kind: 'former-colours', brightness: .1, contrast: 0, saturation: -.2 }] });
  // Untouched in that editor: no steps at all.
  expect(readRecipe({ turns: 0, flipX: false, flipY: false, crop: { x: 0, y: 0, width: 800, height: 400 }, width: 800, height: 400, brightness: 0, contrast: 0, saturation: 0, format: 'png', quality: .92 }, 800, 400))
    .toEqual({ ops: [], format: 'png', quality: .92 });
  const now = withOp(initialRecipe('webp'), turnRight);
  expect(readRecipe(now, 800, 400)).toBe(now);
  expect(readRecipe({ ...old, crop: { ...old.crop, width: 5000 } }, 800, 400)).toBeNull();
  expect(readRecipe({ turns: 7 }, 800, 400)).toBeNull();
});
