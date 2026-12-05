import { flushSync, tick } from 'svelte';
import type { DiskVersion, DocumentSnapshot } from '../../core/document/document';
import { parentFolder } from '../../core/files/folder-presentation';
import { imageKey, type ImageKeyCommand } from '../../core/image/image-keys';
import { IMAGE_BACKGROUNDS, IMAGE_TRANSPARENCIES, menuZoom, type ImageMenuCommand, type ImageMenuContext } from '../../core/image/image-menu';
import { flipped, readOrientation, rotated, swapsSides, UPRIGHT, type Orientation } from '../../core/image/image-orientation';
import { isImageDocument, isVideoDocument } from '../../core/document/document-profile';
import { afterRemoval, NAME_ORDER, neighbour, positionLabel, siblingMedia, type SiblingOrder } from '../../core/image/image-siblings';
import { autoScale, clampScale, isAutoZoom, MAX_SCALE, MIN_SCALE, pointUnder, scaleSlider, scrollFor, sliderScale, stageSize, startingZoom, tabZoomStep, zoomStep, type ImageZoom, type Point, type Size } from '../../core/image/image-zoom';
import { Slideshow, slideshowInterval } from '../../core/image/slideshow';
import type { ImageReadingPosition, ReadingPosition } from '../../core/reading/reading-position';
import { errorReason } from '../../core/ui/error-reason';
import { ContentZoomInput } from '../../core/wheel-zoom';
import type { FileProperties, FolderEntry } from '../../protocol/files';
import { TabZoom } from '../editor/tab-zoom';
import type { ImagePort } from '../ports/desktop-port';
import type { AppActions } from '../ports/ui-actions';
import { carryFullScreen, fullScreenCarried, takeFullScreen } from '../workspace/media-fullscreen';
import { ImageLibrary, sameVersion, type LoadedImage } from './image-library';
import { lastPictureZoom, registerImageViewer, rememberPictureZoom, rememberViewerPreferences, viewerPreferences } from './image-viewer-state.svelte';

/** What the viewer asks of the workspace: a step moves its tab, and file changes go through the queue that keeps open documents right. */
export type ImageActions = Pick<AppActions, 'imageNavigate' | 'openFolder' | 'folderFiles'>;
type Options = {
  tabId: string;
  desktop: ImagePort;
  actions: ImageActions;
  onposition(position: ImageReadingPosition): void;
  /** Open the editor on the picture shown. */
  edit(): void;
};

/** Room left around a picture in a window, so its edge is seen as an edge. Full screen uses every pixel. */
const MARGIN = 32;
/** A larger file is not decoded ahead of a step: three such pictures in memory are too many. */
const PRELOAD_LIMIT = 32 * 1024 * 1024;
const NOTICE_MS = 2500;
/** The floating controls leave a second after the pointer rests (vendor/gthumb/src/Viewer.vala:694-703). */
const CHROME_MS = 1000;
/** Travel of the pointer that shows them again (Viewer.vala:352-358, 930). */
const MOTION = 10;
/** The formats the editor opens. */
export const isEditableImage = (path: string): boolean => /\.(png|jpe?g|webp)$/i.test(path);
export const imageName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path;

/** The picture as the viewer shows it, for a format main cannot decode: Chromium's own pixels, turned the same way. */
async function shownPixels(image: LoadedImage, orientation: Orientation): Promise<Uint8Array> {
  const turned = swapsSides(orientation), width = turned ? image.height : image.width, height = turned ? image.width : image.height;
  const canvas = new OffscreenCanvas(width, height), context = canvas.getContext('2d');
  if (!context) throw new Error('The picture could not be drawn for copying.');
  // The same order as the view's CSS transform: mirror, then rotate, about the centre.
  context.translate(width / 2, height / 2);
  context.rotate(orientation.rotation * Math.PI / 180);
  if (orientation.mirror) context.scale(-1, 1);
  context.drawImage(image.element, -image.width / 2, -image.height / 2, image.width, image.height);
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

/**
 * One tab's picture viewer: which picture is shown and how, the pictures beside it, and every
 * command of the menu, the keys and the controls. The component draws this state and hands it the
 * scrolling view; nothing here writes to a picture file.
 */
export class ImageViewer {
  /** The picture on screen. It stays until the next one is decoded, so a step never shows an empty view. */
  shown = $state.raw<LoadedImage | null>(null);
  error = $state('');
  /** The tab's picture; `shown` follows it once decoded. */
  path = $state('');
  zoom = $state<ImageZoom>('fit');
  scale = $state(1);
  orientation = $state.raw<Orientation>(UPRIGHT);
  view = $state.raw<Size>({ width: 0, height: 0 });
  entries = $state.raw<FolderEntry[]>([]);
  order = $state.raw<SiblingOrder>(NAME_ORDER);
  fullscreen = $state(false);
  playing = $state(false);
  paused = $state(false);
  /** The floating controls (and in full screen the pointer) show while the pointer moves, rests on one of them, or a menu of theirs is open. */
  chrome = $state(false);
  /** The menu of the controls that is open. */
  popup = $state<'tools' | 'overview' | 'options' | null>(null);
  notice = $state('');
  dialog = $state<'rename' | 'trash' | null>(null);
  draft = $state('');
  dialogError = $state('');
  properties = $state.raw<FileProperties | null>(null);
  /** Set by the component: the editor has taken the surface, and the tab's group has the keyboard. */
  editing = false;
  focused = false;

  /** The files a step leads through: the folder's pictures and its videos, which the player of the same tab shows. */
  readonly siblings = $derived(siblingMedia(this.entries, this.order, this.path));
  /** What a slideshow shows and what is decoded ahead: the pictures among them. */
  readonly pictures = $derived(this.siblings.filter(isImageDocument));
  readonly position = $derived(positionLabel(this.siblings, this.path));
  readonly entryOf = $derived(new Map(this.entries.map(entry => [entry.path, entry])));
  readonly oriented = $derived.by((): Size => {
    const width = this.shown?.width ?? 0, height = this.shown?.height ?? 0;
    return swapsSides(this.orientation) ? { width: height, height: width } : { width, height };
  });
  readonly margin = $derived(this.fullscreen ? 0 : MARGIN);
  readonly stage = $derived(stageSize(this.view, this.oriented, this.scale, this.margin));
  readonly panX = $derived(this.stage.width > this.view.width + .5);
  readonly panY = $derived(this.stage.height > this.view.height + .5);
  /** Where the zoom slider stands for the scale seen. */
  readonly slider = $derived(scaleSlider(this.scale));

  private readonly options: Options;
  private readonly library = new ImageLibrary();
  private readonly wheelZoom = new ContentZoomInput();
  private readonly slideshow = new Slideshow({ set: (callback, milliseconds) => setTimeout(callback, milliseconds), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) },
    // A slideshow is of pictures: it passes the videos between them.
    () => this.step(1, viewerPreferences.loop, this.pictures), () => this.showChanged());
  private host: HTMLElement | undefined;
  private tabZoom: TabZoom | undefined;
  private version: DiskVersion | undefined;
  private active = false;
  private dead = false;
  /** The picture whose zoom, turn and place the view state belongs to. */
  private viewOf = '';
  /** Centre of the view as fractions of the scrollable stage: what a saved place holds. */
  private centerX = .5;
  private centerY = .5;
  /** The picture has a saved place, or has earned one by being zoomed, turned or moved. */
  private recorded = false;
  /** Someone zoomed, turned or moved this picture. One that only took over the zoom of the picture before it leaves no record. */
  private touched = false;
  private onControls = false;
  private lastMove: Point | null = null;
  private adjusting = false;
  private restoring = true;
  private layoutRequest = 0;
  private loadRequest = 0;
  private listRequest = 0;
  /** A zoom this viewer is writing to the tab; the tab's echo of it is not news. */
  private own = false;
  /** The picture a step has asked the tab for; further steps count from it, so held keys keep moving. */
  private wanted: string | null = null;
  private direction: -1 | 1 = 1;
  /** Where the current picture stood before it left the list. */
  private place = -1;
  private watched: string | null = null;
  private renaming = false;
  /** The slideshow took the window full screen and gives it back when it ends. */
  private showOwnsScreen = false;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private chromeTimer: ReturnType<typeof setTimeout> | undefined;
  private preloadTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: Options) { this.options = options; }
  private get token(): string { return `image-viewer:${this.options.tabId}`; }

  /** `host` is the scrolling view. Returns what undoes everything the viewer holds. */
  attach(host: HTMLElement): () => void {
    const { tabId, desktop } = this.options;
    this.host = host;
    // Only an explicit zoom is the tab's zoom: the location bar's buttons and the zoom the workspace
    // remembers for a file arrive here. A fitted picture keeps fitting whatever the tab is given.
    this.tabZoom = new TabZoom(tabId, desktop, factor => {
      if (this.own || this.dead || isAutoZoom(this.zoom)) return;
      this.zoom = this.scale = factor;
      rememberPictureZoom(tabId, factor);
      void this.layout();
    });
    // Arrived from a video that was full screen: the window still is, and it is this viewer's now.
    if (takeFullScreen(tabId)) { this.fullscreen = true; this.reveal(); }
    const wheel = (event: WheelEvent) => this.wheel(event);
    host.addEventListener('wheel', wheel, { passive: false });
    // A hidden view is not laid out; it is when it is shown again.
    const observer = new ResizeObserver(() => { if (this.active) void this.layout(); });
    observer.observe(host);
    const stops = [
      desktop.files.onChanged(event => { if (event.token === this.token) void this.list(); }),
      desktop.onImageFullScreenLeft(() => {
        if (!this.fullscreen) return;
        this.fullscreen = false; this.showOwnsScreen = false; this.slideshow.stop();
        void this.layout();
      }),
      registerImageViewer(tabId, { zoom: steps => this.barZoom(steps), copy: () => this.copy(), pan: (direction, page) => this.pan(direction, page) }),
    ];
    return () => {
      this.showOwnsScreen = false; this.slideshow.stop();
      this.dead = true;
      if (this.fullscreen && !fullScreenCarried(tabId)) void desktop.setImageFullScreen(false).catch(() => {});
      if (this.watched !== null) desktop.files.watch(this.token, null);
      for (const stop of stops) stop();
      this.tabZoom?.dispose(); host.removeEventListener('wheel', wheel); observer.disconnect();
      clearTimeout(this.noticeTimer); clearTimeout(this.chromeTimer); clearTimeout(this.preloadTimer);
      this.library.dispose();
    };
  }

  /** The surface is the one its group shows, or is hidden behind another tab. */
  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    this.watch();
    if (active) {
      // The folder and the pane may both have changed while nobody looked.
      void this.list();
      void this.layout();
    } else if (this.fullscreen) void this.setFullScreen(false);
    else this.slideshow.stop();
  }

  /** The tab shows this picture now: its first, the next after a step, or a new version of the same file. */
  open(file: DocumentSnapshot, saved: ReadingPosition | undefined): void {
    if (file.path === this.path && this.version && sameVersion(this.version, file.diskVersion)) return;
    const moved = file.path !== this.path, stepped = moved && this.wanted !== null;
    const folder = moved && (!this.path || parentFolder(file.path) !== parentFolder(this.path));
    const version = { ...file.diskVersion }, record = saved?.kind === 'image' ? saved : undefined;
    // The same picture under its new name is seen as it was.
    if (moved && this.renaming && this.viewOf === this.path) this.viewOf = file.path;
    this.path = file.path; this.version = version;
    if (file.path === this.wanted) this.wanted = null;
    // A question about a picture does not outlive it.
    if (moved) { this.place = -1; this.properties = null; this.dialog = null; }
    if (folder) { this.entries = []; this.watch(); void this.list(); }
    const request = ++this.loadRequest;
    this.error = '';
    this.slideshow.loading();
    const task = this.library.load(file.path, version, async () => ({ bytes: await this.options.desktop.readImageBytes(file.path, { ...version }), diskVersion: version }));
    // Pictures passed on the way are let go at once, decoded or not: a held key must not fill memory with a whole folder.
    this.library.retain(this.shown ? [file.path, this.shown.path] : [file.path]);
    task
      .then(loaded => { if (request === this.loadRequest && !this.dead) this.present(loaded, stepped, record); }, cause => {
        if (request !== this.loadRequest || this.dead) return;
        this.shown = null; this.error = errorReason(cause);
        // A slideshow waits its interval on a picture that cannot be shown and moves on.
        this.slideshow.shown();
      });
  }

  private present(loaded: LoadedImage, stepped: boolean, saved: ImageReadingPosition | undefined): void {
    if (this.viewOf !== loaded.path) {
      this.viewOf = loaded.path;
      this.orientation = readOrientation(saved);
      this.recorded = !!saved; this.touched = false;
      this.zoom = startingZoom(this.zoom, stepped, saved?.zoom, this.tabZoom?.factor ?? 1, viewerPreferences.zoom, lastPictureZoom(this.options.tabId));
      rememberPictureZoom(this.options.tabId, this.zoom);
      if (!isAutoZoom(this.zoom)) this.scale = this.zoom;
      // A picture opened afresh is seen from where it was left. After a step a fitted picture is seen from its
      // middle, and one at an explicit zoom from the same place as the picture before it (gThumb keeps the offsets).
      if (!stepped) { this.centerX = saved?.centerX ?? .5; this.centerY = saved?.centerY ?? .5; }
      else if (isAutoZoom(this.zoom)) this.centerX = this.centerY = .5;
    }
    this.error = '';
    this.shown = loaded;
    this.library.retain([loaded.path]);
    this.restoring = true;
    void this.layout();
    this.slideshow.shown();
    this.preload();
  }

  /** Measure the view, settle the scale of a fitting mode and put the remembered centre back in the middle. */
  async layout(): Promise<void> {
    const host = this.host;
    if (!host || this.dead || this.editing) return;
    const request = ++this.layoutRequest;
    this.adjusting = true;
    // A shrinking pane can briefly show scrollbars for the old image size. Measure the stable outer
    // view, not the scrollbar-reduced client box, or a fitted picture undershoots and then grows again.
    const bounds = host.getBoundingClientRect();
    if (bounds.width !== this.view.width || bounds.height !== this.view.height) this.view = { width: bounds.width, height: bounds.height };
    if (this.active && this.shown && isAutoZoom(this.zoom)) this.scale = autoScale(this.zoom, this.view, this.oriented, this.margin);
    await tick();
    if (this.dead || request !== this.layoutRequest) return;
    host.scrollLeft = this.centerX * this.stage.width - host.clientWidth / 2;
    host.scrollTop = this.centerY * this.stage.height - host.clientHeight / 2;
    this.adjusting = false;
    if (this.shown) this.restoring = false;
    this.remember();
  }

  /** Note where the view is, and save it once the picture has a place worth saving. `scrolled`: the view reports a scroll. */
  remember(scrolled = false): void {
    const host = this.host, shown = this.shown;
    if (!host || !shown || !this.active || this.adjusting || this.restoring || this.dead || shown.path !== this.path) return;
    const x = (host.scrollLeft + host.clientWidth / 2) / this.stage.width, y = (host.scrollTop + host.clientHeight / 2) / this.stage.height;
    // A scroll this viewer made itself ends where the centre already is; any other is someone moving the picture.
    if (scrolled && (Math.abs(x - this.centerX) * this.stage.width > 1 || Math.abs(y - this.centerY) * this.stage.height > 1)) this.touched = true;
    this.centerX = x; this.centerY = y;
    // A picture merely looked at leaves no record: stepping through a folder of thousands must
    // not push the saved places of other documents out of the store.
    if (!this.recorded && !this.touched) return;
    this.recorded = true;
    this.options.onposition({ kind: 'image', zoom: this.zoom, rotation: this.orientation.rotation, ...(this.orientation.mirror ? { mirror: true } : {}),
      centerX: this.centerX, centerY: this.centerY });
  }

  /** An explicit zoom, keeping the picture point under `pointer` (the middle of the view without one) where it is. */
  private custom(target: number, pointer?: Point): void {
    const host = this.host;
    if (!host || !this.shown || this.dead) return;
    // Two decimals of a per cent, which is what the tab's zoom carries: the tab and the picture then agree exactly.
    const percent = Math.round(clampScale(target) * 10000) / 100, scale = percent / 100;
    const at = pointer ?? { x: host.clientWidth / 2, y: host.clientHeight / 2 };
    const point = pointUnder({ x: host.scrollLeft, y: host.scrollTop }, at, this.stage, this.scale);
    // This zoom is newer than a layout still waiting to restore an older centre.
    this.layoutRequest++; this.adjusting = false; this.restoring = false;
    // Commit geometry before the next wheel sample, including rapid pinch input.
    flushSync(() => { this.zoom = this.scale = scale; });
    rememberPictureZoom(this.options.tabId, scale);
    const scroll = scrollFor(point, at, this.stage, scale);
    host.scrollLeft = scroll.x; host.scrollTop = scroll.y;
    this.own = true;
    try { this.tabZoom?.change({ percent }); } finally { this.own = false; }
    this.touched = true;
    this.remember();
  }

  /** A way of fitting, which the next pictures and the next launch keep, or an explicit factor. */
  setZoom(zoom: ImageZoom): void {
    if (!this.shown) return;
    if (!isAutoZoom(zoom)) { this.custom(zoom); return; }
    this.remember();
    this.zoom = zoom; this.touched = true;
    rememberPictureZoom(this.options.tabId, zoom);
    if (viewerPreferences.zoom !== zoom) { viewerPreferences.zoom = zoom; rememberViewerPreferences(); }
    this.centerX = this.centerY = .5;
    void this.layout();
  }
  /** Zoom In and Zoom Out: a tenth of the size seen, half of it with Alt. */
  zoomBy(direction: -1 | 1, coarse = false): void {
    if (!this.shown) return;
    const next = zoomStep(this.scale, direction, coarse);
    if (next !== this.scale) this.custom(next);
  }
  /** The zoom slider, from 0 to 100. */
  slide(value: number): void { if (this.shown) this.custom(sliderScale(value)); }
  /** The "100%" switch of the zoom bar: actual size, and back to the way of fitting (gThumb ImageView.vala:1114-1122). */
  toggleActual(): void { this.setZoom(this.zoom === 1 ? viewerPreferences.zoom : 1); }
  /** Its "Full Image" switch: the whole picture, and back to Automatic (ImageView.vala:1136-1144). */
  toggleFull(): void { this.setZoom(this.zoom === 'fit' ? 'best' : 'fit'); }
  /** The location bar's buttons: ten points of a per cent from what is seen, or back to 100 %. */
  private barZoom(steps: number): boolean {
    if (!this.active || this.editing) return false;
    const target = tabZoomStep(this.scale, Math.round(this.scale * 100), steps);
    if (target !== undefined) this.custom(target);
    return true;
  }
  /** The wheel zooms at the pointer, with Ctrl or without (gThumb's default scroll action, org.gnome.gthumb.viewers.gschema.xml:50-52). */
  private wheel(event: WheelEvent): void {
    if (!event.isTrusted || event.altKey || event.metaKey) return;
    event.preventDefault(); event.stopPropagation();
    const host = this.host;
    if (!host || !this.active || !this.shown || this.dead) return;
    const change = this.wheelZoom.consume(event, performance.now());
    if (!change) return;
    const target = tabZoomStep(this.scale, this.scale * 100, change);
    if (target === undefined) return;
    const rect = host.getBoundingClientRect();
    this.custom(target, { x: event.clientX - rect.left, y: event.clientY - rect.top });
  }

  /**
   * The editor draws at its tab's zoom. A fitted picture's scale is not that zoom, so it is written
   * there as the editor opens: the picture is then edited at the size it was looked at.
   */
  handOver(): void {
    if (this.shown && isAutoZoom(this.zoom)) this.tabZoom?.change({ percent: Math.round(clampScale(this.scale) * 10000) / 100 });
  }

  /** Turn or flip the view. The file keeps its pixels. */
  turn(orientation: Orientation): void {
    if (!this.shown) return;
    this.remember();
    this.orientation = orientation; this.touched = true;
    this.centerX = this.centerY = .5;
    void this.layout();
  }

  /** Ask the tab for another picture of the folder. */
  private navigate(path: string, direction: -1 | 1): Promise<boolean> {
    this.wanted = path; this.direction = direction;
    // A step that did not happen leaves a running slideshow on its picture for another interval.
    const stayed = () => { if (this.wanted === path) { this.wanted = null; this.slideshow.shown(); } };
    // A video is shown by the player, another surface of this tab: full screen goes there with the step.
    const { tabId, desktop } = this.options, carry = this.fullscreen && isVideoDocument(path);
    if (carry) carryFullScreen(tabId, () => void desktop.setImageFullScreen(false).catch(() => {}));
    return this.options.actions.imageNavigate(tabId, path).then(async done => {
      if (!done) { if (carry) takeFullScreen(tabId); stayed(); }
      else {
        // The tab has moved; the picture it now names has been taken up by then. A file known under
        // another address (a link) arrives under that one, and the step is over all the same.
        await tick();
        if (this.wanted === path) this.wanted = null;
      }
      return done;
    }, cause => { if (carry) takeFullScreen(tabId); stayed(); throw cause; });
  }
  go(path: string, direction: -1 | 1 = 1): void {
    if (path === (this.wanted ?? this.path)) return;
    void this.navigate(path, direction).catch(cause => this.say(errorReason(cause)));
  }
  /**
   * The picture before or after. Past either end the step comes round to the other, as Gwenview's
   * does, and says so; false where there is nowhere to go.
   */
  step(delta: -1 | 1, wrap = true, list: readonly string[] = this.siblings): boolean {
    const from = this.wanted ?? this.path;
    const next = neighbour(list, from, delta, wrap, this.place);
    if (!next) return false;
    const index = list.indexOf(from), target = list.indexOf(next);
    if (index >= 0 && (delta > 0 ? target < index : target > index)) this.say(delta > 0 ? 'Back at the first picture' : 'On to the last picture');
    this.go(next, delta);
    return true;
  }
  private edge(last: boolean): void {
    const path = last ? this.siblings.at(-1) : this.siblings[0];
    if (path) this.go(path, last ? 1 : -1);
  }

  /** Decode the pictures on either side once the view has rested on this one, and let the others go. */
  private preload(): void {
    clearTimeout(this.preloadTimer);
    this.preloadTimer = setTimeout(() => {
      if (this.dead || !this.shown) return;
      const path = this.path, back = this.direction === 1 ? -1 : 1;
      // The way the last step went comes first. In a folder of two both ways lead to the same picture.
      const near = [...new Set([neighbour(this.siblings, path, this.direction, true, this.place), neighbour(this.siblings, path, back, true, this.place)])]
        .filter((item): item is string => !!item && item !== path);
      for (const sibling of near) {
        if (!isImageDocument(sibling) || (this.entryOf.get(sibling)?.size ?? Infinity) > PRELOAD_LIMIT || this.library.peek(sibling)) continue;
        void this.library.load(sibling, undefined, () => this.options.desktop.readSiblingImage(path, sibling)).catch(() => {});
      }
      this.library.retain([path, ...near]);
    }, 100);
  }

  private watch(): void {
    const directory = this.active && this.path ? parentFolder(this.path) : null;
    if (directory === this.watched) return;
    this.watched = directory;
    this.options.desktop.files.watch(this.token, directory);
  }
  private async list(): Promise<void> {
    if (!this.path || this.dead) return;
    const request = ++this.listRequest;
    let entries: FolderEntry[] = [];
    try { entries = (await this.options.desktop.files.list(parentFolder(this.path))).entries; } catch { /* A folder that cannot be read has no pictures to step to. */ }
    if (request !== this.listRequest || this.dead) return;
    const before = this.siblings.indexOf(this.path);
    this.entries = entries;
    if (this.siblings.includes(this.path)) this.place = -1;
    else if (before >= 0) this.place = before;
  }
  /** What the file system says about the picture, for the information panel. */
  async describe(): Promise<void> {
    const path = this.path;
    const properties = await this.options.desktop.files.properties(path).catch(() => null);
    if (path === this.path && !this.dead) this.properties = properties;
  }

  say(text: string): void {
    this.notice = text;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => { this.notice = ''; }, NOTICE_MS);
  }
  /** The pointer is at this point of the window: enough travel shows the controls. */
  moved(x: number, y: number): void {
    const last = this.lastMove;
    if (last && Math.abs(last.x - x) < MOTION && Math.abs(last.y - y) < MOTION) return;
    this.lastMove = { x, y };
    this.reveal();
  }
  /** Show the controls, and hide them again once the pointer has rested off them with no menu of theirs open. */
  reveal(): void {
    this.chrome = true;
    clearTimeout(this.chromeTimer);
    this.chromeTimer = setTimeout(() => { if (!this.onControls && !this.popup) this.chrome = false; }, CHROME_MS);
  }
  /** The pointer came onto a control or left it. */
  hover(on: boolean): void {
    this.onControls = on;
    if (on) { this.chrome = true; clearTimeout(this.chromeTimer); } else this.reveal();
  }
  /** Open one of the controls' menus, or close the open one. */
  togglePopup(name: 'tools' | 'overview' | 'options' | null): void {
    this.popup = !name || this.popup === name ? null : name;
    this.reveal();
  }
  /** F7: the controls now, or none (gThumb Viewer.vala:829). */
  toggleControls(): void {
    clearTimeout(this.chromeTimer);
    this.popup = null; this.chrome = !this.chrome;
  }
  /** Alt with an arrow: a tenth of the view, half of it with Shift. False where the picture has nowhere to go that way. */
  scroll(dx: -1 | 0 | 1, dy: -1 | 0 | 1, page: boolean): boolean {
    const host = this.host;
    if (!host || !this.shown || (dx && !this.panX) || (dy && !this.panY)) return false;
    const share = page ? .5 : .1;
    host.scrollBy({ left: dx * host.clientWidth * share, top: dy * host.clientHeight * share });
    this.touched = true;
    return true;
  }
  private pan(direction: -1 | 1, page: boolean): boolean {
    return this.active && !this.editing && !this.dialog && this.scroll(direction, 0, page);
  }

  async setFullScreen(on: boolean): Promise<void> {
    if (on === this.fullscreen || this.dead) return;
    this.remember();
    if (!on) { this.showOwnsScreen = false; this.slideshow.stop(); }
    this.fullscreen = on;
    this.reveal();
    try { this.fullscreen = await this.options.desktop.setImageFullScreen(on); } catch { this.fullscreen = false; }
    void this.layout();
  }
  private showChanged(): void {
    this.playing = this.slideshow.active; this.paused = this.slideshow.paused;
    if (!this.slideshow.active && this.showOwnsScreen) { this.showOwnsScreen = false; void this.setFullScreen(false); }
  }
  /** A slideshow fills the screen, as Gwenview's and gThumb's do, and gives the window back when it ends. */
  toggleShow(): void {
    if (this.slideshow.active) { this.slideshow.stop(); return; }
    if (this.pictures.length < 2) return;
    this.showOwnsScreen = !this.fullscreen;
    void this.setFullScreen(true);
    this.slideshow.start(viewerPreferences.interval);
  }
  pauseShow(): void { this.slideshow.toggle(); }

  /** Copy as a picture viewer copies: the pixels as shown, and the file with them while it is not turned. */
  async copy(): Promise<void> {
    const { desktop } = this.options, shown = this.shown, path = this.path;
    const view = { rotation: this.orientation.rotation, mirror: this.orientation.mirror };
    try {
      // A picture that cannot be shown is still a file.
      if (!shown || shown.path !== path) { await desktop.files.setClipboard([path], false); this.say('File copied'); return; }
      if (await desktop.copyImage(path, view) === 'needs-pixels') await desktop.copyImage(path, view, await shownPixels(shown, view));
      this.say('Picture copied');
    } catch (cause) { this.say(errorReason(cause)); }
  }

  menuContext(): ImageMenuContext {
    const preferences = viewerPreferences;
    return { ready: !!this.shown, siblings: this.siblings.length > 1, zoom: menuZoom(this.zoom),
      canZoomIn: this.scale < MAX_SCALE * .999, canZoomOut: this.scale > MIN_SCALE * 1.001,
      fullscreen: this.fullscreen, slideshow: this.playing, loop: preferences.loop, interval: preferences.interval,
      thumbnails: preferences.thumbnails, information: preferences.information, background: preferences.background, transparency: preferences.transparency,
      editable: isEditableImage(this.path) };
  }
  /** The context menu, at a point of the window; without one, in the middle of the picture. */
  async menu(point?: Point): Promise<void> {
    const path = this.path, bounds = this.host?.getBoundingClientRect();
    if (!path || !bounds) return;
    const at = point ?? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
    try {
      const command = await this.options.desktop.showImageMenu(this.menuContext(), path, at);
      if (command && path === this.path && !this.dead) this.run(command);
    } catch (cause) { this.say(errorReason(cause)); }
  }

  run(command: ImageMenuCommand): void {
    const { desktop, actions } = this.options, preferences = viewerPreferences, path = this.path;
    const failed = (cause: unknown) => this.say(errorReason(cause));
    switch (command) {
      case 'previous': this.step(-1); return;
      case 'next': this.step(1); return;
      case 'first': this.edge(false); return;
      case 'last': this.edge(true); return;
      case 'zoom-best': this.setZoom('best'); return;
      case 'zoom-fit': this.setZoom('fit'); return;
      case 'zoom-max': this.setZoom('max'); return;
      case 'zoom-fill': this.setZoom('fill'); return;
      case 'zoom-width': this.setZoom('fit-width'); return;
      case 'zoom-height': this.setZoom('fit-height'); return;
      case 'zoom-50': this.setZoom(.5); return;
      case 'zoom-actual': this.setZoom(1); return;
      case 'zoom-200': this.setZoom(2); return;
      case 'zoom-300': this.setZoom(3); return;
      case 'zoom-in': this.zoomBy(1); return;
      case 'zoom-out': this.zoomBy(-1); return;
      case 'rotate-right': this.turn(rotated(this.orientation, 1)); return;
      case 'rotate-left': this.turn(rotated(this.orientation, -1)); return;
      case 'flip-horizontal': this.turn(flipped(this.orientation, 'horizontal')); return;
      case 'flip-vertical': this.turn(flipped(this.orientation, 'vertical')); return;
      case 'fullscreen': void this.setFullScreen(!this.fullscreen); return;
      case 'slideshow': this.toggleShow(); return;
      case 'copy-image': void this.copy(); return;
      // Main has written the path already.
      case 'copy-path': this.say('Path copied'); return;
      case 'rename': this.ask('rename'); return;
      case 'trash': this.ask('trash'); return;
      case 'open-external': void desktop.files.open(path).catch(failed); return;
      case 'reveal': void actions.openFolder(parentFolder(path), { selection: [path] }).catch(failed); return;
      case 'reveal-system': void desktop.files.revealInSystem(path).catch(failed); return;
      case 'edit': if (isEditableImage(path)) this.options.edit(); return;
      case 'slideshow-loop': preferences.loop = !preferences.loop; break;
      case 'thumbnails': preferences.thumbnails = !preferences.thumbnails; break;
      case 'information': preferences.information = !preferences.information; break;
      default: {
        const [kind, value] = command.split('-');
        if (kind === 'interval') { preferences.interval = slideshowInterval(Number(value)); this.slideshow.setInterval(preferences.interval); }
        else if (kind === 'background') preferences.background = IMAGE_BACKGROUNDS.find(item => item === value) ?? preferences.background;
        else if (kind === 'transparency') preferences.transparency = IMAGE_TRANSPARENCIES.find(item => item === value) ?? preferences.transparency;
      }
    }
    rememberViewerPreferences();
  }

  /** A key pressed while the viewer has the keyboard: focus inside `surface`, or nowhere at all. */
  key(event: KeyboardEvent, surface: HTMLElement): void {
    if (!this.active || !this.focused || this.editing || this.dialog || this.dead || event.defaultPrevented) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && target !== document.body && !surface.contains(target)) return;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    // A focused button answers Space and Enter itself.
    if (target?.closest('button') && (event.code === 'Space' || event.code === 'Enter')) return;
    const command = imageKey(event, { slideshow: this.playing, fullscreen: this.fullscreen });
    // Escape reaches the window twice: the key itself, then the application's command for it.
    if (!command || (command === 'leave' && !event.isTrusted)) return;
    event.preventDefault();
    this.act(command);
  }
  private act(command: ImageKeyCommand): void {
    switch (command) {
      case 'scroll-up': this.scroll(0, -1, false); return;
      case 'scroll-down': this.scroll(0, 1, false); return;
      case 'scroll-page-up': this.scroll(0, -1, true); return;
      case 'scroll-page-down': this.scroll(0, 1, true); return;
      case 'recenter': this.centerX = this.centerY = .5; this.touched = true; void this.layout(); return;
      case 'zoom-in-fast': this.zoomBy(1, true); return;
      case 'zoom-out-fast': this.zoomBy(-1, true); return;
      case 'controls': this.toggleControls(); return;
      case 'slideshow-pause': this.pauseShow(); return;
      // The first Escape ends a presentation (and the full screen it brought), the next one full screen.
      case 'leave': if (this.playing) this.slideshow.stop(); else void this.setFullScreen(false); return;
      case 'menu': void this.menu(); return;
      default: this.run(command);
    }
  }

  ask(kind: 'rename' | 'trash'): void {
    if (!this.path) return;
    // A running slideshow would put another picture under the question.
    if (this.playing && !this.paused) this.slideshow.toggle();
    this.dialogError = '';
    this.draft = imageName(this.path);
    this.dialog = kind;
  }
  async rename(): Promise<void> {
    const path = this.path, name = this.draft.trim();
    if (!name || name === imageName(path)) { this.dialog = null; return; }
    this.renaming = true;
    try { await this.options.actions.folderFiles.rename(path, name); this.dialog = null; }
    catch (cause) { this.dialogError = errorReason(cause); }
    finally { this.renaming = false; }
  }
  /** The next picture takes the tab first (removing a file closes the tabs that show it), then the file goes. */
  async trash(): Promise<void> {
    const path = this.path, next = afterRemoval(this.siblings, path), { folderFiles } = this.options.actions;
    this.dialog = null;
    let moved = false;
    try {
      moved = !!next && await this.navigate(next, 1);
      if (next && !moved) return;
      if ((await folderFiles.trash([path])).length) { this.say('Moved to Trash'); return; }
    } catch (cause) { this.say(errorReason(cause)); }
    // The file is still there: show it again.
    if (moved) void this.navigate(path, -1).catch(() => {});
  }
}
