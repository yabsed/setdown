import { utilityProcess } from 'electron';
import path from 'node:path';
import type { GitDiff, GitDiffPreviewResult, RenderResult } from '../../protocol/desktop-api';
import { applyTextRevision } from '../../core/document/document-state';
import type { PreviewBlockPatch } from '../../core/preview/preview-blocks';
import { normalizePreviewTheme, previewThemeBackground, type PreviewThemeId } from '../../core/preview/preview-preferences';
import type { WindowState } from '../windows/window-state';
import type { PreviewManager } from './preview-manager';
import { ReviewRenderClient, type ReviewAssemblyResult } from './review-render-client';
import { ReviewBaselineCache } from './review-baseline-cache';
import type { MemoryPressure } from '../../core/memory/memory-policy';

type WorkerResult = {
  totalLineCount: number;
  baseHref: string;
  themeId: PreviewThemeId;
  template?: string;
  html?: string;
  patch?: PreviewBlockPatch | null;
};
type Options = {
  previews: PreviewManager;
  roots: () => string[];
  theme: () => PreviewThemeId;
  workerPath: string;
};

/**
 * The hidden page was taken while it was being prepared: a later request for the same page, a
 * navigation, a promotion to the screen, or its removal. Nothing was installed and nothing is wrong
 * with the content, so the window is told to prepare again instead of being given a failure.
 */
class ReviewPreparationInterrupted extends Error {}

export class PreviewRenderer {
  private worker: Electron.UtilityProcess | null = null;
  private lastUsed = Date.now();
  get memoryStats() { return { previewWorkers: this.worker ? 1 : 0, reviewWorkers: this.reviews.running ? 1 : 0 }; }
  reclaim(pressure: MemoryPressure) {
    this.reviews.reclaim(pressure);
    if (this.waiters.size || this.documentTasks.size) return;
    const idle = Date.now() - this.lastUsed;
    if (pressure !== 'normal' && idle > 30_000) { this.worker?.postMessage({ kind: 'trim-memory' }); this.baselines.clear(); }
    if (idle < (pressure === 'normal' ? 300_000 : 60_000)) return;
    const worker = this.worker; this.worker = null; worker?.kill();
    this.baselines.clear(); this.baselineEpoch++;
  }
  private requestId = 0;
  private readonly documentRequests = new Map<string, symbol>();
  private readonly documentTasks = new Map<string, Promise<RenderResult>>();
  private reviewRevision = 0;
  private readonly reviews: ReviewRenderClient;
  private readonly reviewPages = new WeakMap<Electron.WebContents, { url: string; revision: number; pageKey: string }>();
  private readonly reviewSeeds = new WeakMap<Electron.WebContents, Promise<void>>();
  private readonly reviewRequests = new Map<string, symbol>();
  private readonly reviewTasks = new Map<string, Promise<GitDiffPreviewResult>>();
  private readonly baselines = new ReviewBaselineCache<string>();
  private baselineEpoch = 0;
  private readonly waiters = new Map<number, {
    resolve: (value: WorkerResult) => void;
    reject: (error: Error) => void;
  }>();

  constructor(private readonly options: Options) {
    this.reviews = new ReviewRenderClient(path.join(path.dirname(options.workerPath), 'review-render-worker.cjs'));
  }

  warmup() { this.ensureWorker(); }

  private ensureWorker() {
    this.lastUsed = Date.now();
    if (this.worker) return this.worker;
    const worker = utilityProcess.fork(this.options.workerPath);
    this.worker = worker;
    worker.on('message', (reply: {
      kind?: string; id?: number; ok?: boolean; message?: string;
    } & Partial<WorkerResult>) => {
      if (reply?.kind !== 'render' || typeof reply.id !== 'number') return;
      const waiter = this.waiters.get(reply.id);
      if (!waiter) return;
      this.lastUsed = Date.now();
      this.waiters.delete(reply.id);
      if (!reply.ok) {
        waiter.reject(new Error(String(reply.message ?? 'The preview renderer failed.')));
        return;
      }
      waiter.resolve({
        totalLineCount: Math.max(1, Number(reply.totalLineCount) || 1),
        baseHref: String(reply.baseHref ?? ''), themeId: normalizePreviewTheme(reply.themeId),
        template: reply.template, html: reply.html, patch: reply.patch,
      });
    });
    worker.on('exit', () => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const waiter of this.waiters.values()) waiter.reject(new Error('The preview renderer stopped.'));
      this.waiters.clear();
      this.baselines.clear();
      this.baselineEpoch += 1;
    });
    return worker;
  }

  private render(tabId: string, text: string, revision: number, documentPath: string,
    themeId: PreviewThemeId, hasPage: boolean, deferOffscreenHtml = true, htmlOnly = false) {
    const worker = this.ensureWorker();
    const id = ++this.requestId;
    return new Promise<WorkerResult>((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      worker.postMessage({ kind: 'render', id, tabId, text, revision, documentPath, themeId,
        roots: this.options.roots(), hasPage, deferOffscreenHtml, htmlOnly });
    });
  }

  forgetNotebooks() {
    this.baselineEpoch += 1;
    this.baselines.clear();
    this.worker?.postMessage({ kind: 'forget-notebooks' });
  }

  forgetTab(tabId: string) {
    this.documentRequests.delete(tabId);
    this.worker?.postMessage({ kind: 'forget-tab', tabId });
    if (/^git-diff:.*:[ab]$/.test(tabId)) this.baselines.delete(tabId.replace(/:[ab]$/, ''));
  }

  async renderNotebookCell(documentPath: string, text: string) {
    const tabId = `notebook:${++this.requestId}`;
    try {
      const result = await this.render(tabId, text, 1, documentPath, this.options.theme(), false, false, true);
      return { html: result.html ?? '', baseHref: result.baseHref };
    } finally { this.forgetTab(tabId); }
  }

  async renderExport(state: WindowState, text: string, revision: number, documentPath: string) {
    const tabId = `export:${Date.now()}-${Math.random().toString(36).slice(2)}`;
    state.activeRoot = path.dirname(documentPath);
    const rendered = await this.render(tabId, text, revision, documentPath, this.options.theme(), false, false);
    this.forgetTab(tabId);
    if (typeof rendered.template !== 'string') throw new Error('The preview renderer did not return a page.');
    const url = this.options.previews.storeDocument(rendered.template);
    return { url, release: this.options.previews.leaseDocument(url) };
  }

  async prepareDiff(state: WindowState, tabId: string, diff: GitDiff,
    requestedTheme: PreviewThemeId, senderId: number): Promise<GitDiffPreviewResult> {
    const release = this.options.previews.hold(tabId);
    // One preparation at a time works on a hidden page, and the latest request wins. Two
    // navigations of one page abort each other, and a result checked against a page that another
    // request is replacing is rejected as changed. A request that finds the page free starts at
    // once, in this same turn; one that finds it taken starts when the earlier one has stopped.
    const request = Symbol('review-preparation');
    this.reviewRequests.set(tabId, request);
    const run = () => this.prepareDiffHeld(state, tabId, diff, requestedTheme, senderId,
      () => this.reviewRequests.get(tabId) === request);
    const earlier = this.reviewTasks.get(tabId);
    const task = earlier ? earlier.then(run, run) : run();
    this.reviewTasks.set(tabId, task);
    try { return await task; }
    catch (error) {
      if (!(error instanceof ReviewPreparationInterrupted)) throw error;
      return { revision: 0, url: null, themeId: normalizePreviewTheme(requestedTheme), supported: false, interrupted: true };
    } finally {
      release();
      if (this.reviewTasks.get(tabId) === task) { this.reviewTasks.delete(tabId); this.reviewRequests.delete(tabId); }
    }
  }
  private async prepareDiffHeld(state: WindowState, tabId: string, diff: GitDiff,
    requestedTheme: PreviewThemeId, senderId: number, latest: () => boolean): Promise<GitDiffPreviewResult> {
    if (!latest()) throw new ReviewPreparationInterrupted('A later request prepares this Git preview.');
    const previews = this.options.previews;
    const preview = previews.views.get(tabId);
    const themeId = normalizePreviewTheme(requestedTheme);
    let revision = ++this.reviewRevision;
    const unsupported = (): GitDiffPreviewResult => ({ revision, url: null, themeId, supported: false });
    if (!preview || preview.ownerWebContentsId !== senderId
      || diff.originalText === null || diff.modifiedText === null
      || !/\.(?:md|markdown|mdown|mkdn|mkd|rmd|qmd|mdx)$/i.test(diff.filePath)) return unsupported();
    if (preview.view.getVisible()) throw new Error('Cannot prepare a visible Git preview.');
    const contents = preview.view.webContents;
    const owned = () => previews.views.get(tabId) === preview
      && preview.ownerWebContentsId === senderId && !contents.isDestroyed();
    const check = () => {
      if (!owned()) throw new ReviewPreparationInterrupted('The Git preview was closed or transferred.');
      if (!latest()) throw new ReviewPreparationInterrupted('A later request prepares this Git preview.');
    };
    // Join an optional initial standby load rather than racing it with an edit.
    const seed = this.reviewSeeds.get(contents);
    if (seed) { await seed; check(); }
    state.activeRoot = path.dirname(diff.filePath);
    const originalId = `${tabId}:original`;
    const modifiedId = `${tabId}:modified`;
    const cacheId = tabId.replace(/:[ab]$/, '');
    const context = JSON.stringify([diff.filePath, themeId, this.options.roots(), this.baselineEpoch]);
    const epoch = this.baselineEpoch;
    // Decide what the worker must produce before crossing its IPC boundary.
    // A URL/page snapshot prevents fragment-only results being used after a
    // navigation, overlapping preparation, or promotion of this hidden view.
    const currentUrl = contents.getURL();
    const page = this.reviewPages.get(contents);
    const reusable = !!page && page.url === currentUrl;
    const checkPreparation = () => {
      check();
      if (contents.getURL() !== currentUrl || this.reviewPages.get(contents) !== page
        || preview.view.getVisible()) throw new ReviewPreparationInterrupted('The Git preview changed during preparation.');
    };
    try {
      const cached = this.baselines.get(cacheId, diff.originalText, context);
      const [original, modified] = await Promise.all([
        cached === undefined
          ? this.render(originalId, diff.originalText, revision, diff.filePath, themeId, false, false, true)
          : Promise.resolve({ html: cached }),
        this.render(modifiedId, diff.modifiedText, revision, diff.filePath, themeId, false, false, reusable),
      ]);
      checkPreparation();
      if (typeof original.html !== 'string' || typeof modified.html !== 'string'
        || (!reusable && typeof modified.template !== 'string')) return unsupported();
      if (cached === undefined && epoch === this.baselineEpoch) {
        this.baselines.set(cacheId, diff.originalText, context, original.html,
          2 * (original.html.length + diff.originalText.length + context.length));
      }
      const pageKey = page?.pageKey ?? `${senderId}:${contents.id}:${tabId}`;
      const input = {
        originalHtml: original.html, modifiedHtml: modified.html,
        // Avoid sending the large unused page template across a second IPC hop.
        template: reusable ? undefined : modified.template, needsTemplate: !reusable,
        pageKey, baseRevision: reusable ? page!.revision : null, revision,
      };
      const assembled = await this.reviews.assemble(input);
      checkPreparation();
      if (!assembled.supported || (!assembled.patch && typeof assembled.html !== 'string')) return unsupported();
      preview.view.setBackgroundColor(previewThemeBackground(themeId));
      let url: string;
      if (reusable) {
        const install = async (update: ReviewAssemblyResult) => {
          checkPreparation();
          if (update.patch && (update.patch.baseRevision !== page!.revision || update.patch.revision !== revision)) {
            throw new Error('The comparison worker returned a mismatched row patch.');
          }
          if (!update.supported || (!update.patch && typeof update.html !== 'string')) {
            throw new Error('The comparison worker did not return an installable review.');
          }
          const installed = previews.waitForUpdate(tabId, revision, true);
          try {
            const common = { revision, totalLineCount: modified.totalLineCount, baseHref: modified.baseHref };
            contents.send('preview:command', update.patch
              ? { command: 'marktex:patch-review-rows', patch: update.patch, ...common }
              : { command: 'marktex:update-html', html: update.html, markdown: diff.modifiedText, ...common });
            await installed;
            checkPreparation();
          } catch (error) {
            void installed.catch(() => {});
            throw error;
          }
        };
        previews.syncTheme(preview.view, themeId);
        try {
          await install(assembled);
        } catch (error) {
          if (!assembled.patch) throw error;
          checkPreparation();
          // Cache loss or an unexpected DOM base gets a same-page reset. Use a
          // NEW revision so a late ACK of a timed-out patch cannot complete it.
          revision = ++this.reviewRevision;
          const reset = await this.reviews.assemble({ ...input, baseRevision: null, revision });
          await install(reset);
        }
        url = currentUrl;
      } else {
        if (typeof assembled.template !== 'string') return unsupported();
        url = previews.storeDocument(assembled.template, themeId);
        await previews.loadURL(preview.view, url, senderId);
        check();
        if (contents.getURL() !== url || this.reviewPages.get(contents) !== page || preview.view.getVisible()) {
          throw new ReviewPreparationInterrupted('The Git preview changed during preparation.');
        }
        previews.markTheme(contents, themeId);
        setImmediate(() => previews.ensureSpare(senderId));
      }
      check();
      if (!this.reviewPages.has(contents)) contents.once('destroyed', () => this.reviews.forget(pageKey));
      this.reviewPages.set(contents, { url, revision, pageKey });
      await previews.prepareReviewViewport(senderId, tabId, revision);
      check();
      if (!reusable && !diff.staged && !diff.history) {
        try { this.seedReviewStandby(tabId, senderId, { url, revision, pageKey }, themeId); }
        catch { /* Optional warmup must never invalidate a ready front. */ }
      }
      return { revision, url, themeId, supported: true };
    } finally {
      this.forgetTab(originalId);
      this.forgetTab(modifiedId);
    }
  }

  /** Move the second page's one-time DOM construction before the first edit. */
  private seedReviewStandby(tabId: string, ownerId: number,
    source: { url: string; revision: number; pageKey: string }, themeId: PreviewThemeId): void {
    if (!/^git-diff:.*:[ab]$/.test(tabId)) return;
    const standbyId = tabId.replace(/:[ab]$/, tabId.endsWith(':a') ? ':b' : ':a');
    const previews = this.options.previews;
    if (previews.views.has(standbyId)) return;
    previews.create(ownerId, standbyId);
    const standby = previews.views.get(standbyId);
    if (!standby || standby.ownerWebContentsId !== ownerId || standby.view.getVisible()) return;
    const contents = standby.view.webContents;
    const pageKey = `${ownerId}:${contents.id}:${standbyId}`;
    const bounds = previews.views.get(tabId)?.appliedBounds;
    if (bounds) previews.applyBounds(standby, { ...bounds });
    const task = (async () => {
      // Already sanitized HTML and revision; no extra Markdown/KaTeX/alignment.
      // Existing isolated initial navigation preserves the IME focus boundary.
      await previews.loadURL(standby.view, source.url, ownerId);
      if (previews.views.get(standbyId) !== standby || standby.ownerWebContentsId !== ownerId
        || contents.isDestroyed() || contents.getURL() !== source.url) return;
      this.reviews.seed(source.pageKey, pageKey, source.revision);
      contents.once('destroyed', () => this.reviews.forget(pageKey));
      this.reviewPages.set(contents, { url: source.url, revision: source.revision, pageKey });
      previews.markTheme(contents, themeId);
    })().catch(() => { /* A failed standby falls back on its next real request. */ });
    this.reviewSeeds.set(contents, task);
    void task.then(() => { if (this.reviewSeeds.get(contents) === task) this.reviewSeeds.delete(contents); });
  }

  async prepare(state: WindowState, tabId: string, text: string, revision: number,
    documentPath: string, requestedTheme: PreviewThemeId, senderId: number): Promise<RenderResult> {
    if (state.currentDocument?.path !== documentPath && !state.rendererTabs.some(tab => tab.path === documentPath)) {
      throw new Error('The preview request belongs to a document that is no longer open.');
    }
    // Cold eviction retains the logical document, so re-create only its view.
    if (!this.options.previews.views.has(tabId)) this.options.previews.create(senderId, tabId);
    const preview = this.options.previews.views.get(tabId);
    if (!preview || preview.ownerWebContentsId !== senderId) throw new Error('The preview is not owned by this window.');
    const request = Symbol();
    this.documentRequests.set(tabId, request);
    // Worker block history and installed native content advance together. A
    // canceled initial render must not become the next request's patch base.
    const release = this.options.previews.hold(tabId);
    const previous = this.documentTasks.get(tabId) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(() =>
      this.prepareDocument(state, tabId, text, revision, documentPath, requestedTheme, senderId, request));
    this.documentTasks.set(tabId, task);
    try { return await task; }
    finally { release(); if (this.documentTasks.get(tabId) === task) this.documentTasks.delete(tabId); }
  }
  private async prepareDocument(state: WindowState, tabId: string, text: string, revision: number,
    documentPath: string, requestedTheme: PreviewThemeId, senderId: number, request: symbol): Promise<RenderResult> {
    if (this.documentRequests.get(tabId) !== request) throw new Error('The preview request was superseded.');
    const preview = this.options.previews.views.get(tabId);
    if (!preview || preview.ownerWebContentsId !== senderId) throw new Error('The preview is not owned by this window.');
    const active = state.currentDocument?.path === documentPath;
    if (!active && !state.rendererTabs.some(tab => tab.path === documentPath)) {
      throw new Error('The preview request belongs to a document that is no longer open.');
    }
    // A visible background group owns its document independently of the
    // selected tab. Preparing it must never select or overwrite the foreground.
    if (active && state.currentDocument && revision >= state.currentDocument.revision) {
      state.currentDocument = applyTextRevision(state.currentDocument, text, revision);
      state.activeRoot = path.dirname(documentPath);
    }
    const renderPath = documentPath;
    const themeId = normalizePreviewTheme(requestedTheme);
    const hasPage = preview.view.webContents.getURL().startsWith('marktex-preview://document/');
    const rendered = await this.render(tabId, text, revision, renderPath, themeId, hasPage);
    if (this.documentRequests.get(tabId) !== request
      || this.options.previews.views.get(tabId) !== preview || preview.ownerWebContentsId !== senderId
      || (state.currentDocument?.path !== renderPath && !state.rendererTabs.some(tab => tab.path === renderPath))) {
      this.worker?.postMessage({ kind: 'forget-tab', tabId });
      throw new Error('The document changed while its preview was being prepared.');
    }
    preview.view.setBackgroundColor(previewThemeBackground(themeId));
    if (hasPage) this.options.previews.syncTheme(preview.view, themeId);
    if (typeof rendered.template === 'string') {
      const url = this.options.previews.storeDocument(rendered.template, themeId);
      await this.options.previews.loadURL(preview.view, url, senderId);
      this.options.previews.markTheme(preview.view.webContents, themeId);
      setImmediate(() => this.options.previews.ensureSpare(senderId));
      return { revision, url, themeId };
    }
    const shared = { totalLineCount: rendered.totalLineCount, revision, baseHref: rendered.baseHref };
    if (typeof rendered.html === 'string') {
      const updated = this.options.previews.waitForUpdate(tabId, revision);
      preview.view.webContents.send('preview:command', {
        command: 'marktex:update-html', html: rendered.html, markdown: text, ...shared,
      });
      await updated;
      setImmediate(() => this.options.previews.ensureSpare(senderId));
      return { revision, url: preview.view.webContents.getURL(), themeId };
    }
    if (!rendered.patch) {
      preview.view.webContents.send('preview:command', { command: 'marktex:sync-config', ...shared });
      return { revision, url: preview.view.webContents.getURL(), themeId };
    }
    const updated = this.options.previews.waitForUpdate(tabId, revision);
    preview.view.webContents.send('preview:command', {
      command: 'marktex:patch-blocks', ...rendered.patch, markdown: text, ...shared,
    });
    await updated;
    return { revision, url: preview.view.webContents.getURL(), themeId };
  }
}
