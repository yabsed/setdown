import { CONTENT_ZOOM_PROPERTY } from '../../core/theme/typography';
import { appZoomStep } from '../../core/zoom';
import { ipcMain, WebContentsView } from 'electron';
import type { Rectangle, WebContents } from 'electron';
import type { AppCommand, PreviewBounds } from '../../protocol/desktop-api';
import {
  previewThemeBackground,
  type PreviewThemeAssets,
  type PreviewThemeId,
} from '../../core/preview/preview-preferences';
import { DEFERRED_HTML_SCRIPT_ID, INITIAL_HTML_TEMPLATE_ID } from '../../core/preview/preview-install';
import type { WindowState } from '../windows/window-state';
import { WorkspaceZoom, nativeZoomBounds } from '../windows/workspace-zoom';
import { ReviewPreparation } from './review-preparation';
import { PreviewPreparation } from './preview-preparation';
import { readPreviewBounds } from '../../protocol/preview-preparation';
import { PreviewHtmlStore } from './preview-html-store';
import type { MemoryPressure } from '../../core/memory/memory-policy';
import type { MemoryContext } from '../../protocol/memory';

export type PreviewViewState = {
  view: WebContentsView;
  ownerWebContentsId: number;
  pendingScrollPosition: { x: number; y: number } | null;
  pendingScrollRatio: number | null;
  appliedBounds: Rectangle | null;
};
type ResponsiveOwnerLayout = {
  viewport: Rectangle;
  area: Rectangle;
  previews: Map<string, { bounds: Rectangle; group: Rectangle }>;
};
type Options = {
  preload: string;
  cacheDirectory?: string;
  stateFor: (id: number) => WindowState | null;
  theme: () => PreviewThemeId;
  themeAssets: (theme: unknown) => PreviewThemeAssets;
  forgetTab: (tabId: string) => void;
};

const INITIAL_HTML = new RegExp(`(<template id="${INITIAL_HTML_TEMPLATE_ID}">)[\\s\\S]*?(</template>)`, 'i');
const DEFERRED_HTML = new RegExp(`(<script type="application/json" id="${DEFERRED_HTML_SCRIPT_ID}">)[\\s\\S]*?(</script>)`, 'i');

export class PreviewManager {
  private readonly backgrounds = new Map<number, Array<{ tabId: string; bounds: PreviewBounds }>>();
  private readonly foregrounds = new Map<number, { tabId: unknown; bounds: PreviewBounds | null }>();
  private readonly suspendedOwners = new Set<number>();
  private readonly responsiveLayouts = new Map<number, ResponsiveOwnerLayout>();
  readonly views = new Map<string, PreviewViewState>();
  readonly zoom = new WorkspaceZoom();
  private readonly documents: PreviewHtmlStore;
  private allowSpares = true;
  private readonly touched = new Map<string, number>();
  private readonly busy = new Map<string, number>();
  private readonly waiters = new Map<string, (error?: string) => void>();
  private readonly spares = new Map<number, { view: WebContentsView; ready: boolean }>();
  private readonly navigating = new Map<WebContentsView, symbol>();
  private readonly themes = new Map<number, PreviewThemeId>();
  private readonly failures = new Map<string, number>();
  private readonly preparation = new PreviewPreparation();
  private readonly reviews = new ReviewPreparation({
    views: this.views,
    applyBounds: (preview, bounds) => this.applyCssBounds(preview, bounds),
    navigating: (preview) => this.navigating.has(preview.view),
  });
  private warmup: { url: string; themeId: PreviewThemeId } | null = null;

  private readingMenu?: (tabId: string, contents: WebContents, params: Electron.ContextMenuParams, state: WindowState, valid: () => boolean) => void;
  setReadingMenu(handler: NonNullable<PreviewManager['readingMenu']>) { this.readingMenu = handler; }
  constructor(private readonly options: Options) { this.documents = new PreviewHtmlStore(undefined, options.cacheDirectory); }

  leaseDocument(url: string) { return this.documents.lease(url.split('/').pop()!); }
  html(token: string) { return this.documents.get(token); }
  get memoryStats() { return { previews: this.views.size, previewSpares: this.spares.size, previewHtmlBytes: this.documents.bytes }; }
  touch(tabId: string) { this.touched.set(tabId, Date.now()); }
  hold(tabId: string) {
    this.touch(tabId); this.busy.set(tabId, (this.busy.get(tabId) ?? 0) + 1);
    return () => { const count = (this.busy.get(tabId) ?? 1) - 1; if (count) this.busy.set(tabId, count); else this.busy.delete(tabId); if (this.views.has(tabId)) this.touch(tabId); };
  }
  dispose() { this.documents.disposeOnExit(); }

  reclaim(pressure: MemoryPressure, contexts: Map<number, MemoryContext>): void {
    this.allowSpares = pressure === 'normal';
    if (!this.allowSpares) for (const owner of this.spares.keys()) this.discardSpare(owner);
    const now = Date.now(), idle = pressure === 'critical' ? 30_000 : pressure === 'moderate' ? 120_000 : 600_000;
    for (const [id, preview] of this.views) {
      const context = contexts.get(preview.ownerWebContentsId);
      // Both Git buffers share one logical tab. Preserve the pair while either
      // buffer is visible, warm, navigating or preparing.
      const parent = id.match(/^git-diff:(.*):[ab]$/)?.[1] ?? id;
      const peers = parent === id ? [id] : [`git-diff:${parent}:a`, `git-diff:${parent}:b`];
      if (!context || context.visible.includes(parent) || context.protected.includes(parent)
        || peers.some(peer => {
          const item = this.views.get(peer);
          return item && (this.busy.has(peer) || item.view.getVisible() || this.navigating.has(item.view)
            || now - (this.touched.get(peer) ?? now) < idle);
        })) continue;
      const owner = this.options.stateFor(preview.ownerWebContentsId);
      this.destroy(preview.ownerWebContentsId, id, true);
      owner?.window.webContents.send('preview:message', { tabId: id, message: { type: 'marktex:discarded' } });
    }
    this.trimDocuments(pressure !== 'normal');
  }
  private trimDocuments(pressure = false) {
    const tokens = new Set([...this.views.values()].map(p => p.view.webContents.getURL().split('/').pop()!));
    for (const spare of this.spares.values()) if (!spare.view.webContents.isDestroyed()) tokens.add(spare.view.webContents.getURL().split('/').pop()!);
    if (this.warmup) tokens.add(this.warmup.url.split('/').pop()!);
    this.documents.trim(tokens, pressure);
  }

  storeDocument(template: string, themeId?: PreviewThemeId) {
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.documents.put(token, template);
    if (themeId) this.rememberWarmup(template, themeId);
    return `marktex-preview://document/${token}`;
  }

  private rememberWarmup(template: string, themeId: PreviewThemeId) {
    const blank = template.replace(INITIAL_HTML, '$1$2').replace(DEFERRED_HTML, '$1$2')
      .replace(/(<body\b[^>]*\bdata-html=")[^"]*(")/i, '$1$2');
    if (blank === template) return;
    const token = `warmup-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.documents.put(token, blank);
    this.warmup = { url: `marktex-preview://document/${token}`, themeId };
  }

  private readonly contentZoom = new WeakMap<WebContentsView, number>();
  /** A document at 100% needs no property; skip the round trip on that (default) path. */
  private publishContentZoom(view: WebContentsView, factor: number): void {
    const contents = view.webContents;
    if (contents.isDestroyed() || !Number.isFinite(factor) || factor <= 0) return;
    if (factor === 1 && (this.contentZoom.get(view) ?? 1) === 1) return;
    this.contentZoom.set(view, factor);
    void contents.executeJavaScript(`document.documentElement.style.setProperty(${JSON.stringify(CONTENT_ZOOM_PROPERTY)}, ${JSON.stringify(String(factor))})`, true)
      .catch(() => { /* A navigating or closing view republishes after its next load. */ });
  }

  private createView() {
    const view = new WebContentsView({ webPreferences: {
      preload: this.options.preload, contextIsolation: true, nodeIntegration: false, sandbox: true,
    } });
    const tabFactor = () => {
      const id = [...this.views].find(([, entry]) => entry.view === view)?.[0];
      return id ? this.zoom.tabFactor(id) : 1;
    };
    // After every zoom application and document load, tell the document its tab
    // zoom so the reading column keeps its on-screen width (render-worker.ts).
    this.zoom.track(view.webContents, () => this.publishContentZoom(view, tabFactor()), tabFactor);
    view.setBackgroundColor(previewThemeBackground(this.options.theme()));
    view.setVisible(false);
    const contents = view.webContents;
    contents.on('render-process-gone', (_event, details) => this.failed(view, details.reason));
    contents.on('context-menu', (_event, params) => {
      if (contents.isDestroyed() || !view.getVisible()) return;
      const found = [...this.views].find(([, entry]) => entry.view === view);
      const state = found && this.options.stateFor(found[1].ownerWebContentsId);
      if (!found || !state) return;
      const [tabId, entry] = found, url = contents.getURL();
      this.readingMenu?.(tabId, contents, params, state, () => !contents.isDestroyed() && contents.getURL() === url
        && this.views.get(tabId) === entry && entry.ownerWebContentsId === state.webContentsId
        && view.getVisible() && !state.window.isDestroyed());
    });
    view.webContents.on('focus', () => {
      this.returnFocusFromHiddenView(view);
      this.keyboardIn(view);
    });
    return view;
  }

  /** Tell the shell that this visible preview holds the keyboard. The shell hears of a native
   * view's keyboard only from main: when the window system gives the view focus, and again before
   * every command that reaches the shell while the view has it. In between, the shell may have made
   * another group its active one, and it applies a command to its active tab. */
  private keyboardIn(view: WebContentsView) {
    if (!view.getVisible()) return;
    const entry = Array.from(this.views.entries()).find(([, preview]) => preview.view === view);
    if (entry) this.options.stateFor(entry[1].ownerWebContentsId)?.window.webContents.send('preview:message', {
      tabId: entry[0], message: { source: 'crossnote', type: 'marktex:focus' },
    });
  }

  /** Say so again if one of this window's visible previews holds the keyboard (see keyboardIn). */
  announceKeyboard(ownerId: number): boolean {
    for (const entry of this.views.values()) {
      const contents = entry.view.webContents;
      if (entry.ownerWebContentsId !== ownerId || contents.isDestroyed() || !entry.view.getVisible() || !contents.isFocused()) continue;
      this.keyboardIn(entry.view);
      return true;
    }
    return false;
  }

  private failed(view: WebContentsView, reason: string) {
    const found = [...this.views].find(([, entry]) => entry.view === view);
    if (!found) {
      const spare = [...this.spares].find(([, entry]) => entry.view === view);
      if (spare) this.discardSpare(spare[0], true);
      return;
    }
    const [tabId, preview] = found, owner = this.options.stateFor(preview.ownerWebContentsId);
    const parent = tabId.match(/^git-diff:(.*):[ab]$/)?.[1];
    const key = parent ?? tabId, now = Date.now();
    const retry = now - (this.failures.get(key) ?? 0) > 30_000;
    this.failures.delete(key); this.failures.set(key, now);
    while (this.failures.size > 128) this.failures.delete(this.failures.keys().next().value!);
    for (const id of parent ? [`git-diff:${parent}:a`, `git-diff:${parent}:b`] : [tabId]) this.destroy(preview.ownerWebContentsId, id, true);
    if (owner && !owner.window.isDestroyed()) owner.window.webContents.send('preview:message', {
      tabId, message: { type: 'marktex:discarded', failure: `The preview process stopped (${reason}).`, retry },
    });
  }

  private returnFocusFromHiddenView(view: WebContentsView) {
    if (view.getVisible()) return;
    const preview = Array.from(this.views.values()).find((candidate) => candidate.view === view);
    const spareOwnerId = Array.from(this.spares.entries()).find(([, candidate]) => candidate.view === view)?.[0];
    const ownerId = preview?.ownerWebContentsId ?? spareOwnerId;
    const owner = ownerId === undefined ? null : this.options.stateFor(ownerId)?.window;
    if (!owner || owner.isDestroyed() || !owner.isFocused()
      || owner.webContents.isDestroyed() || owner.webContents.isFocused()) return;
    owner.webContents.focus();
    setImmediate(() => {
      if (!view.webContents.isDestroyed() && !view.getVisible()
        && view.webContents.isFocused() && owner.isFocused()
        && !owner.webContents.isDestroyed()) owner.webContents.focus();
    });
  }

  ensureSpare(ownerId: number) {
    if (!this.allowSpares) return;
    const warmup = this.warmup;
    if (!warmup || this.spares.has(ownerId)) return;
    const owner = this.options.stateFor(ownerId)?.window;
    if (!owner || owner.isDestroyed()) return;
    while (this.spares.size >= 2) this.discardSpare(this.spares.keys().next().value!);
    const view = this.createView();
    const spare = { view, ready: false };
    this.spares.set(ownerId, spare);
    this.loadURL(view, warmup.url, ownerId).then(() => {
      if (this.spares.get(ownerId) !== spare || view.webContents.isDestroyed()) return;
      this.markTheme(view.webContents, warmup.themeId);
      // A theme command sent during initial navigation can precede the runtime.
      // Reconcile the current theme before this hidden view can be adopted.
      this.syncTheme(view, this.options.theme());
      spare.ready = true;
    }).catch(() => {
      if (this.spares.get(ownerId) === spare) this.spares.delete(ownerId);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    });
  }

  discardSpare(ownerId: number, deferClose = false) {
    const spare = this.spares.get(ownerId);
    if (!spare) return;
    this.spares.delete(ownerId);
    const close = () => { if (!spare.view.webContents.isDestroyed()) spare.view.webContents.close(); };
    if (deferClose) setImmediate(close); else close();
  }

  private takeSpare(ownerId: number) {
    const spare = this.spares.get(ownerId);
    if (!spare?.ready || spare.view.webContents.isDestroyed() || spare.view.webContents.isCrashed?.()) return null;
    this.spares.delete(ownerId);
    return spare.view;
  }

  create(ownerId: number, tabId: unknown) {
    if (typeof tabId !== 'string' || this.views.has(tabId)) return;
    const owner = this.options.stateFor(ownerId);
    if (!owner) return;
    this.touch(tabId);
    const view = this.takeSpare(ownerId) ?? this.createView();
    if (/^git-diff:.*:[ab]$/.test(tabId)) this.preparation.review(view);
    view.setBackgroundColor(previewThemeBackground(this.options.theme()));
    view.setVisible(false);
    // A fresh view is attached only after its initial navigation has completed.
    setImmediate(() => this.ensureSpare(ownerId));
    this.views.set(tabId, { view, ownerWebContentsId: ownerId,
      pendingScrollPosition: null, pendingScrollRatio: null, appliedBounds: null });
    view.webContents.setZoomFactor(this.zoom.factor * this.zoom.tabFactor(tabId));
    this.publishContentZoom(view, this.zoom.tabFactor(tabId));
    view.webContents.on('before-input-event', (event, input) => {
      const preview = this.views.get(tabId);
      const state = preview && this.options.stateFor(preview.ownerWebContentsId);
      if (!state || input.type !== 'keyDown' || input.isComposing) return;
      const zoomStep = appZoomStep(input);
      if (zoomStep !== undefined) {
        event.preventDefault();
        this.zoom.change(zoomStep);
        return;
      }
      const key = input.key.toLowerCase();
      // The key was pressed in this preview, so the shell must apply it to this preview's tab.
      const forward = (channel: 'app:command' | 'preview:open-find', payload: string) => {
        event.preventDefault(); this.keyboardIn(view);
        state.window.webContents.focus(); state.window.webContents.send(channel, payload);
      };
      if ((input.control || input.meta) && !input.alt && key === 't') forward('app:command', 'new-web-tab' satisfies AppCommand);
      else if (input.alt && !input.control && !input.meta && (key === 'arrowleft' || key === 'arrowright')) {
        forward('app:command', (key === 'arrowleft' ? 'navigate-back' : 'navigate-forward') satisfies AppCommand);
      } else if (input.key === 'Escape') forward('app:command', 'escape' satisfies AppCommand);
      // A rendered review pane has no search of its own: it keeps the keyboard instead of giving it away for nothing.
      else if (key === 'f' && (input.control || input.meta) && !input.alt && !/^git-diff:.*:[ab]$/.test(tabId)) forward('preview:open-find', tabId);
    });
  }

  /** Preserve IME isolation for initial navigation; warm Git updates avoid it. */
  async loadURL(view: WebContentsView, url: string, ownerId: number): Promise<void> {
    const owner = this.options.stateFor(ownerId)?.window;
    if (!owner || owner.isDestroyed() || view.webContents.isDestroyed()) throw new Error('The preview owner was closed.');
    const token = Symbol('preview-navigation');
    this.navigating.set(view, token);
    this.preparation.navigationStarted(view);
    const hidden = !view.getVisible();
    if (hidden && owner.contentView.children.includes(view)) owner.contentView.removeChildView(view);
    const release = this.documents.lease(url.split('/').pop()!);
    try {
      await view.webContents.loadURL(url);
      const stillOwned = this.spares.get(ownerId)?.view === view
        || Array.from(this.views.values()).some((preview) => preview.view === view && preview.ownerWebContentsId === ownerId);
      if (this.navigating.get(view) !== token || !stillOwned || view.webContents.isDestroyed()
        || owner.isDestroyed() || this.options.stateFor(ownerId)?.window !== owner) return;
      if (hidden && !owner.contentView.children.includes(view)) owner.contentView.addChildView(view);
      this.navigating.delete(view);
      const preview = Array.from(this.views.values()).find((entry) => entry.view === view);
      if (preview?.appliedBounds) {
        this.preparation.synchronize(view, preview.appliedBounds, false);
      }
    } finally {
      release(); this.trimDocuments();
      if (this.navigating.get(view) === token) this.navigating.delete(view);
    }
  }

  setBackgrounds(ownerId: number, value: unknown) {
    this.updateBackgrounds(ownerId, value);
    const foreground = this.foregrounds.get(ownerId);
    this.show(ownerId, foreground?.tabId ?? null, foreground?.bounds ?? null);
  }

  private updateBackgrounds(ownerId: number, value: unknown) {
    if (!Array.isArray(value)) return;
    const entries = value.slice(0, 64).flatMap(entry => {
      const bounds = readPreviewBounds(entry?.bounds);
      const preview = this.views.get(entry?.tabId);
      return bounds && preview?.ownerWebContentsId === ownerId ? [{ tabId: entry.tabId as string, bounds }] : [];
    });
    this.backgrounds.set(ownerId, entries);
  }

  layout(ownerId: number, tabId: unknown, bounds: PreviewBounds | null, backgrounds: unknown, guide: unknown = undefined) {
    this.updateBackgrounds(ownerId, backgrounds);
    this.updateResponsiveLayout(ownerId, guide);
    this.show(ownerId, tabId, bounds);
    const owner = this.options.stateFor(ownerId)?.window;
    if (owner && !owner.isDestroyed()) {
      const [width, height] = owner.getContentSize();
      this.resizeOwner(ownerId, width, height);
    }
  }

  private updateResponsiveLayout(ownerId: number, value: unknown) {
    if (!value || typeof value !== 'object') { this.responsiveLayouts.delete(ownerId); return; }
    const candidate = value as { viewport?: { width?: unknown; height?: unknown }; area?: unknown; previews?: unknown };
    const viewportWidth = Number(candidate.viewport?.width);
    const viewportHeight = Number(candidate.viewport?.height);
    const area = readPreviewBounds(candidate.area);
    const owner = this.options.stateFor(ownerId)?.window;
    if (!owner || !Number.isFinite(viewportWidth) || viewportWidth <= 0
      || !Number.isFinite(viewportHeight) || viewportHeight <= 0 || !area
      || !Array.isArray(candidate.previews)) {
      this.responsiveLayouts.delete(ownerId);
      return;
    }
    const factor = owner.webContents.getZoomFactor?.() ?? 1;
    const previews = new Map<string, { bounds: Rectangle; group: Rectangle }>();
    for (const entry of candidate.previews.slice(0, 64)) {
      const tabId = typeof entry?.tabId === 'string' ? entry.tabId : null;
      const bounds = readPreviewBounds(entry?.bounds);
      const group = readPreviewBounds(entry?.group);
      const preview = tabId ? this.views.get(tabId) : null;
      if (!tabId || !bounds || !group || preview?.ownerWebContentsId !== ownerId) continue;
      previews.set(tabId, { bounds: nativeZoomBounds(bounds, factor), group: nativeZoomBounds(group, factor) });
    }
    this.responsiveLayouts.set(ownerId, {
      viewport: nativeZoomBounds({ x: 0, y: 0, width: viewportWidth, height: viewportHeight }, factor),
      area: nativeZoomBounds(area, factor),
      previews,
    });
  }

  /** A fullscreen web page temporarily owns presentation, not preview state. */
  suspendPresentation(ownerId: number, suspended: boolean) {
    if (this.suspendedOwners.has(ownerId) === suspended) return;
    if (suspended) {
      this.suspendedOwners.add(ownerId);
      for (const preview of this.views.values()) if (preview.ownerWebContentsId === ownerId
        && !preview.view.webContents.isDestroyed() && preview.view.getVisible()) preview.view.setVisible(false);
    } else {
      this.suspendedOwners.delete(ownerId);
      const foreground = this.foregrounds.get(ownerId);
      this.show(ownerId, foreground?.tabId ?? null, foreground?.bounds ?? null);
    }
  }

  show(ownerId: number, tabId: unknown, bounds: PreviewBounds | null) {
    this.foregrounds.set(ownerId, { tabId, bounds });
    if (this.suspendedOwners.has(ownerId)) return;
    const owner = this.options.stateFor(ownerId)?.window;
    if (!owner || owner.isDestroyed()) return;
    const target = typeof tabId === 'string' ? this.views.get(tabId) : undefined;
    if (target?.view.webContents.isCrashed?.()) { this.failed(target.view, 'crashed'); return; }
    const shown = target?.ownerWebContentsId === ownerId && !target.view.webContents.isDestroyed()
      ? target : undefined;
    const validBounds = readPreviewBounds(bounds);
    const ready = shown && validBounds && !this.navigating.has(shown.view) ? shown : undefined;
    // Only retain the same review's front while its A/B sibling is navigating.
    // A tab switch, Source mode, invalid bounds or a foreign owner must hide it.
    const pendingReview = shown && validBounds && !ready && typeof tabId === 'string'
      && /^git-diff:.*:[ab]$/.test(tabId) ? tabId.slice(0, -1) : null;

    if (ready && bounds) {
      this.touch(String(tabId));
      this.applyCssBounds(ready, bounds);
      if (!ready.view.getVisible()) {
        ready.view.setBackgroundColor(previewThemeBackground(this.options.theme()));
        // Preserve the warm view's native identity and hierarchy on Esc.
        if (!owner.contentView.children.includes(ready.view)) owner.contentView.addChildView(ready.view);
        ready.view.setVisible(true);
      }
    }

    const retained = new Set<PreviewViewState>();
    for (const entry of this.backgrounds.get(ownerId) ?? []) {
      this.touch(entry.tabId);
      const preview = this.views.get(entry.tabId);
      if (preview?.view.webContents.isCrashed?.()) { this.failed(preview.view, 'crashed'); continue; }
      if (!preview || preview === ready || preview.ownerWebContentsId !== ownerId
        || preview.view.webContents.isDestroyed() || this.navigating.has(preview.view)) continue;
      this.applyCssBounds(preview, entry.bounds);
      if (!owner.contentView.children.includes(preview.view)) owner.contentView.addChildView(preview.view);
      if (!preview.view.getVisible()) {
        preview.view.setVisible(true);
        preview.view.webContents.send('preview:command', { command: 'marktex:resume-hydration' });
      }
      retained.add(preview);
      this.restoreScroll(preview);
    }

    // Request the replacement before hiding the old native view. This removes
    // the hide-first gap, but is NOT a Chromium paint/presentation fence.
    let hiddenFocusedView = false;
    for (const [id, preview] of this.views) {
      if (preview.ownerWebContentsId !== ownerId || preview === ready || retained.has(preview)
        || preview.view.webContents.isDestroyed() || !preview.view.getVisible()) continue;
      if (pendingReview && /^git-diff:.*:[ab]$/.test(id) && id.slice(0, -1) === pendingReview) continue;
      hiddenFocusedView ||= preview.view.webContents.isFocused();
      preview.view.setVisible(false);
    }
    if (hiddenFocusedView && owner.isFocused() && !owner.webContents.isDestroyed()) owner.webContents.focus();
    if (!ready) return;
    this.restoreScroll(ready);
    ready.view.webContents.send('preview:command', { command: 'marktex:resume-hydration' });
  }

  /** The single CSS -> DIP entry point for prime, prepare and show. */
  private applyCssBounds(preview: PreviewViewState, raw: unknown) {
    const bounds = readPreviewBounds(raw);
    if (!bounds) return;
    this.applyBounds(preview, nativeZoomBounds(bounds,
      this.options.stateFor(preview.ownerWebContentsId)?.window.webContents.getZoomFactor?.() ?? 1));
  }

  applyBounds(preview: PreviewViewState, bounds: Rectangle) {
    // Hidden preparation and presentation must use the same clipped DIP box.
    // Even a one-pixel height change invalidates styles throughout a math page.
    bounds = { ...bounds, x: Math.max(0, bounds.x), y: Math.max(0, bounds.y) };
    const owner = this.options.stateFor(preview.ownerWebContentsId)?.window;
    if (owner && !owner.isDestroyed()) {
      const [width, height] = owner.getContentSize();
      bounds = { ...bounds, width: Math.max(1, Math.min(bounds.width, width - bounds.x)),
        height: Math.max(1, Math.min(bounds.height, height - bounds.y)) };
    }
    const previous = preview.appliedBounds;
    if (previous && previous.x === bounds.x && previous.y === bounds.y
      && previous.width === bounds.width && previous.height === bounds.height) {
      this.preparation.synchronize(preview.view, bounds, this.navigating.has(preview.view));
      return;
    }
    preview.view.setBounds(bounds);
    preview.appliedBounds = bounds;
    this.preparation.synchronize(preview.view, bounds, this.navigating.has(preview.view));
  }

  prepareReviewViewport(ownerId: number, tabId: string, revision: number): Promise<void> {
    return this.reviews.prepare(ownerId, tabId, revision);
  }

  restoreScroll(preview: PreviewViewState) {
    const owner = this.options.stateFor(preview.ownerWebContentsId)?.window;
    const scroll = preview.pendingScrollPosition;
    if (!owner?.isVisible() || !scroll || !preview.view.getVisible()) return;
    preview.pendingScrollPosition = null;
    const ratio = preview.pendingScrollRatio;
    preview.pendingScrollRatio = null;
    void preview.view.webContents.executeJavaScript(`new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const maximum = Math.max(0, document.documentElement.scrollHeight - innerHeight);
        const ratioY = Number.isFinite(${JSON.stringify(ratio)}) ? maximum * ${JSON.stringify(ratio)} : 0;
        window.scrollTo(${JSON.stringify(scroll.x)}, Math.max(${JSON.stringify(scroll.y)}, ratioY));
        window.__setdownTransferScroll = { ...(window.__setdownTransferScroll || {}), restoredX: window.scrollX, restoredY: window.scrollY };
        resolve();
      }));
    })`);
  }

  async capture(ownerId: number, tabId: unknown) {
    const preview = this.views.get(String(tabId));
    if (!preview || preview.ownerWebContentsId !== ownerId
      || !preview.view.getVisible() || preview.view.webContents.isCrashed()) return null;
    const image = await preview.view.webContents.capturePage();
    return image.isEmpty() ? null : image.toDataURL();
  }

  command(ownerId: number, tabId: unknown, message: Record<string, unknown>) {
    if (typeof tabId === 'string' && /^git-diff:.*:[ab]$/.test(tabId)
      && message?.command === 'marktex:prime-review') this.create(ownerId, tabId);
    const preview = this.views.get(String(tabId));
    if (!preview || preview.ownerWebContentsId !== ownerId) return;
    if (message?.command === 'marktex:focus-preview') {
      if (preview.view.getVisible()) preview.view.webContents.focus();
      return;
    }
    if (message?.command === 'marktex:prime-document') {
      const bounds = readPreviewBounds(message.bounds);
      if (!bounds || !this.preparation.primeDocument(preview.view)) return;
      this.applyCssBounds(preview, bounds);
      return;
    }
    if (this.reviews.command(ownerId, String(tabId), message)) return;
    if (message?.command === 'marktex:apply-theme') {
      const assets = this.options.themeAssets(message.themeId);
      preview.view.setBackgroundColor(assets.backgroundColor);
      preview.view.webContents.send('preview:command', { command: 'marktex:apply-theme', ...assets, hidden: !preview.view.getVisible() });
      this.markTheme(preview.view.webContents, assets.themeId);
    } else preview.view.webContents.send('preview:command', message);
  }

  destroy(ownerId: number, tabId: unknown, deferClose = false) {
    if (typeof tabId !== 'string') return;
    const preview = this.views.get(tabId);
    if (!preview || preview.ownerWebContentsId !== ownerId) return;
    this.reviews.forget(tabId);
    for (const [key, finish] of this.waiters) if (key.startsWith(`${tabId}:`)) finish('Preview closed during installation.');
    const owner = this.options.stateFor(ownerId)?.window;
    if (owner && !owner.isDestroyed() && owner.contentView.children.includes(preview.view)) owner.contentView.removeChildView(preview.view);
    this.navigating.delete(preview.view);
    this.views.delete(tabId);
    // Leave the native render-process-gone stack before destroying its contents.
    const close = () => { if (!preview.view.webContents.isDestroyed()) preview.view.webContents.close(); };
    if (deferClose) setImmediate(close); else close();
    this.touched.delete(tabId);
    this.options.forgetTab(tabId);
  }

  receive(senderId: number, message: Record<string, unknown>) {
    const found = Array.from(this.views.entries()).find(([, preview]) => preview.view.webContents.id === senderId);
    if (!found) return;
    const [tabId, preview] = found;
    // What a person did in this preview (a double-click to edit, find) is applied by the shell to
    // its active tab, like a forwarded key: this preview is where the person is (see keyboardIn).
    if (message.gesture === true) this.keyboardIn(preview.view);
    this.reviews.receive(tabId, message);
    if (message.type === 'marktex:html-updated') {
      this.waiters.get(`${tabId}:${Math.max(0, Number(message.revision) || 0)}`)?.(
        typeof message.error === 'string' ? message.error : undefined);
    }
    this.options.stateFor(preview.ownerWebContentsId)?.window.webContents.send('preview:message', { tabId, message });
  }

  waitForUpdate(tabId: string, revision: number, strict = false) {
    const key = `${tabId}:${revision}`;
    this.waiters.get(key)?.('Preview installation was superseded.');
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.waiters.delete(key);
        reject(new Error(`${strict ? 'Git preview' : 'Preview'} installation did not acknowledge.`));
      }, 5000);
      this.waiters.set(key, (error) => {
        clearTimeout(timeout);
        this.waiters.delete(key);
        if (error) reject(new Error(error)); else resolve();
      });
    });
  }

  markTheme(contents: WebContents, themeId: PreviewThemeId) {
    if (contents.isDestroyed()) return;
    if (!this.themes.has(contents.id)) contents.once('destroyed', () => this.themes.delete(contents.id));
    this.themes.set(contents.id, themeId);
  }

  syncTheme(view: WebContentsView, themeId: PreviewThemeId) {
    const contents = view.webContents;
    if (contents.isDestroyed() || this.themes.get(contents.id) === themeId) return;
    const assets = this.options.themeAssets(themeId);
    view.setBackgroundColor(assets.backgroundColor);
    contents.send('preview:command', { command: 'marktex:apply-theme', ...assets, hidden: !view.getVisible() });
    this.markTheme(contents, assets.themeId);
  }

  setTheme(themeId: PreviewThemeId) { for (const spare of this.spares.values()) this.syncTheme(spare.view, themeId); }

  resizeOwner(ownerId: number, contentWidth: number, contentHeight: number) {
    const layout = this.responsiveLayouts.get(ownerId);
    if (!layout || layout.area.width <= 0 || layout.area.height <= 0) return;
    const rightInset = Math.max(0, layout.viewport.width - layout.area.x - layout.area.width);
    const bottomInset = Math.max(0, layout.viewport.height - layout.area.y - layout.area.height);
    const area = {
      x: layout.area.x,
      y: layout.area.y,
      width: Math.max(1, contentWidth - layout.area.x - rightInset),
      height: Math.max(1, contentHeight - layout.area.y - bottomInset),
    };
    for (const [tabId, rule] of layout.previews) {
      const preview = this.views.get(tabId);
      if (!preview || preview.ownerWebContentsId !== ownerId || !preview.view.getVisible()) continue;
      const leftRatio = (rule.group.x - layout.area.x) / layout.area.width;
      const topRatio = (rule.group.y - layout.area.y) / layout.area.height;
      const rightRatio = (rule.group.x + rule.group.width - layout.area.x) / layout.area.width;
      const bottomRatio = (rule.group.y + rule.group.height - layout.area.y) / layout.area.height;
      const group = {
        x: Math.round(area.x + leftRatio * area.width),
        y: Math.round(area.y + topRatio * area.height),
        right: Math.round(area.x + rightRatio * area.width),
        bottom: Math.round(area.y + bottomRatio * area.height),
      };
      const leftInset = rule.bounds.x - rule.group.x;
      const topInset = rule.bounds.y - rule.group.y;
      const rightInset = rule.group.x + rule.group.width - rule.bounds.x - rule.bounds.width;
      const bottomInset = rule.group.y + rule.group.height - rule.bounds.y - rule.bounds.height;
      const x = group.x + leftInset;
      const y = group.y + topInset;
      this.applyBounds(preview, { x, y,
        width: Math.max(1, group.right - rightInset - x),
        height: Math.max(1, group.bottom - bottomInset - y),
      });
    }
  }

  closeOwner(ownerId: number) {
    this.suspendedOwners.delete(ownerId);
    this.zoom.closeOwner(ownerId);
    this.backgrounds.delete(ownerId);
    this.foregrounds.delete(ownerId);
    this.responsiveLayouts.delete(ownerId);
    this.discardSpare(ownerId);
    for (const [tabId, preview] of this.views) {
      if (preview.ownerWebContentsId !== ownerId) continue;
      this.reviews.forget(tabId);
      preview.view.webContents.close();
      this.views.delete(tabId);
      this.touched.delete(tabId);
      this.options.forgetTab(tabId);
    }
  }

  registerIpc() {
    ipcMain.on('workspace:zoom-tabs', (event, ids: unknown, active: unknown, files: unknown, programs: unknown) => {
      if (this.options.stateFor(event.sender.id) && event.senderFrame === event.sender.mainFrame) this.zoom.context(event.sender.id, ids, active, files, programs);
    });
    ipcMain.handle('workspace:initialize-tab-zoom', (event, id: unknown, file: unknown) => {
      if (!this.options.stateFor(event.sender.id) || event.senderFrame !== event.sender.mainFrame
        || typeof id !== 'string' || !id || id.length >= 256
        || typeof file !== 'string' || !file || file.length >= 32768) return;
      this.zoom.initializeTab(id, file);
      return this.zoom.snapshot;
    });
    ipcMain.handle('workspace:zoom-state', (event) => {
      if (!this.options.stateFor(event.sender.id) || event.senderFrame !== event.sender.mainFrame) return;
      return this.zoom.snapshot;
    });
    ipcMain.handle('workspace:set-tab-zoom', (event, percent: unknown, tabId: unknown) => {
      if (event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame) return;
      const state = this.options.stateFor(event.sender.id);
      if (!state || state.window.isDestroyed() || !state.window.isVisible()
        || typeof tabId !== 'string' || !this.zoom.ownsTab(event.sender.id, tabId)) return;
      this.zoom.changeTab(tabId, { percent });
      return this.zoom.tabFactor(tabId) * 100;
    });
    for (const scope of ['app', 'text', 'terminal'] as const) {
      ipcMain.on(scope === 'app' ? 'workspace:zoom' : scope === 'text' ? 'workspace:text-zoom' : 'workspace:terminal-zoom', (event, steps: unknown, tabId?: unknown) => {
        if (event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame) return;
        const direct = this.options.stateFor(event.sender.id);
        const visible = direct ? null : Array.from(this.views.values()).find((preview) =>
          preview.view.webContents === event.sender && preview.view.getVisible());
        const state = direct ?? (visible ? this.options.stateFor(visible.ownerWebContentsId) : null);
        if (!state || state.window.isDestroyed() || !state.window.isVisible()) return;
        if (scope === 'app') this.zoom.change(steps);
        else {
          const nativeId = visible ? [...this.views].find(([, entry]) => entry === visible)?.[0] : null;
          const id = nativeId ?? (typeof tabId === 'string' ? tabId : this.zoom.activeTab(state.webContentsId));
          if (id && (nativeId || this.zoom.ownsTab(state.webContentsId, id))) {
            this.zoom.changeTab(id, steps);
          }
        }
      });
    }
    ipcMain.on('preview:create', (event, tabId) => this.create(event.sender.id, tabId));
    ipcMain.on('preview:backgrounds', (event, entries) => this.setBackgrounds(event.sender.id, entries));
    ipcMain.on('preview:show', (event, { tabId, bounds, backgrounds, layout }) => {
      if (backgrounds === undefined && layout === undefined) {
        this.responsiveLayouts.delete(event.sender.id);
        this.show(event.sender.id, tabId, bounds);
      } else this.layout(event.sender.id, tabId, bounds, backgrounds, layout);
    });
    ipcMain.handle('preview:capture', (event, tabId) => this.capture(event.sender.id, tabId));
    ipcMain.on('preview:command', (event, { tabId, message }) => this.command(event.sender.id, tabId, message));
    ipcMain.on('preview:destroy', (event, tabId) => this.destroy(event.sender.id, tabId));
    ipcMain.on('preview:message', (event, message) => this.receive(event.sender.id, message));
  }
}
