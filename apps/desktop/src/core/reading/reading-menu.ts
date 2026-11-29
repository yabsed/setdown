import { FIND, SAVE_AS_MARKDOWN, SAVE_AS_PDF, searchSelectionLabel } from '../ui/command-names';

export type ReadingMenuCommand = 'copy' | 'copy-link' | 'open-link' | 'open-link-foreground' | 'search' | 'select-all' | 'find' | 'export-markdown' | 'export-pdf';
/**
 * `engine`: the name of the user's search engine, when it is not the default. `selectAll: false` where
 * only part of the document is on the page (a PDF draws the pages in view), so "all" would not be all.
 */
export type ReadingMenuContext = { selection: string; link: string; markdown?: boolean; pdf?: boolean; engine?: string; selectAll?: boolean };
/** A row of the menu. Rows of one `group` stay together; a rule separates one group from the next. */
export type ReadingMenuRow = { command: ReadingMenuCommand; label: string; group: 'link' | 'selection' | 'document' | 'save' };

/**
 * The menu of a surface made for reading: a rendered Markdown document, a web page in reader mode, a PDF.
 * Its rows carry the names, order and meaning of a web page's own menu, so a link or a selection is
 * handled the same way whichever of them shows it.
 */
export function readingMenu(context: ReadingMenuContext): ReadingMenuRow[] {
  const items: ReadingMenuRow[] = [];
  if (/^https?:\/\//i.test(context.link)) items.push({ command: 'open-link', label: 'Open Link in New Tab', group: 'link' },
    { command: 'open-link-foreground', label: 'Open Link in Foreground Tab', group: 'link' }, { command: 'copy-link', label: 'Copy Link Address', group: 'link' });
  if (context.selection.trim()) items.push({ command: 'copy', label: 'Copy', group: 'selection' },
    { command: 'search', label: searchSelectionLabel(context.engine || 'Google', context.selection), group: 'selection' });
  if (context.selectAll !== false) items.push({ command: 'select-all', label: 'Select All', group: 'document' });
  items.push({ command: 'find', label: FIND, group: 'document' });
  if (context.markdown) items.push({ command: 'export-markdown', label: `${SAVE_AS_MARKDOWN}…`, group: 'save' });
  if (context.pdf) items.push({ command: 'export-pdf', label: `${SAVE_AS_PDF}…`, group: 'save' });
  return items;
}
