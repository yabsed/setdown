import { clipboard, type MenuItemConstructorOptions } from 'electron';
import { showContextMenu } from './menu-overlay';
import type { WindowState } from '../windows/window-state';
import type { LocationLinkCommand } from '../../protocol/desktop-api';

/**
 * The menu of a name in the address bar, in the native menu layer. For a folder above the location it
 * is the one place that takes the tab to the folder: a click on the name edits the address. Resolves
 * with the chosen command, which the shell carries out, except copying: its document does not hold
 * focus while the menu layer is open.
 *
 * `own` is the location's own name, the last one. Its menu is Copy Path alone: the tab is already
 * there, and a file cannot always be opened a second time (it has one tab in a group; a PDF, a picture
 * or a notebook has one in the window). A row that works for one location and not for the next is not shown.
 */
export function showLocationLinkMenu(state: WindowState, path: string, point?: { x: number; y: number }, own = false): Promise<LocationLinkCommand | null> {
  return new Promise(resolve => {
    const item = (command: LocationLinkCommand, label: string): MenuItemConstructorOptions => ({ label, click: () => {
      if (command === 'copy-path') clipboard.writeText(path);
      resolve(command);
    } });
    const opens: MenuItemConstructorOptions[] = own ? [] : [item('open', 'Open'), item('open-tab', 'Open in New Tab'), item('open-side', 'Open to the Side'), { type: 'separator' }];
    void showContextMenu(state, [...opens, item('copy-path', 'Copy Path')], { point, closed: () => resolve(null) });
  });
}
