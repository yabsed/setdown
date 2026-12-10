import { FIRST_PROGRAM_ZOOM, isZoomProgram, keptZoomKey, MAX_TAB_ZOOM, MIN_TAB_ZOOM, tabZoomKey, tabZoomPercent, type ZoomProgram } from '../../core/zoom';
/** Native targets only: no document/model changes, navigation or focus transfer. */
export type ZoomTarget = {
  id: number;
  isDestroyed(): boolean;
  setZoomFactor(factor: number): void;
  setZoomMode?(mode: 'isolated'): void;
  on(event: 'did-finish-load', listener: () => void): unknown;
  once(event: 'destroyed', listener: () => void): unknown;
};
export type ZoomBounds = { x: number; y: number; width: number; height: number };

/** getBoundingClientRect is CSS pixels; Electron View bounds are DIP, not CSS pixels.
 * devicePixelRatio must NOT be used: OS display scaling is already handled by Electron.
 */
export function nativeZoomBounds(bounds: ZoomBounds, zoomFactor: number): ZoomBounds {
  const factor = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  const number = (value: number) => Number.isFinite(value) ? value : 0;
  const x = Math.round(number(bounds.x) * factor);
  const y = Math.round(number(bounds.y) * factor);
  return { x, y,
    width: Math.max(1, Math.round((number(bounds.x) + number(bounds.width)) * factor) - x),
    height: Math.max(1, Math.round((number(bounds.y) + number(bounds.height)) * factor) - y),
  };
}

/** App zoom is shared by every window; content targets supply their tab factor.
 * Shell geometry always uses app zoom alone. New, spare and transferred views
 * apply their current factors without navigation or focus changes. Shell-rendered terminals use
 * their displaying tab's factor; legacy text/terminal settings remain readable.
 *
 * A tab keeps one percentage for each program it has shown (ZoomProgram in core/zoom.ts). `tabs` holds the
 * one in use, for the program the tab shows now; `kept` the others. When the shell reports another program
 * for a tab, the one in use is put away and the tab takes the one it kept for that program, or 100 % the
 * first time. A file's recorded percentage starts a new tab only (initializeTab): a tab that navigates to
 * the file is not given a zoom from another time. The snapshot carries `programs` and `others` so that a
 * shell can show a tab's new program at its percentage before its report is answered (zoomForPrograms).
 */
export class WorkspaceZoom {
  private percent = 100;
  private textPercent = 100;
  private terminalPercent = 100;
  private revision = 0;
  private readonly tabs = new Map<string, number>();
  /** The program each tab shows, as its shell last reported it. */
  private readonly programs = new Map<string, ZoomProgram>();
  /** The percentages a tab keeps for the programs it does not show now, by `kept(tab, program)`. */
  private readonly others = new Map<string, number>();
  private readonly documents = new Map<string, number>();
  /** Files whose percentage is remembered. Every file ever shown was kept, and the whole list is
   * written to disk at each change. */
  static readonly DOCUMENT_LIMIT = 2000;
  private readonly contexts = new Map<number, { ids: Set<string>; active: string | null; documents: Map<string, string> }>();
  onChange?: () => void;
  private readonly targets = new Map<number, { target: ZoomTarget; afterApply?: () => void; contentFactor: () => number; applied?: number }>();
  get factor(): number { return this.percent / 100; }
  get textFactor(): number { return this.textPercent / 100; }
  get terminalFactor(): number { return this.terminalPercent / 100; }
  get snapshot() { return { app: this.percent, text: this.textPercent, terminal: this.terminalPercent, revision: this.revision,
    tabs: Object.fromEntries(this.tabs), programs: Object.fromEntries(this.programs), others: Object.fromEntries(this.others) }; }
  get settings() { return { ...this.snapshot, documents: Object.fromEntries(this.documents) }; }
  private static kept(key: string, program: ZoomProgram): string { return keptZoomKey(key, program); }
  /** The percentage a tab keeps for a program: the one in use if it shows that program now. For tests and diagnostics. */
  programPercent(id: string, program: ZoomProgram): number | undefined {
    const key = tabZoomKey(id);
    return this.programs.get(key) === program ? this.tabs.get(key) : this.others.get(WorkspaceZoom.kept(key, program));
  }
  tabFactor(id: string): number { return (this.tabs.get(tabZoomKey(id)) ?? 100) / 100; }
  /** Called before mounting a newly allocated file tab. Existing IDs, including
   * transferred tabs and tabs navigating to another resource, never reinitialize. */
  initializeTab(id: string, file: string): void {
    const key = tabZoomKey(id);
    if (this.tabs.has(key)) return;
    this.tabs.set(key, this.documents.get(file) ?? 100);
    this.revision++;
    this.onChange?.();
  }
  context(owner: number, ids: unknown, active: unknown, files: unknown = {}, shown: unknown = {}): void {
    if (!Array.isArray(ids) || ids.length > 1000 || !ids.every(id => typeof id === 'string' && id.length < 256)) return;
    const owned = new Set<string>(ids.map(tabZoomKey));
    const documents = new Map<string, string>();
    if (files && typeof files === 'object' && !Array.isArray(files)) for (const [id, file] of Object.entries(files)) {
      if (owned.has(tabZoomKey(id)) && typeof file === 'string' && file.length > 0 && file.length < 32768)
        documents.set(tabZoomKey(id), file);
    }
    const programs = new Map<string, ZoomProgram>();
    if (shown && typeof shown === 'object' && !Array.isArray(shown)) for (const [id, program] of Object.entries(shown)) {
      if (owned.has(tabZoomKey(id)) && isZoomProgram(program)) programs.set(tabZoomKey(id), program);
    }
    // Main's event order is authoritative, including unchanged values on close
    // or departure. Reading-position timestamps/scroll events cannot overwrite it.
    let changed = false;
    const previous = this.contexts.get(owner);
    for (const [id, file] of previous?.documents ?? []) {
      if (documents.get(id) !== file) { this.remember(id, file); changed = true; }
    }
    // A tab that shows another program now: the outgoing file above was recorded at the percentage of the
    // program it was shown in, and the incoming one below is recorded at the percentage the tab takes here.
    // A tab whose program was not known (new, restored, or from a shell that reports none) keeps its percentage.
    let switched = false;
    for (const [id, program] of programs) {
      const before = this.programs.get(id);
      if (before === program) continue;
      this.programs.set(id, program);
      if (before === undefined || !this.tabs.has(id)) continue;
      this.others.set(WorkspaceZoom.kept(id, before), this.tabs.get(id)!);
      this.tabs.set(id, this.others.get(WorkspaceZoom.kept(id, program)) ?? FIRST_PROGRAM_ZOOM);
      this.others.delete(WorkspaceZoom.kept(id, program));
      changed = switched = true;
    }
    // Entering a document in an existing tab also observes that document at the
    // retained tab percentage. A new tab opened immediately afterwards inherits it.
    for (const [id, file] of documents) {
      if (previous?.ids.has(id) && previous.documents.get(id) !== file) { this.remember(id, file); changed = true; }
    }
    for (const id of owned) if (!this.tabs.has(id)) { this.tabs.set(id, 100); changed = true; }
    this.contexts.set(owner, { ids: owned, documents,
      active: typeof active === 'string' && owned.has(tabZoomKey(active)) ? tabZoomKey(active) : null });
    if (changed) this.revision++;
    // A native view that stays with the tab across programs (a page and the PDF it turns into) takes the new factor.
    if (switched) for (const entry of this.targets.values()) this.apply(entry);
    if (changed) this.onChange?.();
  }
  closeOwner(owner: number): void {
    if (!this.contexts.has(owner)) return;
    this.context(owner, [], null);
    this.contexts.delete(owner);
  }
  private remember(id: string, file: string): void {
    // Most recent last: the history of files is trimmed from its oldest end.
    this.documents.delete(file);
    this.documents.set(file, this.tabs.get(tabZoomKey(id)) ?? 100);
    while (this.documents.size > WorkspaceZoom.DOCUMENT_LIMIT) this.documents.delete(this.documents.keys().next().value!);
  }
  activeTab(owner: number): string | null { return this.contexts.get(owner)?.active ?? null; }
  ownsTab(owner: number, id: string): boolean { return this.contexts.get(owner)?.ids.has(tabZoomKey(id)) ?? false; }
  changeTab(id: string, steps: unknown): boolean {
    const key = tabZoomKey(id), previous = this.tabs.get(key) ?? 100;
    const next = tabZoomPercent(previous, steps);
    if (next === undefined || previous === next) return false;
    this.tabs.set(key, next); this.revision++;
    for (const context of this.contexts.values()) {
      const file = context.documents.get(key);
      if (file) this.remember(key, file);
    }
    for (const entry of this.targets.values()) this.apply(entry);
    this.onChange?.(); return true;
  }

  restore(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const saved = value as { app?: unknown; text?: unknown; terminal?: unknown; tabs?: unknown; documents?: unknown; programs?: unknown; others?: unknown };
    const valid = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 50 && v <= 300;
    if (valid(saved.app)) this.percent = saved.app;
    if (valid(saved.text)) this.textPercent = saved.text;
    // Settings written before the split have no terminal factor; terminals
    // followed the text factor then, so inherit it once instead of resetting.
    this.terminalPercent = valid(saved.terminal) ? saved.terminal : this.textPercent;
    if (saved.tabs && typeof saved.tabs === 'object') for (const [id, percent] of Object.entries(saved.tabs).slice(-1000)) {
      if (id.length < 256 && typeof percent === 'number' && Number.isFinite(percent) && percent >= MIN_TAB_ZOOM && percent <= MAX_TAB_ZOOM) this.tabs.set(tabZoomKey(id), percent);
    }
    for (const [id, percent] of this.tabs) {
      if (!id.endsWith(':website')) continue;
      const tabId = id.slice(0, -':website'.length);
      if (!this.tabs.has(tabId)) this.tabs.set(tabId, percent);
      this.tabs.delete(id);
    }
    // Written since 2026-12-02. Settings without them are a tab's one percentage, which stays in use for
    // whatever program the tab is first reported to show.
    if (saved.programs && typeof saved.programs === 'object' && !Array.isArray(saved.programs)) for (const [id, program] of Object.entries(saved.programs).slice(-1000)) {
      if (id.length < 256 && this.tabs.has(id) && isZoomProgram(program)) this.programs.set(id, program);
    }
    if (saved.others && typeof saved.others === 'object' && !Array.isArray(saved.others)) for (const [name, percent] of Object.entries(saved.others).slice(-8000)) {
      const cut = name.lastIndexOf('\n');
      if (cut > 0 && cut < 256 && this.tabs.has(name.slice(0, cut)) && isZoomProgram(name.slice(cut + 1)) && typeof percent === 'number' && Number.isFinite(percent)
        && percent >= MIN_TAB_ZOOM && percent <= MAX_TAB_ZOOM) this.others.set(name, percent);
    }
    if (saved.documents && typeof saved.documents === 'object' && !Array.isArray(saved.documents)) {
      for (const [file, percent] of Object.entries(saved.documents).slice(-WorkspaceZoom.DOCUMENT_LIMIT)) {
        if (file.length > 0 && file.length < 32768 && typeof percent === 'number' && Number.isFinite(percent)
          && percent >= MIN_TAB_ZOOM && percent <= MAX_TAB_ZOOM) this.documents.set(file, percent);
      }
    }
  }

  track(target: ZoomTarget, afterApply?: () => void, content: boolean | (() => number) = false): void {
    if (target.isDestroyed() || this.targets.has(target.id)) return;
    target.setZoomMode?.('isolated');
    const entry: { target: ZoomTarget; afterApply?: () => void; contentFactor: () => number; applied?: number } = { target, afterApply,
      contentFactor: typeof content === 'function' ? content : () => content ? this.textFactor : 1 };
    this.targets.set(target.id, entry);
    const apply = () => { entry.applied = undefined; this.apply(entry); };
    target.on('did-finish-load', apply);
    target.once('destroyed', () => this.targets.delete(target.id));
    apply();
  }

  /** Only bounded integer steps from a validated window/visible preview sender. */
  change(steps: unknown, scope: 'app' | 'text' | 'terminal' = 'app'): boolean {
    if (typeof steps !== 'number' || !Number.isInteger(steps) || Math.abs(steps) > 4) return false;
    const previous = scope === 'app' ? this.percent : scope === 'text' ? this.textPercent : this.terminalPercent;
    const next = steps === 0 ? 100 : Math.max(50, Math.min(300, previous + steps * 10));
    if (next === previous) return false;
    if (scope === 'app') this.percent = next;
    else if (scope === 'text') this.textPercent = next;
    else this.terminalPercent = next;
    this.revision++;
    // Terminals render in the shell; their factor must not re-apply (or focus)
    // any native target. Shells still receive the snapshot through onChange.
    if (scope !== 'terminal') for (const entry of this.targets.values()) this.apply(entry);
    this.onChange?.();
    return true;
  }

  private apply(entry: { target: ZoomTarget; afterApply?: () => void; contentFactor: () => number; applied?: number }): void {
    const { target, afterApply, contentFactor } = entry;
    if (target.isDestroyed()) return;
    try {
      const factor = this.factor * contentFactor();
      if (entry.applied === factor) return;
      target.setZoomFactor(factor); entry.applied = factor;
      afterApply?.();
    } catch {
      // Closing/navigating targets can reject an update. The next load inherits
      // the latest factor; one unavailable target must not block the others.
    }
  }
}
