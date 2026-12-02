/** App shortcuts are independent of the focused content's wheel zoom. */
export function appZoomStep(input: { type: string; isComposing?: boolean; control?: boolean;
  meta?: boolean; alt?: boolean; shift?: boolean; key: string }): number | undefined {
  if (input.type !== 'keyDown' || input.isComposing || !input.control || input.alt || input.meta) return;
  if (input.key === '+' || input.key === '=') return 1;
  if (input.key === '-' || input.key === '_') return -1;
  if (input.key === '0' && !input.shift) return 0;
}
/** `tabs` is each tab's percentage in use. `programs` is the program main knows each tab to show, and `others`
 *  the percentages a tab keeps for its other programs, by `keptZoomKey` (see ZOOM_PROGRAMS). */
export type ZoomSnapshot = { app: number; text: number; terminal: number; revision: number; tabs?: Record<string, number>;
  programs?: Record<string, string>; others?: Record<string, number> };
export const tabZoomKey = (id: string) => id.startsWith('git-diff:') ? id.slice('git-diff:'.length).replace(/:[ab]$/, '') : id;

/**
 * The programs a tab can show. A tab keeps a zoom for each program it has shown (decided 2026-12-02): a
 * picture seen at 40 % does not make the folder that follows it in the tab 40 %, and a tab that returns to a
 * picture finds the zoom it last gave pictures. Until then a tab had one number for whatever it showed.
 * No browser, file manager or viewer examined carries a zoom from one kind of content to another (Firefox
 * FullZoom and its media documents, Chromium's HostZoomMap and PDF viewport, gThumb, Nautilus); the tab as
 * the owner is this app's own rule, and the kinds divide it.
 * - `text`: Markdown reader and source, code and plain text, a Git review of them.
 * - `web`: a web page and its Reader, which are one content.
 * - `pdf`: a PDF file and a PDF read from the web.
 * - `image`, `video`, `office`, `notebook`, `folder`, `terminal`: those surfaces.
 */
export const ZOOM_PROGRAMS = ['text', 'web', 'pdf', 'image', 'video', 'office', 'notebook', 'folder', 'terminal'] as const;
export type ZoomProgram = typeof ZOOM_PROGRAMS[number];
export const isZoomProgram = (value: unknown): value is ZoomProgram => ZOOM_PROGRAMS.some(program => program === value);
/** Where a tab keeps the percentage of a program it does not show now. */
export const keptZoomKey = (key: string, program: ZoomProgram): string => `${key}\n${program}`;
/** What a tab starts a program with that it has not shown before. */
export const FIRST_PROGRAM_ZOOM = 100;
/**
 * The snapshot as a shell shows it: every tab at the percentage of the program it shows there (`shown`, by
 * tabZoomKey). Main learns a tab's program from its shell, so main's snapshot is one message behind when a
 * tab starts to show another program, and the surface for that program is drawn before the answer comes.
 * The shell therefore takes the tab's percentage for the new program from the record main will take it from
 * (WorkspaceZoom.context does the same arithmetic), and the first frame already has the right size.
 */
export function zoomForPrograms(value: ZoomSnapshot, shown: ReadonlyMap<string, ZoomProgram>): ZoomSnapshot {
  if (!value.programs || !value.tabs) return value;
  let tabs: Record<string, number> | undefined;
  for (const [key, program] of shown) {
    const known = value.programs[key];
    // A tab whose program main does not know keeps its percentage for the program first reported.
    if (known === undefined || known === program || value.tabs[key] === undefined) continue;
    (tabs ??= { ...value.tabs })[key] = value.others?.[keptZoomKey(key, program)] ?? FIRST_PROGRAM_ZOOM;
  }
  return tabs ? { ...value, tabs } : value;
}
/** The program of a tab, from what it is and the surface it shows. */
export function zoomProgram(tab: { kind?: string; surface?: string; page?: { pdf?: unknown } }): ZoomProgram {
  if (tab.kind === 'web') return tab.page?.pdf ? 'pdf' : 'web';
  if (tab.kind === 'folder' || tab.kind === 'terminal') return tab.kind;
  return isZoomProgram(tab.surface) && tab.surface !== 'text' ? tab.surface : 'text';
}

// Use one content range for every surface, including original-size media.
// Native Chromium targets still constrain the effective app × content factor.
export const MIN_TAB_ZOOM = 10;
export const MAX_TAB_ZOOM = 1000;
export type TabZoomChange = number | { scale: number } | { percent: number };
export function tabZoomPercent(previous: number, change: unknown): number | undefined {
  const clamp = (value: number) => Math.max(MIN_TAB_ZOOM, Math.min(MAX_TAB_ZOOM, value));
  if (change && typeof change === 'object') {
    if ('percent' in change) {
      return typeof change.percent === 'number' && Number.isFinite(change.percent)
        ? clamp(change.percent) : undefined;
    }
    if ('scale' in change && typeof change.scale === 'number' && Number.isFinite(change.scale)
      && change.scale >= .5 && change.scale <= 2) return clamp(previous * change.scale);
    return;
  }
  if (typeof change !== 'number' || !Number.isInteger(change) || Math.abs(change) > 4) return;
  return change === 0 ? 100 : clamp(Number((previous + change * 10).toFixed(10)));
}
