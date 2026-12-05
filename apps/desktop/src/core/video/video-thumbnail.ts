/**
 * The size of the seek bar's thumbnail, by Cine's rule (vendor/cine/src/window.py:982-989): a picture that lies
 * down is 200 wide, one that stands is 168 high, a square one is 168 each way. In CSS pixels.
 */
export const THUMBNAIL_WIDTH = 200, THUMBNAIL_HEIGHT = 168;
export function thumbnailSize(width: number, height: number): { width: number; height: number } | null {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width === height) return { width: THUMBNAIL_HEIGHT, height: THUMBNAIL_HEIGHT };
  // A panorama or a strip keeps a side that can still be seen.
  if (width > height) return { width: THUMBNAIL_WIDTH, height: Math.max(16, Math.floor(height / width * THUMBNAIL_WIDTH)) };
  return { width: Math.max(16, Math.floor(width / height * THUMBNAIL_HEIGHT)), height: THUMBNAIL_HEIGHT };
}
