import { clipboard, type MenuItemConstructorOptions } from 'electron';
import { showContextMenu } from './menu-overlay';
import type { WindowState } from '../windows/window-state';
import { videoMenu, type VideoMenuCommand, type VideoMenuContext } from '../../core/video/video-menu';

/**
 * The player's menu, in the native menu layer like the picture viewer's (image-menu.ts): it also opens over a
 * full-screen video. Resolves with the chosen command, which the player carries out, except copying the path:
 * its document does not hold focus while the menu layer is open.
 */
export function showVideoMenu(state: WindowState, context: VideoMenuContext, file: string, point?: { x: number; y: number }): Promise<VideoMenuCommand | null> {
  return new Promise(resolve => {
    const choose = (command: VideoMenuCommand) => {
      if (command === 'copy-path') clipboard.writeText(file);
      resolve(command);
    };
    const template: MenuItemConstructorOptions[] = videoMenu(context).map(item => item.type === 'separator' ? { type: 'separator' }
      : { label: item.label, accelerator: item.accelerator, registerAccelerator: false, click: () => choose(item.command) });
    void showContextMenu(state, template, { point, source: state.window.webContents, closed: () => resolve(null) });
  });
}
