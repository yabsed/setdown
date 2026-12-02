import type { DiskVersion } from '../../core/document/document';
import { imageMimeType } from '../../core/document/document-profile';
import { readExif, type ExifData } from '../../core/image/exif';

/** A picture ready to paint: decoded, with what the information panel says about its bytes. */
export type LoadedImage = {
  path: string; url: string; width: number; height: number; size: number; diskVersion: DiskVersion; exif: ExifData | null;
  /** Holds the decoded frame, so the `<img>` that takes the same address paints without decoding again. */
  element: HTMLImageElement;
};
type Source = { bytes: Uint8Array; diskVersion: DiskVersion };
type Entry = { path: string; task: Promise<LoadedImage>; loaded?: LoadedImage };

export const sameVersion = (a: DiskVersion, b: DiskVersion): boolean => a.size === b.size && a.mtimeMs === b.mtimeMs;

/**
 * The decoded pictures of one viewer: the one shown and its neighbours, so that a step paints at
 * once. Each is a blob address with its decoded frame; pictures stepped away from are released,
 * oldest first. A picture whose file changed is decoded again, never served from here.
 */
export class ImageLibrary {
  private readonly entries = new Map<string, Entry>();
  private dead = false;
  constructor(private readonly capacity = 3) {}
  /** The picture if it is already decoded, in the version asked for (any version when none is named). */
  peek(path: string, version?: DiskVersion): LoadedImage | undefined {
    const loaded = this.entries.get(path)?.loaded;
    return loaded && (!version || sameVersion(loaded.diskVersion, version)) ? loaded : undefined;
  }
  /**
   * Decode once per version; concurrent requests share the work. `read` fetches the bytes when they are
   * needed. A picture decoded ahead of time is checked against the version asked for when it arrives.
   */
  load(path: string, version: DiskVersion | undefined, read: () => Promise<Source>): Promise<LoadedImage> {
    const existing = this.entries.get(path);
    // A decode ahead of time that fails or gives another version does not stand in for the request: it is made again.
    if (existing && !existing.loaded) return existing.task.then(loaded => !version || sameVersion(loaded.diskVersion, version)
      ? loaded : this.load(path, version, read), () => this.load(path, version, read));
    if (existing?.loaded && (!version || sameVersion(existing.loaded.diskVersion, version))) {
      this.entries.delete(path); this.entries.set(path, existing);
      return existing.task;
    }
    if (existing) this.release(existing);
    const entry: Entry = { path, task: Promise.resolve(null as never) };
    entry.task = read().then(async source => {
      const url = URL.createObjectURL(new Blob([new Uint8Array(source.bytes)], { type: imageMimeType(path) }));
      try {
        const element = new Image(); element.src = url;
        await element.decode();
        if (this.dead || this.entries.get(path) !== entry) throw new Error('The picture is no longer needed.');
        const exif = (() => { try { return readExif(source.bytes); } catch { return null; } })();
        // An SVG without a size of its own has none to report; it is laid out as browsers draw it, 300 by 150.
        return entry.loaded = { path, url, width: element.naturalWidth || 300, height: element.naturalHeight || 150, size: source.bytes.byteLength,
          diskVersion: source.diskVersion, exif, element };
      } catch (error) { URL.revokeObjectURL(url); throw error; }
    });
    // A failed decode is not kept: the next request for the picture tries again.
    entry.task.catch(() => { if (this.entries.get(path) === entry) this.entries.delete(path); });
    this.entries.set(path, entry);
    return entry.task;
  }
  /** Keep these pictures and release the rest beyond the capacity, least recently used first. */
  retain(paths: readonly string[]): void {
    const kept = new Set(paths);
    for (const [path, entry] of this.entries) {
      if (this.entries.size <= Math.max(this.capacity, kept.size)) break;
      if (!kept.has(path)) this.release(entry);
    }
  }
  private release(entry: Entry): void {
    if (this.entries.get(entry.path) === entry) this.entries.delete(entry.path);
    if (entry.loaded) URL.revokeObjectURL(entry.loaded.url);
  }
  dispose(): void {
    this.dead = true;
    for (const entry of [...this.entries.values()]) this.release(entry);
  }
}
