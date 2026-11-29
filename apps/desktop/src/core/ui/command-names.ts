/**
 * Names that several surfaces show for one command. A menu row, an address-bar tooltip and a save
 * dialog's title take the name from here, so the command is called the same wherever it appears.
 * A menu row adds "…" where a dialog follows.
 */
export const SAVE_AS_PDF = 'Save as PDF';
export const SAVE_AS_MARKDOWN = 'Save as Markdown';
/** Find within what the tab shows. "Search" is kept for looking across files or the web. */
export const FIND = 'Find';
/** "Search Google for “the words…”": what a selection's search is called in every menu. */
export function searchSelectionLabel(engine: string, selection: string): string {
  const words = selection.trim().replace(/\s+/g, ' ');
  return `Search ${engine} for “${words.slice(0, 40)}${words.length > 40 ? '…' : ''}”`;
}
