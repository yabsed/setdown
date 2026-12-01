import { IMAGE_BACKGROUNDS, IMAGE_TRANSPARENCIES, type ImageBackground, type ImageTransparency } from '../../core/image/image-menu';
import { slideshowInterval } from '../../core/image/slideshow';

const KEY = 'setdown:image-viewer';
type Preferences = { background: ImageBackground; transparency: ImageTransparency; thumbnails: boolean; information: boolean; interval: number; loop: boolean };
function restore(): Preferences {
  let value: Record<string, unknown> = {};
  try { value = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* Storage is optional. */ }
  return {
    background: IMAGE_BACKGROUNDS.find(item => item === value.background) ?? 'theme',
    transparency: IMAGE_TRANSPARENCIES.find(item => item === value.transparency) ?? 'surrounding',
    // Both panels start closed, as in Gwenview: a picture opens with nothing around it.
    thumbnails: value.thumbnails === true, information: value.information === true,
    interval: slideshowInterval(value.interval), loop: value.loop === true,
  };
}
/** How pictures are shown. One set for every picture tab, remembered between launches like a viewer's settings. */
export const viewerPreferences = $state(restore());
export function rememberViewerPreferences(): void {
  try { localStorage.setItem(KEY, JSON.stringify(viewerPreferences)); } catch { /* Storage is optional. */ }
}

/**
 * What a mounted picture viewer lends the rest of the window. A fitted picture's scale is not its
 * tab's zoom (that stays what the tab's other contents use), so the location bar reads the real
 * percentage here and sends its zoom buttons here. Copy from the Edit menu or the tab strip asks
 * the viewer, which knows how the picture is turned.
 */
export const imageViewers = $state({ percent: {} as Record<string, number> });
type Viewer = { zoom(steps: number): void; copy(): Promise<void> };
const viewers = new Map<string, Viewer>();
export function registerImageViewer(tabId: string, viewer: Viewer): () => void {
  viewers.set(tabId, viewer);
  return () => { if (viewers.get(tabId) === viewer) { viewers.delete(tabId); delete imageViewers.percent[tabId]; } };
}
/** True when a picture viewer took the location bar's zoom step: −1, +1, or 0 for 100 %. */
export function stepImageZoom(tabId: string | undefined, steps: number): boolean {
  const viewer = tabId ? viewers.get(tabId) : undefined;
  viewer?.zoom(steps);
  return !!viewer;
}
/** The copy of the picture a tab shows, as its viewer shows it; null when the tab has no mounted viewer. */
export const copyShownImage = (tabId: string): Promise<void> | null => viewers.get(tabId)?.copy() ?? null;
