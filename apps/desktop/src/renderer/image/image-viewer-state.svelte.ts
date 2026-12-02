import { IMAGE_BACKGROUNDS, IMAGE_TRANSPARENCIES, type ImageBackground, type ImageTransparency } from '../../core/image/image-menu';
import { AUTO_ZOOMS, type AutoZoom, type ImageZoom } from '../../core/image/image-zoom';
import { slideshowInterval } from '../../core/image/slideshow';

const KEY = 'setdown:image-viewer';
/** Widest and narrowest the thumbnail list may be dragged; it opens at gThumb's 350 (data/schemas/org.gnome.gthumb.gschema.xml:55-57). */
export const STRIP_WIDTHS = { least: 120, most: 640, initial: 350 };
type Preferences = {
  background: ImageBackground; transparency: ImageTransparency; thumbnails: boolean; information: boolean; interval: number; loop: boolean;
  /** The way of fitting last chosen: a picture never seen before opens with it (gThumb keeps its zoom type, ImageViewer.vala:11, 179). */
  zoom: AutoZoom;
  stripWidth: number;
};
function restore(): Preferences {
  let value: Record<string, unknown> = {};
  try { value = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* Storage is optional. */ }
  const width = Number(value.stripWidth);
  return {
    // Kept as `ground`: an earlier build stored its near-black default as `background`, and that was nobody's choice.
    background: IMAGE_BACKGROUNDS.find(item => item === value.ground) ?? 'theme',
    transparency: IMAGE_TRANSPARENCIES.find(item => item === value.transparency) ?? 'surrounding',
    // Both panels start closed: a picture opens with nothing around it.
    thumbnails: value.thumbnails === true, information: value.information === true,
    // gThumb's presentation: five seconds a picture, and round again (org.gnome.gthumb.gschema.xml:224-232).
    interval: slideshowInterval(value.interval), loop: value.loop !== false,
    zoom: AUTO_ZOOMS.find(item => item === value.zoom) ?? 'fit',
    stripWidth: Number.isFinite(width) ? Math.max(STRIP_WIDTHS.least, Math.min(STRIP_WIDTHS.most, width)) : STRIP_WIDTHS.initial,
  };
}
/** How each tab last showed a picture: a way of fitting, or an explicit zoom, which is the tab's picture
 *  percentage. It outlives the viewer, which is gone while the tab shows a page or a folder: the tab's next
 *  picture is shown the same way (startingZoom). A launch starts without it; a picture then comes back as it was left. */
const shownAt = new Map<string, ImageZoom>();
export const lastPictureZoom = (tabId: string): ImageZoom | undefined => shownAt.get(tabId);
export function rememberPictureZoom(tabId: string, zoom: ImageZoom): void {
  shownAt.delete(tabId); shownAt.set(tabId, zoom);
  if (shownAt.size > 2000) shownAt.delete(shownAt.keys().next().value!);
}
/** How pictures are shown. One set for every picture tab, remembered between launches like a viewer's settings. */
export const viewerPreferences = $state(restore());
export function rememberViewerPreferences(): void {
  const { background: ground, ...rest } = viewerPreferences;
  try { localStorage.setItem(KEY, JSON.stringify({ ...rest, ground })); } catch { /* Storage is optional. */ }
}

/**
 * What a mounted picture viewer lends the rest of the window. A fitted picture's scale is not its
 * tab's zoom (that stays what the tab's other contents use), so the location bar reads the real
 * percentage here and sends its zoom buttons here. Copy from the Edit menu or the tab strip asks
 * the viewer, which knows how the picture is turned.
 */
export const imageViewers = $state({ percent: {} as Record<string, number> });
type Viewer = {
  /** False while the viewer is not what its tab shows (hidden, or its editor is open): the step is then the tab's own. */
  zoom(steps: number): boolean;
  copy(): Promise<void>;
  /** Alt with Left or Right: true when the picture is wider than its view and was scrolled; otherwise the key is the tab's history. */
  pan(direction: -1 | 1, page: boolean): boolean;
};
const viewers = new Map<string, Viewer>();
export function registerImageViewer(tabId: string, viewer: Viewer): () => void {
  viewers.set(tabId, viewer);
  return () => { if (viewers.get(tabId) === viewer) { viewers.delete(tabId); delete imageViewers.percent[tabId]; } };
}
/** True when a picture viewer took the location bar's zoom step: −1, +1, or 0 for 100 %. */
export const stepImageZoom = (tabId: string | undefined, steps: number): boolean => (tabId ? viewers.get(tabId)?.zoom(steps) : undefined) ?? false;
/** The copy of the picture a tab shows, as its viewer shows it; null when the tab has no mounted viewer. */
export const copyShownImage = (tabId: string): Promise<void> | null => viewers.get(tabId)?.copy() ?? null;
/** True when the picture a tab shows was scrolled sideways (gThumb's Alt+Left and Alt+Right). */
export const panShownImage = (tabId: string | undefined, direction: -1 | 1, page: boolean): boolean => (tabId ? viewers.get(tabId)?.pan(direction, page) : undefined) ?? false;
