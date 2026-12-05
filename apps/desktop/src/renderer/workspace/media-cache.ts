import type { DocumentSnapshot } from '../../core/document/document';
import type { ReadingPosition } from '../../core/reading/reading-position';
import type { WorkspaceTab } from '../../core/workspace/workspace-state';
import type { PdfReadingPosition } from '../../core/reading/reading-position';
import { officeEditorOf } from '../../core/document/document-capabilities';

export type MediaTab = { id: string; key: string; document: DocumentSnapshot; position?: ReadingPosition; remote?: string };
type MediaInput = { id: string; document: DocumentSnapshot; readingPosition?: ReadingPosition; remote?: string };

export function webPdfMedia(tab: WorkspaceTab, positions: Record<string, PdfReadingPosition>): MediaInput[] {
  if (tab.kind !== 'web' || !tab.page.pdf?.size) return [];
  const { token, size } = tab.page.pdf;
  return [{ id: tab.id, remote: token, readingPosition: positions[token], document: { kind: 'pdf', path: tab.page.url,
    name: tab.page.title, text: '', savedText: '', revision: 0, savedRevision: 0, isUntitled: false, diskVersion: { size, mtimeMs: 0 } } }];
}
/** The surface of a Word document or a presentation shows a workspace-owned editing session, which follows saves and
 * reloads itself; remounting it for a new disk version would drop the caret and repaint every page on each save. */
export const mediaKey = (tab: Pick<MediaInput, 'id' | 'document' | 'remote'>): string =>
  // The picture viewer steps through a folder inside one tab and reloads a changed file in place: its
  // surface belongs to the tab, and keeps its zoom mode, full screen and slideshow across pictures.
  // The video player does the same with Previous and Next, and keeps its engine, volume and full screen.
  tab.document.kind === 'image' || tab.document.kind === 'video' ? JSON.stringify([tab.id, tab.document.kind])
    : JSON.stringify([tab.id, tab.document.kind, tab.document.path, officeEditorOf(tab.document) ?? tab.document.diskVersion, tab.remote]);

/** Keep only visited, current-version surfaces. Eviction unmounts their resources. */
export class MediaCache {
  private entries: MediaTab[] = [];
  private pressure = false;
  constructor(private readonly capacity = 3) {}
  setPressure(pressure: boolean): void { this.pressure = pressure; }
  sync(tabs: readonly MediaInput[], activeId: string | null, visibleIds: string[] = []): MediaTab[] {
    const previous = this.entries;
    const current = new Map(tabs.filter((tab) => tab.document.kind).map((tab) => [tab.id, tab]));
    this.entries = this.entries.flatMap((entry) => {
      const tab = current.get(entry.id);
      if (!tab || mediaKey(tab) !== entry.key) return [];
      // The picture viewer is handed the tab's new picture (or new version), with that picture's own saved position;
      // the video player its new file.
      return (tab.document.kind !== 'image' && tab.document.kind !== 'video') || entry.document === tab.document ? [entry]
        : [{ ...entry, document: tab.document, position: tab.readingPosition }];
    });
    for (const id of new Set([...visibleIds, ...(activeId ? [activeId] : [])])) {
      const active = current.get(id);
      if (!active) continue;
      const entry = this.entries.find((entry) => entry.id === active.id)
        ?? { id: active.id, key: mediaKey(active), document: active.document, position: active.readingPosition, remote: active.remote };
      this.entries = [...this.entries.filter((entry) => entry.id !== active.id), entry];
    }
    const protectedIds = new Set([...visibleIds, ...(activeId ? [activeId] : [])].filter(id => current.has(id)));
    const hidden = this.entries.filter(entry => !protectedIds.has(entry.id));
    const keep = new Set(hidden.slice(-Math.max(0, this.capacity - protectedIds.size)).map(entry => entry.id));
    if (this.pressure) {
      // Video shares this cache, but may still be playing while hidden. Keep
      // its existing LRU allowance; reclaim only hidden PDF/image surfaces.
      for (const entry of hidden) if (entry.document.kind !== 'video') keep.delete(entry.id);
    }
    if (protectedIds.size >= this.capacity) keep.clear();
    this.entries = this.entries.filter(entry => protectedIds.has(entry.id) || keep.has(entry.id));
    if (previous.length === this.entries.length && previous.every((entry, index) => entry === this.entries[index]))
      this.entries = previous;
    return this.entries;
  }
}
