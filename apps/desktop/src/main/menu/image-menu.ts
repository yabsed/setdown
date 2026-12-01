import { clipboard, type MenuItemConstructorOptions } from 'electron';
import { showContextMenu } from './menu-overlay';
import type { WindowState } from '../windows/window-state';
import { imageMenu, type ImageMenuCommand, type ImageMenuContext, type ImageMenuItem } from '../../core/image/image-menu';

/**
 * The picture viewer's menu, in the native menu layer: it also opens over a full-screen picture and
 * beside a website playing in another group. Resolves with the chosen command, which the viewer
 * carries out, except copying the path: its document does not hold focus while the menu layer is open.
 */
export function showImageMenu(state: WindowState, context: ImageMenuContext, file: string,
  point?: { x: number; y: number }): Promise<ImageMenuCommand | null> {
  return new Promise(resolve => {
    const choose = (command: ImageMenuCommand) => {
      if (command === 'copy-path') clipboard.writeText(file);
      resolve(command);
    };
    const template = (items: ImageMenuItem[]): MenuItemConstructorOptions[] => items.map(item => item.type === 'separator' ? { type: 'separator' }
      : item.type === 'submenu' ? { label: item.label, submenu: template(item.items) }
      // The accelerator is a hint for the viewer's own key.
      : { label: item.label, enabled: item.enabled, accelerator: item.accelerator, registerAccelerator: false, click: () => choose(item.command),
        ...(item.role ? { type: item.role, checked: item.checked === true } : {}) });
    // The viewer asked; it gets the keyboard back whichever view held it meanwhile.
    void showContextMenu(state, template(imageMenu(context)), { point, source: state.window.webContents, closed: () => resolve(null) });
  });
}
