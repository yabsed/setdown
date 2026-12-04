import { errorReason } from '../../../core/ui/error-reason';
import type { GitHistorySelection } from '../../../protocol/git-history';
import type { PrimeReviewCommand } from '../../../protocol/preview-preparation';
import { textDiffHunks } from '../../../core/diff/text-diff';
import { isMarkdownDocument } from '../../../core/document/document-profile';
import type { PreviewThemeId } from '../../../core/preview/preview-preferences';
import { PreviewCheckpoints } from '../../../core/preview/preview-checkpoints';
import { sameReviewContent } from '../../../core/preview/review-render-request';
import { readReviewBookmark, reviewViewport, reviewPositionCommand, type ReviewViewport }
  from '../../../core/preview/review-viewport';
import { gitDiffViewport, type GitDiffViewportPort } from './git-diff-viewport';
import { liveDocumentModels, type LiveDocumentModelPort } from '../../editor/live-document-model';
import type {
  DocumentSnapshot, GitDiff, GitOutcome, GitRemoteAction, GitRequest, GitReviewState, GitSnapshot,
  PreviewBounds, PreviewLayoutGuide, PreviewMessage,
} from '../../../protocol/desktop-api';
import type { DesktopPort } from '../../ports/desktop-port';
import type { WorkingTreeEdit } from '../../../core/document/text-edit';
import { GIT_TASK_LABELS, gitNoticeHolds, nextGitNotice } from '../../../core/project/git-view';
import { project, type GitDiffTabState, type GitNotice } from '../project-state.svelte';
import { repositoryView } from './git-repository-view';
import { ReviewPresentation } from './review-presentation';

export type SourceControlOptions = {
  state?: typeof project;
  createId?(): string;
  stateChanged?(): void;
  retargetWorkingTree?(from: string, to: string): void;
  workingTreeEditable?(path: string): boolean;
  desktop: DesktopPort;
  viewport?: GitDiffViewportPort;
  models?: LiveDocumentModelPort;
  openWorkingTree(path: string): Promise<boolean>;
  activateWorkingTree(path: string): boolean | Promise<boolean>;
  workingTreeBuffer(path: string): string | null;
  workingTreeChanged(path: string, text: string, edits?: WorkingTreeEdit[]): void;
  reviewChanged(open: boolean, active: boolean): void;
};
type ReviewReadingState = {
  source: ReviewViewport;
  viewer: ReviewViewport | null;
  presentedId: string | null;
  presentedRevision: number | null;
  presentedBounds: PreviewBounds | null;
  observationId: number | null;
  observedId: string | null;
  sequence: number;
};

const failureMessage = errorReason;
/** Svelte state is made of proxies; a request crosses to the main process as plain values. */
function plainRequest(request: GitRequest): GitRequest { return JSON.parse(JSON.stringify(request)) as GitRequest; }

export class SourceControlController {
  private get state() { return this.options.state ?? project; }
  private readonly conflictSides = new Map<string, 'base' | 'ours' | 'theirs'>();
  selectConflictBase = async (side: 'base' | 'ours' | 'theirs'): Promise<void> => {
    const tab = this.activeTab();
    if (!tab?.diff?.conflict) return;
    this.conflictSides.set(tab.filePath, side); await this.reloadTab(tab);
  };
  private readonly loadGenerations = new Map<string, number>();
  private readonly checkpoints = new PreviewCheckpoints((id) => {
    const tab = this.state.gitDiffTabs.find((candidate) => candidate.id === id);
    if (tab) void this.preparePreview(tab);
  }, 32, 120);
  private readonly preparedPreviews = new Map<string, { diff: GitDiff; revision: number; themeId: PreviewThemeId }>();
  private readonly previewGenerations = new WeakMap<GitDiffTabState, number>();
  /** Reviews whose readers were given up while off screen. They are prepared again when shown, not before. */
  private readonly coldTabs = new WeakSet<GitDiffTabState>();
  /** How many preparations of a tab in a row found their hidden page taken. */
  private readonly interruptions = new WeakMap<GitDiffTabState, number>();
  private readonly presentation: ReviewPresentation;
  private primeFrame: number | null = null;
  private refreshRequested = false;
  private refreshTask: Promise<void> | null = null;
  private statusGeneration = 0;
  private historyOpenGeneration = 0;
  private bounds: PreviewBounds | null = null;
  private pendingPreviewPosition: { tabId: string; intent: 'source' | 'resume' } | null = null;
  private readonly readingStates = new Map<string, ReviewReadingState>();
  private observationSequence = 0;
  private unsubscribeModels: (() => void) | null = null;
  private get viewport(): GitDiffViewportPort { return this.options.viewport ?? gitDiffViewport; }
  private themeId: PreviewThemeId | null = null;
  private overlayDepth = 0;
  private overlayToken = 0;
  private overlayFrozen = false;
  private readonly stopViewport: (() => void) | undefined;
  private readonly stopProgress: (() => void) | undefined;
  private readonly overlayListener = ((event: CustomEvent<boolean>) => {
    if (event.detail) void this.freezePreview(); else this.unfreezePreview();
  }) as EventListener;

  constructor(private readonly options: SourceControlOptions) {
    this.presentation = new ReviewPresentation(options.desktop);
    window.addEventListener('setdown:native-overlay-visibility', this.overlayListener); window.addEventListener('setdown:tab-drag-visibility', this.overlayListener);
    this.stopViewport = this.viewport.onChange?.(() => this.schedulePrime());
    this.stopProgress = options.desktop.onGitProgress?.((progress) => {
      if (this.state.gitTask && (!this.state.git?.root || progress.root === this.state.git.root)) this.state.gitTask.progress = progress.text;
    });
  }

  dispose = (): void => {
    this.clear(); this.stopViewport?.(); this.stopProgress?.();
    window.removeEventListener('setdown:native-overlay-visibility', this.overlayListener); window.removeEventListener('setdown:tab-drag-visibility', this.overlayListener);
  };

  restore = async (): Promise<void> => {
    this.observeDocuments();
    const saved = await this.options.desktop.getGitReviewState();
    if (!saved || !this.state.folder || this.state.gitDiffTabs.length) return;
    if (saved.active && !saved.staged && !saved.history && !await this.options.activateWorkingTree(saved.path)
      && !await this.options.openWorkingTree(saved.path)) return;
    const created = this.createTab(saved.path, saved.staged, saved.mode, saved.line);
    created.history = saved.history;
    this.state.gitDiffTabs.push(created);
    const tab = this.state.gitDiffTabs.find((candidate) => candidate.id === created.id)!;
    if (saved.active) this.activateTabState(tab);
    else this.options.reviewChanged(true, false);
    void this.reloadTab(tab);
  };

  refresh = (): Promise<void> => {
    if (!this.state.folder) return Promise.resolve();
    this.refreshRequested = true;
    if (this.refreshTask) return this.refreshTask;
    if (this.state.gitBusy) return Promise.resolve();
    this.refreshTask = this.drainStatusRefreshes().finally(() => {
      this.refreshTask = null;
      if (this.refreshRequested && this.state.folder && !this.state.gitBusy) void this.refresh();
    });
    return this.refreshTask;
  };

  private async drainStatusRefreshes(): Promise<void> {
    this.state.gitLoading = true;
    try {
      while (this.refreshRequested && this.state.folder && !this.state.gitBusy) {
        this.refreshRequested = false;
        const root = this.state.folder.path;
        const generation = this.statusGeneration;
        const current = () => generation === this.statusGeneration
          && root === this.state.folder?.path && !this.state.gitBusy;
        try {
          const snapshot = await this.options.desktop.getGitStatus();
          if (current()) { this.state.gitError = ''; this.accept(snapshot); }
        } catch (error) {
          // Shown in the Source Control view itself, where it can be retried.
          if (current()) this.state.gitError = failureMessage(error);
        }
      }
    } finally { this.state.gitLoading = false; }
  }

  documentSaved = async (document: DocumentSnapshot): Promise<void> => {
    const tabs = this.state.gitDiffTabs.filter((tab) => !tab.staged && !tab.history && tab.filePath === document.path);
    await Promise.all(tabs.map((tab) => this.reloadTab(tab)));
    await this.refresh();
  };

  review = async (filePath: string, staged: boolean): Promise<void> => {
    this.historyOpenGeneration += 1;
    this.observeDocuments();
    if (!staged && !await this.options.activateWorkingTree(filePath)
      && !await this.options.openWorkingTree(filePath)) return;
    let tab = this.state.gitDiffTabs.find((candidate) => !candidate.history && candidate.filePath === filePath && candidate.staged === staged);
    if (!tab) {
      const created = this.createTab(filePath, staged);
      this.state.gitDiffTabs.push(created);
      tab = this.state.gitDiffTabs.find((candidate) => candidate.id === created.id)!;
    }
    if (!this.tabExists(tab)) return;
    this.activateTabState(tab);
    if (!tab.diff && !tab.loading) void this.reloadTab(tab);
  };

  reviewHistory = async (selection: GitHistorySelection): Promise<void> => {
    const generation = ++this.historyOpenGeneration;
    const folder = this.state.folder?.path;
    const current = () => folder === this.state.folder?.path && generation === this.historyOpenGeneration
      && (this.state.git?.roots ?? [this.state.git?.root ?? folder]).includes(selection.root);
    if (!current()) return;
    const key = JSON.stringify(selection);
    let tab = this.state.gitDiffTabs.find((candidate) => candidate.history && JSON.stringify(candidate.history) === key);
    if (!tab) {
      try {
        const diff = await this.options.desktop.getGitHistoryDiff(selection);
        if (!current()) return;
        const created = this.createTab(diff.filePath, false);
        created.history = selection;
        created.diff = diff;
        created.line = this.firstChangedLine(diff);
        // A double click may finish the same request twice.
        tab = this.state.gitDiffTabs.find((candidate) => candidate.history && JSON.stringify(candidate.history) === key);
        if (!tab) { this.state.gitDiffTabs.push(created); tab = this.state.gitDiffTabs.at(-1)!; }
      } catch (error) {
        if (current()) this.state.error = failureMessage(error);
        return;
      }
    }
    this.activateTabState(tab);
  };

  closeDiff = (id = this.state.activeGitDiffId): void => {
    this.historyOpenGeneration += 1;
    if (!id) return;
    const index = this.state.gitDiffTabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const tab = this.state.gitDiffTabs[index];
    const wasActive = id === this.state.activeGitDiffId;
    this.disposeTab(tab);
    this.state.gitDiffTabs.splice(index, 1);
    if (!wasActive) {
      this.options.reviewChanged(this.state.gitDiffTabs.length > 0, this.state.gitDiffActive);
      return;
    }
    this.options.desktop.showPreview(null, null);
    this.overlayFrozen = false;
    const replacement = this.state.gitDiffTabs[Math.min(index, this.state.gitDiffTabs.length - 1)];
    this.state.activeGitDiffId = null;
    this.resetActiveState();
    if (replacement) void this.activateDiff(replacement.id);
    else {
      this.options.desktop.updateGitReviewState(null);
      this.options.reviewChanged(false, false);
    }
  };

  closeWorkingTreeReviews = (filePath: string): void => {
    const ids = this.state.gitDiffTabs.filter((tab) => !tab.staged && !tab.history && tab.filePath === filePath).map((tab) => tab.id);
    for (const id of ids) this.closeDiff(id);
  };

  activateDiff = async (id = this.state.activeGitDiffId): Promise<void> => {
    this.historyOpenGeneration += 1;
    this.observeDocuments();
    const tab = this.state.gitDiffTabs.find((candidate) => candidate.id === id);
    if (!tab) return;
    if (!tab.staged && !tab.history && !await this.options.activateWorkingTree(tab.filePath)
      && !await this.options.openWorkingTree(tab.filePath)) return;
    if (!this.tabExists(tab)) return;
    this.activateTabState(tab);
    if (!tab.diff && !tab.loading) void this.reloadTab(tab);
  };

  deactivateDiff = (): void => {
    this.historyOpenGeneration += 1;
    this.presentation.cancel();
    if (!this.state.gitDiffActive) return;
    this.rememberActiveTab();
    this.state.gitDiffActive = false;
    this.bounds = null;
    this.pendingPreviewPosition = null;
    this.options.desktop.showPreview(null, null);
    this.options.reviewChanged(this.state.gitDiffTabs.length > 0, false);
    this.publishReview();
  };

  layoutDiff = (bounds: PreviewBounds | null): void => {
    // Both surfaces share a live box; hiding the entire review invalidates it.
    this.bounds = bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
      && bounds.width > 0 && bounds.height > 0 ? bounds : null;
    if (this.state.gitDiffActive) {
      this.syncPreview();
      this.schedulePrime();
    }
  };

  updateSourceLine = (line: number): void => {
    const tab = this.activeTab();
    if (!tab || !this.state.gitDiffActive || this.state.gitDiffMode !== 'source') return;
    tab.line = Math.max(1, Math.round(line) || 1);
    this.schedulePrime();
  };

  toggleDiffMode = (): void => {
    if (!this.state.gitDiff || !this.renderable(this.state.gitDiff)) return;
    if (this.state.gitDiffMode === 'rendered') {
      const tab = this.activeTab();
      if (tab) this.showSource(this.readingState(tab).viewer ?? this.readingState(tab).source);
    } else this.showRendered();
  };

  showRendered = (): void => {
    const tab = this.activeTab();
    if (!tab?.diff || this.state.gitDiffMode === 'rendered') return;
    const diff = this.latestDiff(tab)!;
    if (!this.renderable(diff)) return;
    if (!sameReviewContent(tab.diff, diff)) { tab.diff = diff; this.invalidatePreview(tab); }
    const reading = this.readingState(tab);
    reading.source = this.viewport.read(tab.id, true) ?? reviewViewport(tab.line);
    reading.viewer = null;
    reading.observationId = null;
    reading.observedId = null;
    tab.mode = 'rendered';
    this.state.gitDiffLine = tab.line || 1;
    this.state.gitDiff = diff;
    this.state.gitDiffMode = 'rendered';
    this.copyPreviewState(tab);
    this.syncPreview('source');
    if (!tab.previewLoading && (tab.previewDirty || !tab.previewId)) this.schedulePreview(tab, 0);
    this.publishReview();
  };

  previewMessage = (payload: PreviewMessage): boolean => {
    const tab = this.state.gitDiffTabs.find((candidate) => this.previewIds(candidate).includes(payload.tabId));
    if (!tab) return false;
    const message = payload.message;
    if (message.type === 'marktex:discarded') {
      this.previewGenerations.set(tab, (this.previewGenerations.get(tab) ?? 0) + 1);
      for (const id of this.previewIds(tab)) this.preparedPreviews.delete(id);
      tab.previewId = null; tab.pendingPreviewId = null; tab.previewLoading = false; tab.previewDirty = true;
      this.checkpoints.cancel(tab.id);
      const shown = this.state.gitDiffActive && this.activeTab()?.id === tab.id;
      // Both readers of a review are given up together and each sends this notice. Rebuilding
      // them for a review nobody is looking at would undo the reclamation, twice at once.
      if (!shown) this.coldTabs.add(tab);
      if (this.activeTab()?.id === tab.id) {
        this.presentation.cancel(); this.copyPreviewState(tab);
        // The next readers take the names of the lost ones. The place on screen held under such a name is given
        // up with them: asked for again by any later layout, it would show the next reader while it is still
        // being prepared, and a page on screen is not prepared.
        if (shown) this.options.desktop.showPreview(null, null);
        if (message.retry === false) {
          this.showSource(this.readingState(tab).source);
          this.state.error = `${String(message.failure)} View source or switch to rendered view to retry.`;
        } else if (shown) this.schedulePreview(tab, 0);
      }
      return true;
    }
    if (this.presentation.receive(payload.tabId, message)) return true;
    const reading = this.readingState(tab);
    // An out-of-process ACK is not proof that a page is STILL at that point.
    // Exact no-op eligibility is validated atomically by the page's SourceAtlas.
    if (message.type === 'marktex:viewport-state') {
      if (tab.mode !== 'rendered' || message.observationId !== reading.observationId
        || reading.observationId === null || payload.tabId !== reading.observedId
        || typeof message.sequence !== 'number' || !Number.isFinite(message.sequence)
        || message.sequence <= reading.sequence) return true;
      const bookmark = readReviewBookmark(message.anchor);
      if (bookmark) {
        reading.viewer = bookmark;
        reading.sequence = message.sequence;
        if (tab.pendingPreviewId) this.primePreview(tab, tab.pendingPreviewId, bookmark);
        if (this.presentation.waiting) this.syncPreview();
      }
      return true;
    }
    if (message.type === 'edit-at-anchor') {
      if (!this.state.gitDiffActive || this.state.activeGitDiffId !== tab.id
        || this.state.gitDiffMode !== 'rendered' || payload.tabId !== tab.previewId) return true;
      const bookmark = readReviewBookmark(message.anchor);
      if (bookmark) this.showSource(bookmark);
    }
    return true;
  };

  applyTheme = async (themeId: PreviewThemeId): Promise<void> => {
    this.presentation.cancel();
    this.themeId = themeId;
    const previews = this.state.gitDiffTabs.filter((tab) => isMarkdownDocument(tab.filePath))
      .flatMap((tab) => this.previewIds(tab));
    if (!previews.length) return;
    const assets = await this.options.desktop.getPreviewThemeAssets(themeId);
    if (this.themeId !== themeId) return;
    for (const previewId of previews) {
      this.options.desktop.sendPreviewCommand(previewId, { command: 'marktex:apply-theme', ...assets });
      const prepared = this.preparedPreviews.get(previewId);
      if (prepared) this.preparedPreviews.set(previewId, { ...prepared, themeId });
    }
    this.syncPreview('resume');
    this.schedulePrime();
  };

  configure = (update: Parameters<import('../../../protocol/desktop-api').MarkTexApi['configureGit']>[0]): Promise<void> => this.mutate(() => this.options.desktop.configureGit(update));
  selectRepository = (root: string): Promise<void> => this.mutate(() => this.options.desktop.selectGitRepository(root));
  initialize = (): Promise<void> => this.mutate(() => this.options.desktop.initializeGit());
  stage = (paths: string[]): Promise<void> => this.run({ operation: 'stage', paths }).then(() => {});
  unstage = (paths: string[]): Promise<void> => this.run({ operation: 'unstage', paths }).then(() => {});
  discard = (paths: string[], reloadDocuments: () => Promise<void>): Promise<void> =>
    this.run({ operation: 'discard', paths }, reloadDocuments).then(() => {});
  remote = (action: GitRemoteAction): Promise<void> => this.run({ operation: action }).then(() => {});
  commit = (message: string): Promise<void> => this.run({ operation: 'commit', message }).then(() => {});

  /**
   * Runs one Source Control action. Resolves to whether it did what was asked; how it ended is
   * shown as the notice of the Source Control view, never in the sidebar's shared error line.
   */
  run = async (request: GitRequest, afterAction?: () => Promise<void>): Promise<boolean> => {
    if (this.state.gitBusy) return false;
    let outcome: GitOutcome | undefined, answered = false;
    await this.mutate(async () => {
      const snapshot = await this.options.desktop.runGit(plainRequest(request));
      outcome = snapshot.outcome; answered = true;
      return snapshot;
    }, afterAction, request);
    if (!answered) return false;
    const done = !outcome || outcome.severity === 'success' || (outcome.severity === 'info' && outcome.kind === 'done');
    // The message has served its purpose once the commit, or the merge it concludes, exists.
    if (done && (request.operation === 'commit' || (request.operation === 'continue' && !this.state.git?.sequence))) {
      this.state.commitMessage = ''; this.prefilled = '';
    }
    return done;
  };

  /** Stops the action that is running. Its result arrives as a notice like any other. */
  cancel = (): void => { if (this.state.gitTask) this.options.desktop.cancelGit(); };
  dismissNotice = (): void => { this.state.gitNotice = null; };

  changeWorkingTree = (text: string, edits?: WorkingTreeEdit[]): void => {
    const tab = this.activeTab();
    const diff = tab?.diff;
    if (!tab || !diff || diff.staged || diff.history || /\.ipynb$/i.test(diff.filePath) || diff.originalText === null || diff.modifiedText === null) return;
    this.options.workingTreeChanged(diff.filePath, text, edits);
    if (tab.diff?.modifiedText === text) return; // Document event already handled it.
    tab.diff = { ...diff, modifiedText: text, modifiedLabel: 'WORKTREE' };
    // Source-only formats never enter the preview scheduler, even temporarily.
    if (this.renderable(tab.diff)) {
      this.invalidatePreview(tab);
      this.schedulePreview(tab);
    }
  };

  clear = (): void => {
    this.historyOpenGeneration += 1;
    this.presentation.cancel();
    this.unsubscribeModels?.();
    this.unsubscribeModels = null;
    this.statusGeneration += 1;
    this.refreshRequested = false;
    this.checkpoints.clear();
    if (this.primeFrame !== null) cancelAnimationFrame(this.primeFrame);
    this.primeFrame = null;
    for (const tab of [...this.state.gitDiffTabs]) this.disposeTab(tab);
    if (!this.options.state) { this.state.git = null; this.state.gitError = ''; }
    this.state.gitNotice = null; this.state.gitTask = null; this.prefilled = '';
    this.state.gitDiffTabs.splice(0);
    this.state.activeGitDiffId = null;
    this.options.desktop.showPreview(null, null);
    this.overlayFrozen = false;
    this.resetActiveState();
    this.options.desktop.updateGitReviewState(null);
    this.options.reviewChanged(false, false);
    this.state.commitMessage = '';
  };

  private observeDocuments(): void {
    if (this.unsubscribeModels) return;
    this.unsubscribeModels = (this.options.models ?? liveDocumentModels).subscribe((event) => {
      if (event.type !== 'changed') {
        if (event.type === 'retargeted' && this.options.retargetWorkingTree) {
          this.options.retargetWorkingTree(event.path, event.nextPath); return;
        }
        // A moved/closed document must not stay editable under an obsolete Git path.
        this.closeWorkingTreeReviews(event.path);
        return;
      }
      for (const tab of this.state.gitDiffTabs) {
        const diff = tab.diff;
        if (tab.staged || tab.history || tab.filePath !== event.path || !diff
          || diff.originalText === null || diff.modifiedText === null || diff.modifiedText === event.text) continue;
        tab.diff = { ...diff, modifiedText: event.text, modifiedLabel: 'WORKTREE' };
        if (this.renderable(tab.diff)) {
          this.invalidatePreview(tab);
          this.schedulePreview(tab);
        }
      }
    });
  }

  retarget = (from: string, to: string): void => {
    for (const tab of this.state.gitDiffTabs) {
      if (tab.staged || tab.history || tab.filePath !== from) continue;
      this.presentation.cancel(); this.pauseObservation(tab); this.checkpoints.cancel(tab.id);
      tab.filePath = to;
      if (tab.diff) tab.diff = { ...tab.diff, filePath: to };
      this.invalidatePreview(tab);
      this.options.desktop.showPreview(null, null);
      for (const id of this.previewIds(tab)) { this.options.desktop.destroyPreview(id); this.preparedPreviews.delete(id); }
      tab.previewId = tab.pendingPreviewId = null;
      if (!isMarkdownDocument(to)) tab.mode = 'source';
      this.activateTabState(tab);
      void this.reloadTab(tab);
    }
  };

  private createTab(filePath: string, staged: boolean,
    mode: GitDiffTabState['mode'] = 'source', line = 0): GitDiffTabState {
    const markdown = isMarkdownDocument(filePath);
    return { id: this.options.createId?.() ?? crypto.randomUUID(), filePath, staged, mode: markdown ? mode : 'source', line, diff: null, loading: false,
      previewId: null, pendingPreviewId: null, previewLoading: false, previewDirty: markdown };
  }

  private activeTab(): GitDiffTabState | null {
    return this.state.gitDiffTabs.find((candidate) => candidate.id === this.state.activeGitDiffId) ?? null;
  }

  private activateTabState(tab: GitDiffTabState): void {
    this.rememberActiveTab();
    this.coldTabs.delete(tab);
    if (tab.diff && !tab.staged) {
      const effective = this.effectiveDiff(tab.diff);
      if (effective.modifiedText !== tab.diff.modifiedText) {
        tab.diff = effective;
        this.invalidatePreview(tab);
        this.schedulePreview(tab);
      }
    }
    if (tab.diff && !this.renderable(tab.diff)) tab.mode = 'source';
    this.state.activeGitDiffId = tab.id;
    Object.assign(this.state, { gitDiff: tab.diff, gitDiffTarget: { filePath: tab.filePath, staged: tab.staged },
      gitDiffActive: true, gitDiffLoading: tab.loading, gitDiffMode: tab.mode,
      gitDiffFrozen: false, gitDiffSnapshot: '',
      gitDiffLine: tab.line || (tab.diff ? this.firstChangedLine(tab.diff) : 1) });
    this.copyPreviewState(tab);
    this.options.reviewChanged(true, true);
    this.state.error = '';
    this.syncPreview('resume');
    this.schedulePrime();
    if (tab.diff && this.renderable(tab.diff) && !tab.previewLoading
      && (tab.previewDirty || !tab.previewId)) this.schedulePreview(tab, 0);
    this.publishReview();
  }

  private showSource(target: ReviewViewport): void {
    this.presentation.cancel();
    const tab = this.activeTab();
    if (!tab) return;
    if (tab.diff) {
      tab.diff = this.effectiveDiff(tab.diff);
      this.state.gitDiff = tab.diff;
    }
    this.pauseObservation(tab);
    const reading = this.readingState(tab);
    reading.observationId = null;
    reading.source = { ...target, band: [], blockOffset: undefined };
    this.viewport.requestSource(tab.id, reading.source);
    const line = target.anchor.sourceLine;
    tab.line = line;
    tab.mode = 'source';
    this.state.gitDiffLine = line;
    this.state.gitDiffMode = 'source';
    this.pendingPreviewPosition = null;
    if (this.state.gitDiffActive) this.options.desktop.showPreview(null, null);
    this.schedulePrime();
    this.publishReview();
  }

  private async reloadTab(tab: GitDiffTabState): Promise<void> {
    const generation = (this.loadGenerations.get(tab.id) ?? 0) + 1;
    this.loadGenerations.set(tab.id, generation);
    tab.loading = true;
    if (this.activeTab()?.id === tab.id) this.state.gitDiffLoading = true;
    this.options.stateChanged?.();
    try {
      const stored = tab.history ? await this.options.desktop.getGitHistoryDiff({ ...tab.history })
        : await this.options.desktop.getGitDiff(tab.filePath, tab.staged);
      if (!this.isCurrentLoad(tab, generation)) return;
      const diff = this.effectiveDiff(stored);
      const changed = this.diffSignature(tab.diff) !== this.diffSignature(diff);
      tab.diff = diff;
      tab.line ||= this.firstChangedLine(diff);
      if (!this.renderable(diff)) tab.mode = 'source';
      if (changed) this.invalidatePreview(tab);
      if (this.activeTab()?.id === tab.id) {
        Object.assign(this.state, { gitDiff: diff, gitDiffMode: tab.mode, gitDiffLine: tab.line });
        this.copyPreviewState(tab);
        this.publishReview();
      }
      if (this.renderable(diff) && (tab.previewDirty || !tab.previewId)) this.schedulePreview(tab, 0);
    } catch (error) {
      if (this.isCurrentLoad(tab, generation)) this.state.error = failureMessage(error);
    } finally {
      if (this.isCurrentLoad(tab, generation)) {
        tab.loading = false;
        if (this.activeTab()?.id === tab.id) this.state.gitDiffLoading = false;
        this.options.stateChanged?.();
      }
    }
  }

  private isCurrentLoad(tab: GitDiffTabState, generation: number): boolean {
    return this.state.gitDiffTabs.some((candidate) => candidate.id === tab.id)
      && this.loadGenerations.get(tab.id) === generation;
  }

  private rememberActiveTab(): void {
    this.presentation.cancel();
    const tab = this.activeTab();
    if (!tab || !this.state.gitDiffActive) return;
    tab.mode = this.state.gitDiffMode;
    if (tab.mode === 'rendered') this.pauseObservation(tab);
  }

  private resetActiveState(): void {
    this.bounds = null;
    this.pendingPreviewPosition = null;
    Object.assign(this.state, { gitDiff: null, gitDiffTarget: null, gitDiffActive: false,
      gitDiffLoading: false, gitDiffPreviewLoading: false, gitDiffPreviewReady: false,
      gitDiffFrozen: false, gitDiffSnapshot: '', gitDiffLine: 1 });
  }

  private copyPreviewState(tab: GitDiffTabState): void {
    this.state.gitDiffPreviewLoading = tab.previewLoading || this.presentation.waiting;
    this.state.gitDiffPreviewReady = this.latestPreview(tab) && !this.presentation.waiting;
    this.options.stateChanged?.();
  }

  private readingState(tab: GitDiffTabState): ReviewReadingState {
    let state = this.readingStates.get(tab.id);
    if (!state) {
      state = { source: reviewViewport(tab.line), viewer: null, presentedId: null, presentedRevision: null,
        presentedBounds: null, observationId: null, observedId: null, sequence: 0 };
      this.readingStates.set(tab.id, state);
    }
    return state;
  }

  private pauseObservation(tab: GitDiffTabState): void {
    const reading = this.readingStates.get(tab.id);
    if (!reading?.observedId || reading.observationId === null) return;
    this.options.desktop.sendPreviewCommand(reading.observedId, {
      command: 'marktex:observe-viewport', observationId: null,
    });
  }

  private syncPreview(intent?: 'source' | 'resume'): void {
    const tab = this.activeTab();
    if (intent) {
      if (!this.state.gitDiffActive || this.state.gitDiffMode !== 'rendered' || !tab) this.pendingPreviewPosition = null;
      else if (intent === 'source' || this.pendingPreviewPosition?.tabId !== tab.id) {
        this.pendingPreviewPosition = { tabId: tab.id, intent };
      }
    }
    if (!this.state.gitDiffActive || this.overlayFrozen || this.overlayDepth > 0) return;
    const shownId = this.state.gitDiffMode === 'rendered' && tab && this.latestPreview(tab) ? tab.previewId : null;
    if (!tab || !shownId || !this.bounds) {
      this.presentation.cancel();
      this.options.desktop.showPreview(null, null);
      return;
    }
    const ready = this.preparedPreviews.get(shownId)!;
    const reading = this.readingState(tab);
    const pending = this.pendingPreviewPosition?.tabId === tab.id ? this.pendingPreviewPosition : null;
    const target = pending?.intent === 'source' ? reading.source : reading.viewer ?? reading.source;
    const samePage = reading.presentedId === shownId && reading.presentedRevision === ready.revision;
    const sameSize = reading.presentedBounds?.width === this.bounds.width
      && reading.presentedBounds?.height === this.bounds.height;
    if (!samePage) {
      const bounds = { ...this.bounds };
      const themeId = this.themeId;
      const position = reviewPositionCommand(target);
      this.presentation.present({ id: shownId, revision: ready.revision, bounds, position },
        () => this.state.gitDiffActive && this.state.activeGitDiffId === tab.id && tab.mode === 'rendered'
          && this.state.gitDiffMode === 'rendered' && !this.overlayFrozen && this.overlayDepth === 0
          && this.themeId === themeId && tab.previewId === shownId && this.latestPreview(tab)
          && this.preparedPreviews.get(shownId) === ready && JSON.stringify(this.bounds) === JSON.stringify(bounds),
        () => {
          this.pendingPreviewPosition = null;
          // Exact latest content and final hidden position are both accepted.
          // No extra position command or fixed frame delay follows this show.
          this.showPreview(shownId, bounds);
          this.didPresent(tab, shownId, ready.revision, bounds);
          this.copyPreviewState(tab);
        },
        (error) => { this.state.error = error; this.showSource(reading.source); this.copyPreviewState(tab); });
      this.copyPreviewState(tab);
      return;
    }
    // Preserve the no-edit warm route: the page validates its local position
    // proof, without another preparation ACK or timer on Escape.
    this.presentation.cancel();
    this.showPreview(shownId, this.bounds);
    if (!pending) { reading.presentedBounds = { ...this.bounds }; return; }
    this.pendingPreviewPosition = null;
    if (pending.intent === 'source' || !sameSize) {
      this.options.desktop.sendPreviewCommand(shownId, reviewPositionCommand(target));
    }
    this.didPresent(tab, shownId, ready.revision, this.bounds);
  }

  private showPreview(id: string, bounds: PreviewBounds): void {
    const area = { ...bounds };
    const layout: PreviewLayoutGuide = {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      area,
      previews: [{ tabId: id, bounds: { ...bounds }, group: { ...area } }],
    };
    this.options.desktop.showPreview(id, bounds, undefined, layout);
  }

  private didPresent(tab: GitDiffTabState, id: string, revision: number, bounds: PreviewBounds): void {
    this.pauseObservation(tab);
    const reading = this.readingState(tab);
    reading.presentedId = id;
    reading.presentedRevision = revision;
    reading.presentedBounds = { ...bounds };
    reading.observedId = id;
    reading.observationId = ++this.observationSequence;
    reading.sequence = 0;
    this.options.desktop.sendPreviewCommand(id, {
      command: 'marktex:observe-viewport', observationId: reading.observationId,
    });
  }

  private latestDiff(tab: GitDiffTabState): GitDiff | null {
    const diff = tab.diff;
    if (!diff || tab.staged || tab.history) return diff;
    const modifiedText = this.options.workingTreeBuffer(tab.filePath) ?? diff.modifiedText;
    return modifiedText === diff.modifiedText ? diff : { ...diff, modifiedText, modifiedLabel: 'WORKTREE' };
  }

  private latestPreview(tab: GitDiffTabState): boolean {
    const ready = tab.previewId ? this.preparedPreviews.get(tab.previewId) : undefined;
    const current = this.latestDiff(tab);
    // previewDirty becomes false when work STARTS. It is not a freshness proof.
    return !!ready && !!current && ready.themeId === this.themeId && sameReviewContent(ready.diff, current);
  }

  private schedulePrime(): void {
    const active = this.activeTab();
    if (!active?.diff || !this.renderable(active.diff)) return;
    if (!this.state.gitDiffActive || this.state.gitDiffMode !== 'source' || this.primeFrame !== null
      || typeof requestAnimationFrame !== 'function') return;
    this.primeFrame = requestAnimationFrame(() => {
      this.primeFrame = null;
      const tab = this.activeTab();
      if (!tab?.diff || !this.renderable(tab.diff)
        || !this.state.gitDiffActive || this.state.gitDiffMode !== 'source' || !this.bounds) return;
      const reading = this.readingState(tab);
      reading.source = this.viewport.read(tab.id) ?? reading.source;
      for (const id of new Set([tab.previewId, tab.pendingPreviewId])) {
        if (id) this.primePreview(tab, id, reading.source);
      }
    });
  }

  private primePreview(tab: GitDiffTabState, previewId: string, target?: ReviewViewport): void {
    if (!tab.diff || !this.renderable(tab.diff)) return;
    if (!this.bounds || !this.state.gitDiffActive || this.activeTab()?.id !== tab.id) return;
    const reading = this.readingState(tab);
    const viewport = target ?? (tab.mode === 'source'
      ? this.viewport.read(tab.id) ?? reading.source : reading.viewer ?? reading.source);
    this.options.desktop.sendPreviewCommand(previewId, {
      command: 'marktex:prime-review', bounds: { ...this.bounds },
      position: reviewPositionCommand(viewport),
    } satisfies PrimeReviewCommand);
  }

  private invalidatePreview(tab: GitDiffTabState): void {
    if (this.activeTab()?.id === tab.id) this.presentation.cancel();
    tab.previewDirty = !!tab.diff && this.renderable(tab.diff);
    // An edit must not reset the maximum-wait checkpoint for Markdown.
  }

  private schedulePreview(tab: GitDiffTabState, delay?: number): void {
    if (!tab.diff || !this.renderable(tab.diff)) return;
    if (delay === 0) {
      this.checkpoints.cancel(tab.id);
      void this.preparePreview(tab);
    } else this.checkpoints.schedule(tab.id);
  }

  private previewIds(tab: GitDiffTabState): [string, string] {
    return [`git-diff:${tab.id}:a`, `git-diff:${tab.id}:b`];
  }

  private tabExists(tab: GitDiffTabState): boolean {
    return this.state.gitDiffTabs.some((candidate) => candidate.id === tab.id);
  }

  private async preparePreview(tab: GitDiffTabState): Promise<void> {
    if (!this.tabExists(tab) || tab.previewLoading || (!tab.previewDirty && this.latestPreview(tab))) return;
    if (this.coldTabs.has(tab)) return;
    const current = tab.diff;
    if (!current || !this.renderable(current)) return;
    const generation = this.previewGenerations.get(tab);
    const currentGeneration = () => this.tabExists(tab) && this.previewGenerations.get(tab) === generation;
    const text = tab.staged || tab.history ? current.modifiedText
      : this.options.workingTreeBuffer(tab.filePath) ?? current.modifiedText;
    // Nested Svelte state proxies must not cross Electron's clone boundary: the history entry is
    // copied, and what only the source comparison shows (each side's reading note, a PDF's two
    // versions) is left behind. The rendered review reads the two texts.
    const { sides: _sides, documents: _documents, ...plain } = current;
    const diff: GitDiff = { ...plain, modifiedText: text, patch: '', hunks: [],
      ...(current.history ? { history: { ...current.history } } : {}) };
    if (text !== current.modifiedText) tab.diff = { ...current, modifiedText: text };
    const [a, b] = this.previewIds(tab);
    const candidateId = tab.previewId === a ? b : a;
    tab.pendingPreviewId = candidateId;
    tab.previewLoading = true;
    tab.previewDirty = false;
    if (this.activeTab()?.id === tab.id) this.copyPreviewState(tab);
    let requestedTheme = this.themeId;
    try {
      if (!this.themeId) this.themeId = (await this.options.desktop.getTheme()).id;
      if (!currentGeneration()) return;
      requestedTheme = this.themeId;
      this.primePreview(tab, candidateId);
      const rendered = await this.options.desktop.prepareGitDiffPreview(candidateId, diff, requestedTheme);
      if (!currentGeneration()) return;
      tab.pendingPreviewId = null;
      tab.previewLoading = false;
      const latest = this.latestDiff(tab);
      const interrupted = rendered.interrupted ? (this.interruptions.get(tab) ?? 0) + 1 : 0;
      if (interrupted) this.interruptions.set(tab, interrupted); else this.interruptions.delete(tab);
      if (!latest || !sameReviewContent(latest, diff) || requestedTheme !== this.themeId
        || rendered.themeId !== requestedTheme) {
        // An obsolete failure/unsupported result cannot cancel a newer Escape.
        tab.previewDirty = true;
      } else if (interrupted) {
        // The hidden page was taken while it was prepared. This content is not at fault, so it
        // is prepared again without a word; a page that keeps being taken is a failure like any other.
        if (interrupted > 2) throw new Error('The rendered comparison could not be prepared. View source or switch to rendered view to retry.');
        tab.previewDirty = true;
      } else if (!rendered.supported) {
        this.options.desktop.destroyPreview(candidateId);
        this.preparedPreviews.delete(candidateId);
        if (tab.mode === 'rendered' && this.activeTab()?.id === tab.id) this.showSource(this.readingState(tab).source);
      } else {
        tab.previewDirty = false;
        this.preparedPreviews.set(candidateId, { diff, revision: rendered.revision, themeId: requestedTheme });
        tab.previewId = candidateId;
        if (this.activeTab()?.id === tab.id) {
          this.state.gitDiff = tab.diff;
          this.state.gitDiffMode = tab.mode;
          this.copyPreviewState(tab);
          this.syncPreview('resume');
          this.schedulePrime();
          this.publishReview();
        }
      }
      if (this.activeTab()?.id === tab.id) this.copyPreviewState(tab);
      if (tab.previewDirty) this.schedulePreview(tab, 0);
    } catch (error) {
      if (!currentGeneration()) return;
      this.interruptions.delete(tab);
      this.options.desktop.destroyPreview(candidateId);
      this.preparedPreviews.delete(candidateId);
      if (this.tabExists(tab)) {
        tab.pendingPreviewId = null;
        tab.previewLoading = false;
        tab.previewDirty = true;
        const latest = this.latestDiff(tab);
        const superseded = !!latest && (!sameReviewContent(latest, diff) || requestedTheme !== this.themeId);
        if (this.activeTab()?.id === tab.id) {
          this.copyPreviewState(tab);
          if (!superseded) this.state.error = failureMessage(error);
        }
        // Never spin on the same failing input. Only a genuinely newer request
        // gets the immediate retry; current failures still require user retry.
        if (superseded) this.schedulePreview(tab, 0);
      }
    }
  }

  private disposeTab(tab: GitDiffTabState): void {
    if (this.pendingPreviewPosition?.tabId === tab.id) this.pendingPreviewPosition = null;
    if (this.activeTab()?.id === tab.id) this.presentation.cancel();
    for (const id of this.previewIds(tab)) this.preparedPreviews.delete(id);
    this.readingStates.delete(tab.id);
    this.viewport.forget(tab.id);
    this.loadGenerations.set(tab.id, (this.loadGenerations.get(tab.id) ?? 0) + 1);
    this.checkpoints.cancel(tab.id);
    if (isMarkdownDocument(tab.filePath)) {
      for (const id of this.previewIds(tab)) this.options.desktop.destroyPreview(id);
    }
    this.loadGenerations.delete(tab.id);
  }

  private async mutate(action: () => Promise<GitSnapshot>, afterAction?: () => Promise<void>, request?: GitRequest): Promise<void> {
    if (this.state.gitBusy) return;
    const generation = ++this.statusGeneration, root = this.state.folder?.path;
    const current = () => generation === this.statusGeneration && root === this.state.folder?.path;
    const repository = this.state.git?.root ?? root ?? '';
    let failed = false;
    this.state.gitBusy = true;
    this.state.gitTask = request ? { operation: request.operation, label: GIT_TASK_LABELS[request.operation], progress: '' } : null;
    try {
      const snapshot = await action();
      if (!current()) return;
      const { outcome, ...status } = snapshot;
      if (request) this.state.gitNotice = this.notice(nextGitNotice(this.state.gitNotice, request, outcome), status.root ?? repository);
      else if (this.state.gitNotice && this.state.gitNotice.root !== (status.root ?? repository)) this.state.gitNotice = null;
      this.accept(status);
      failed = outcome?.severity === 'error' || outcome?.severity === 'warning';
      await afterAction?.();
    } catch (error) {
      // Not something Git said: the request was refused, or the main process could not answer.
      failed = true;
      if (current()) this.state.gitNotice = this.notice({ request: request ?? { operation: 'fetch' }, kind: 'unknown', severity: 'error',
        title: failureMessage(error), steps: [], log: '' }, repository);
    } finally {
      if (current()) {
        this.state.gitBusy = false; this.state.gitTask = null;
        // Hooks and remote operations can partially succeed before returning an error.
        if (failed || this.refreshRequested) void this.refresh();
        await this.refreshOpenDiffs();
      }
    }
  }

  private noticeSequence = 0;
  private notice(outcome: GitOutcome | null, root: string): GitNotice | null {
    if (!outcome) return null;
    // The same notice object stays in place; a new or repeated answer is a new notice, announced again.
    if (outcome === this.state.gitNotice) return this.state.gitNotice;
    return { ...outcome, id: ++this.noticeSequence, root };
  }

  /** The commit message Git prepared and Setdown put into the box, to know whether the person changed it. */
  private prefilled = '';
  /** Takes over a fresh status: what is listed, and what that makes of the notice and the message box. */
  private accept(snapshot: GitSnapshot): void {
    this.state.git = snapshot;
    const notice = this.state.gitNotice;
    if (notice && (notice.root !== (snapshot.root ?? notice.root) || !gitNoticeHolds(notice, repositoryView(snapshot)))) this.state.gitNotice = null;
    // VS Code offers the message of a merge or squash in progress (Repository.getInputTemplate):
    // into an empty box only, and it leaves with the operation unless the person edited it.
    const prepared = snapshot.sequence?.kind === 'rebase' || snapshot.sequence?.kind === 'am' ? '' : snapshot.preparedMessage ?? '';
    if (prepared && prepared !== this.prefilled && !this.state.commitMessage.trim()) { this.state.commitMessage = prepared; this.prefilled = prepared; }
    else if (!prepared && this.prefilled) {
      if (this.state.commitMessage === this.prefilled) this.state.commitMessage = '';
      this.prefilled = '';
    }
  }

  async refreshOpenDiffs(): Promise<void> {
    await Promise.all(this.state.gitDiffTabs.filter((tab) => !tab.history).map((tab) => this.reloadTab(tab)));
  }

  private publishReview(): void {
    this.options.stateChanged?.();
    const target = this.state.gitDiffTarget;
    if (!target) return this.options.desktop.updateGitReviewState(null);
    const name = target.filePath.split(/[\\/]/).at(-1) ?? target.filePath;
    const history = this.activeTab()?.history;
    const side = history ? history.head.slice(0, 8) : target.staged ? 'Index' : 'Working Tree';
    const state: GitReviewState = {
      name: `${name} (${side})`, path: target.filePath, dirty: false, isUntitled: false,
      ...(history ? { history: { ...history } } : {}),
      staged: target.staged, active: this.state.gitDiffActive, mode: this.state.gitDiffMode,
      line: this.state.gitDiffMode === 'rendered'
        ? this.readingStates.get(this.state.activeGitDiffId ?? '')?.viewer?.anchor.sourceLine ?? this.state.gitDiffLine
        : this.state.gitDiffLine,
    };
    this.options.desktop.updateGitReviewState(state);
  }

  private effectiveDiff(diff: GitDiff): GitDiff {
    if (diff.conflict) {
      const side = this.conflictSides.get(diff.filePath) ?? 'ours';
      diff = { ...diff, originalText: diff.conflict[side], originalLabel: `${side.toUpperCase()} (unresolved conflict)` };
      if (diff.images?.conflict) diff = { ...diff, images: { ...diff.images, original: diff.images.conflict[side] } };
    }
    if (!diff.staged && !diff.history && this.options.workingTreeEditable?.(diff.filePath) === false)
      return { ...diff, readOnly: true };
    if (diff.staged || diff.history || diff.originalText === null || diff.modifiedText === null) return diff;
    const modifiedText = this.options.workingTreeBuffer(diff.filePath) ?? diff.modifiedText;
    return { ...diff, modifiedText, modifiedLabel: 'WORKTREE', hunks: textDiffHunks(diff.originalText, modifiedText) };
  }
  private diffSignature(diff: GitDiff | null): string {
    if (!diff) return '';
    return [diff.filePath, String(diff.staged), diff.originalLabel, diff.modifiedLabel,
      diff.originalText ?? '\u0000', diff.modifiedText ?? '\u0000'].join('\u0001');
  }
  private firstChangedLine(diff: GitDiff): number {
    const first = diff.hunks[0];
    return first ? Math.max(1, first.newStart || first.oldStart || 1) : 1;
  }
  private renderable(diff: GitDiff): boolean {
    return diff.originalText !== null && diff.modifiedText !== null && isMarkdownDocument(diff.filePath);
  }

  private async freezePreview(): Promise<void> {
    this.presentation.cancel();
    this.overlayDepth += 1;
    if (this.overlayDepth > 1) return;
    const token = ++this.overlayToken;
    const previewId = this.activeTab()?.previewId;
    if (!this.state.gitDiffActive || this.state.gitDiffMode !== 'rendered' || !previewId) return;
    const image = await this.options.desktop.capturePreview(previewId).catch(() => null);
    if (token !== this.overlayToken || this.overlayDepth === 0) return;
    if (image) {
      this.state.gitDiffSnapshot = image;
      this.state.gitDiffFrozen = true;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (token !== this.overlayToken || this.overlayDepth === 0) return;
    }
    this.overlayFrozen = true;
    this.options.desktop.showPreview(null, null);
  }
  private unfreezePreview(): void {
    if (this.overlayDepth === 0 || --this.overlayDepth > 0) return;
    this.overlayToken += 1;
    this.overlayFrozen = false;
    this.syncPreview();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (this.overlayDepth > 0) return;
      this.state.gitDiffFrozen = false;
      this.state.gitDiffSnapshot = '';
    }));
  }
}
