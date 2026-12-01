import sharp from 'sharp';
import type { Orientation } from '../../core/image/image-orientation';

/** The picture viewer may hand over pixels it decoded itself; they are bounded like any other clipboard picture. */
export const MAX_CLIPBOARD_PNG_BYTES = 256 * 1024 * 1024;
export const isPng = (bytes: Uint8Array): boolean => bytes.length > 8
  && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => bytes[index] === value);

/**
 * The picture as the viewer shows it, as a PNG for the clipboard: the file's own orientation tag
 * applied, then the view's mirror and rotation. sharp mirrors before it rotates whatever the call
 * order, which is the order an Orientation means. An animation gives its first frame.
 * Null: sharp does not decode this file (BMP, ICO, some AVIF), and the viewer supplies the pixels.
 */
export async function clipboardPng(bytes: Uint8Array, orientation: Orientation): Promise<Uint8Array | null> {
  try {
    let image = sharp(bytes).autoOrient();
    if (orientation.mirror) image = image.flop();
    if (orientation.rotation) image = image.rotate(orientation.rotation);
    // The clipboard keeps the picture only until the next copy: a quick encode matters more than a small one.
    return await image.png({ compressionLevel: 3 }).toBuffer();
  } catch { return null; }
}
