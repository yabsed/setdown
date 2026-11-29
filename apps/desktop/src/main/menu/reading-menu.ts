import { clipboard, type MenuItemConstructorOptions } from 'electron';
import { showContextMenu } from './menu-overlay';
import type { WindowState } from '../windows/window-state';
import { readingMenu, type ReadingMenuContext, type ReadingMenuCommand } from '../../core/reading/reading-menu';
import { searchSetting } from '../browser/search-setting';

/**
 * Shows a reading surface's menu and resolves with the row chosen. Copying, searching and opening a
 * link are done here; `command` receives the rest, which only the surface can do.
 * `open(url, background)`: "Open Link in New Tab" stays on this tab, as on a web page.
 */
export function showReadingMenu(state: WindowState, context: ReadingMenuContext,
  valid: () => boolean, open: (url: string, background: boolean) => void,
  command: (command: ReadingMenuCommand) => void = () => {}): Promise<ReadingMenuCommand | null> {
  const selection = context.selection.slice(0, 5_000_000), link = context.link.slice(0, 16_384);
  return new Promise(resolve => {
    const rows = readingMenu({ ...context, selection, link, engine: searchSetting.label() });
    void showContextMenu(state, rows.flatMap((item, index): MenuItemConstructorOptions[] => [
      ...(index && rows[index - 1].group !== item.group ? [{ type: 'separator' as const }] : []),
      { label: item.label, click: () => {
        if (!valid()) { resolve(null); return; }
        if (item.command === 'copy') clipboard.writeText(selection);
        else if (item.command === 'copy-link') clipboard.writeText(link);
        else if (item.command === 'open-link') open(link, true);
        else if (item.command === 'open-link-foreground') open(link, false);
        else if (item.command === 'search') open(searchSetting.url(selection.trim().slice(0, 1000)), false);
        else command(item.command);
        resolve(item.command);
      } }]), { closed: () => resolve(null) });
  });
}
