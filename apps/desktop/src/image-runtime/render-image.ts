import type { Bitmap } from '../core/image/image-ops';
import { applyOps, type ImageFormat, type ImageRecipe } from '../core/image/image-recipe';

/**
 * Pixels in and out of the browser's canvas, for the editor's preview and for the hidden window that
 * saves. The work between is plain arithmetic on the bytes (core/image/image-ops), so a preview and a
 * saved file cannot differ by a graphics driver, a texture limit or the display's scale.
 */
function surface(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw Error('This picture is too large to edit here.');
  return { canvas, context };
}
/** The pixels of a decoded picture, at its own size or drawn down to `width` × `height`. */
export function readBitmap(source: CanvasImageSource & { width: number; height: number }, width = source.width, height = source.height): Bitmap {
  const { canvas, context } = surface(width, height);
  try {
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, width, height);
    return { width, height, data: context.getImageData(0, 0, width, height).data };
  } finally { canvas.width = canvas.height = 0; }
}
/** Pixels as a file of `format`. JPEG has no transparency: what shows through is white. */
export async function encodeBitmap(bitmap: Bitmap, format: ImageFormat, quality: number): Promise<Blob> {
  const { canvas, context } = surface(bitmap.width, bitmap.height);
  try {
    context.putImageData(new ImageData(bitmap.data as Uint8ClampedArray<ArrayBuffer>, bitmap.width, bitmap.height), 0, 0);
    if (format === 'jpeg') { context.globalCompositeOperation = 'destination-over'; context.fillStyle = '#ffffff'; context.fillRect(0, 0, bitmap.width, bitmap.height); }
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, `image/${format}`, format === 'png' ? undefined : quality));
    if (!blob || blob.type !== `image/${format}`) throw Error('This image format could not be encoded.');
    return blob;
  } finally { canvas.width = canvas.height = 0; }
}
/** The whole edit at full size: what Save writes. */
export async function renderImage(source: ImageBitmap, recipe: ImageRecipe): Promise<Blob> {
  return encodeBitmap(applyOps(readBitmap(source), recipe.ops), recipe.format, recipe.quality);
}
/** A square of `edge` pixels cut from the middle of a picture and drawn small: what the tools' method buttons show (gThumb's 140 pixel sample, AdjustContrast.vala:139-141, 173). */
export function sampleBitmap(bitmap: Bitmap, edge: number): Bitmap {
  const side = Math.min(bitmap.width, bitmap.height), from = surface(bitmap.width, bitmap.height), size = Math.min(edge, side);
  try {
    from.context.putImageData(new ImageData(bitmap.data as Uint8ClampedArray<ArrayBuffer>, bitmap.width, bitmap.height), 0, 0);
    const to = surface(size, size);
    try {
      to.context.imageSmoothingQuality = 'high';
      to.context.drawImage(from.canvas, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
      return { width: size, height: size, data: to.context.getImageData(0, 0, size, size).data };
    } finally { to.canvas.width = to.canvas.height = 0; }
  } finally { from.canvas.width = from.canvas.height = 0; }
}
