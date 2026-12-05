import { isImageDocument, isVideoDocument } from '../document/document-profile';
import { presentFolder, type FolderSort } from '../files/folder-presentation';
import type { FolderEntry } from '../files/folder-types';

/** How the pictures of a folder follow one another. */
export type SiblingOrder = { sort: FolderSort; descending: boolean };
export const NAME_ORDER: SiblingOrder = { sort: 'name', descending: false };

const directoryOf = (file: string) => file.slice(0, Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')));
const within = (file: string, folder: string) => file.startsWith(folder.endsWith('/') || folder.endsWith('\\') ? folder : `${folder}/`)
  || file.startsWith(`${folder}\\`);

/**
 * The order someone looking at this folder in Setdown sees. A folder tab showing it decides (its
 * sort key and direction; the focused group's tab first), then the Explorer when the folder is
 * inside the open project, and otherwise the natural name order every file manager starts with.
 */
export function siblingOrder(directory: string, folderTabs: readonly { path: string; view: SiblingOrder; focused?: boolean }[],
  explorer?: { root: string; sort: 'name' | 'type' } | null): SiblingOrder {
  const shown = folderTabs.filter(tab => tab.path === directory);
  const tab = shown.find(tab => tab.focused) ?? shown[0];
  if (tab) return { sort: tab.view.sort, descending: tab.view.descending };
  if (explorer && (directory === explorer.root || within(directory, explorer.root))) return { sort: explorer.sort, descending: false };
  return NAME_ORDER;
}

/**
 * The pictures to step through: the folder's image files in that order. Hidden files are left
 * out, as Gwenview and gThumb leave them out, except the picture being shown: someone who opened
 * a hidden picture still moves on from it.
 */
export function siblingImages(entries: readonly FolderEntry[], order: SiblingOrder = NAME_ORDER, current?: string): string[] {
  return presentFolder(entries.filter(entry => !entry.hidden || entry.path === current), { ...order, showHidden: true },
    entry => entry.kind !== 'directory' && isImageDocument(entry.path)).map(entry => entry.path);
}

/**
 * The files Previous and Next step through, in a picture and in a video alike: the folder's pictures and videos
 * together, in that order. gThumb steps through every file its browser shows and takes the viewer the file's
 * type asks for (vendor/gthumb/src/Browser.vala:1541-1554, Viewer.vala:251-255). Hidden files as above.
 */
export function siblingMedia(entries: readonly FolderEntry[], order: SiblingOrder = NAME_ORDER, current?: string): string[] {
  return presentFolder(entries.filter(entry => !entry.hidden || entry.path === current), { ...order, showHidden: true },
    entry => entry.kind !== 'directory' && (isImageDocument(entry.path) || isVideoDocument(entry.path))).map(entry => entry.path);
}

/**
 * The picture `delta` steps away, or null where there is none. `remembered` is the place the
 * current picture had before it left the list (trashed, renamed, moved away by another program):
 * stepping continues from that place instead of jumping to the start.
 * With `wrap`, the step past either end comes round to the other, as Gwenview's does.
 */
export function neighbour(list: readonly string[], current: string, delta: -1 | 1, wrap: boolean, remembered = -1): string | null {
  if (!list.length) return null;
  const index = list.indexOf(current);
  // A missing picture stands between the one before its old place and the one that took it.
  const target = index >= 0 ? index + delta
    : remembered < 0 ? (delta > 0 ? 0 : list.length - 1)
    : delta > 0 ? Math.min(remembered, list.length) : Math.min(remembered, list.length) - 1;
  if (target >= 0 && target < list.length) return list[target] === current ? null : list[target];
  if (!wrap) return null;
  const wrapped = list[(target + list.length) % list.length];
  return wrapped === current ? null : wrapped;
}

/** What to show when the current picture is removed: the one after it, or the one before the last (Gwenview, gThumb). */
export function afterRemoval(list: readonly string[], removed: string): string | null {
  const index = list.indexOf(removed);
  if (index < 0) return list[0] ?? null;
  return list[index + 1] ?? list[index - 1] ?? null;
}

/** "3 / 28". A picture that is not in the list (yet) has no number. */
export function positionLabel(list: readonly string[], current: string): string {
  const index = list.indexOf(current);
  return index < 0 ? (list.length ? `– / ${list.length}` : '') : `${index + 1} / ${list.length}`;
}

/** The thumbnails worth mounting: those in view and a few beyond, so a strip of thousands stays light. */
export function stripWindow(count: number, itemWidth: number, scrollLeft: number, viewWidth: number, overscan = 4): { start: number; end: number } {
  if (count <= 0 || itemWidth <= 0) return { start: 0, end: 0 };
  const start = Math.max(0, Math.min(count, Math.floor(scrollLeft / itemWidth) - overscan));
  return { start, end: Math.max(start, Math.min(count, Math.ceil((scrollLeft + Math.max(0, viewWidth)) / itemWidth) + overscan)) };
}

/** Scroll offset that centres item `index` in the strip, kept inside the strip's range. */
export function stripScroll(index: number, count: number, itemWidth: number, viewWidth: number): number {
  return Math.max(0, Math.min(Math.max(0, count * itemWidth - viewWidth), index * itemWidth + itemWidth / 2 - viewWidth / 2));
}

export const sameDirectory = (a: string, b: string): boolean => directoryOf(a) === directoryOf(b);
