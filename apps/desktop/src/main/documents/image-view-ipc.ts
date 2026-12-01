import path from 'node:path';
import { isImageDocument } from '../../core/document/document-profile';
import { readImageMenuContext } from '../../core/image/image-menu';
import { isUpright, readOrientation } from '../../core/image/image-orientation';
import type { FileBrowserService } from '../files/file-browser-service';
import type { WindowIpc } from '../ipc/window-ipc';
import { showImageMenu } from '../menu/image-menu';
import type { ExplorerClipboardStore } from '../project/explorer-clipboard';
import type { WindowState } from '../windows/window-state';
import { canonicalPath } from './file-system';
import { clipboardPng, isPng, MAX_CLIPBOARD_PNG_BYTES } from './image-clipboard';
import { readImageFile } from './image-file';

/** What the picture viewer needs beyond reading its own file: the pictures beside it, the clipboard, its menu and the whole screen. */
export function installImageViewIpc(channels: WindowIpc, files: Pick<FileBrowserService, 'setClipboard'>, clipboard: Pick<ExplorerClipboardStore, 'writePicture'>): void {
  const owned = (state: WindowState, file: unknown): file is string => typeof file === 'string' && isImageDocument(file) && !state.window.isDestroyed()
    && (state.currentDocument?.path === file || state.rendererTabs.some(tab => !tab.isUntitled && tab.path === file));
  // Stepping shows the next picture before the tab has moved to it, and the one after is decoded ahead of time.
  // Only pictures in the folder of one this window already shows are handed out that way.
  channels.handle('image:read-sibling', (state, open: unknown, sibling: unknown) => {
    if (!owned(state, open) || typeof sibling !== 'string' || !path.isAbsolute(sibling) || !isImageDocument(sibling)
      || path.dirname(sibling) !== path.dirname(open)) throw new Error('Image is not beside one open in this window.');
    return readImageFile(canonicalPath(sibling));
  });
  /**
   * Copy as an image viewer copies: the pixels, and the file with them while the picture is shown as the file
   * holds it. `pixels` is the viewer's own PNG, sent after the answer 'needs-pixels' for a format only Chromium decodes.
   */
  channels.handle('image:copy', async (state, file: unknown, view: unknown, pixels: unknown): Promise<'copied' | 'needs-pixels'> => {
    if (!owned(state, file)) throw new Error('Image is not open in this window.');
    const orientation = readOrientation(view && typeof view === 'object' ? view : undefined);
    const { bytes } = await readImageFile(canonicalPath(file));
    let png: Uint8Array | null;
    if (pixels === undefined || pixels === null) png = await clipboardPng(bytes, orientation);
    else if (pixels instanceof Uint8Array && pixels.length <= MAX_CLIPBOARD_PNG_BYTES && isPng(pixels)) png = pixels;
    else throw new Error('The picture could not be copied.');
    if (!png) return 'needs-pixels';
    const picture = { png, ...(/\.svg$/i.test(file) ? { svg: Buffer.from(bytes).toString('utf8') } : {}) };
    if (isUpright(orientation)) await files.setClipboard([file], false, picture);
    else await clipboard.writePicture({ png });
    return 'copied';
  });
  channels.handle('image:context-menu', (state, input: unknown, file: unknown, at: { x?: unknown; y?: unknown } | null) => {
    const context = readImageMenuContext(input);
    if (!context || !owned(state, file)) return null;
    // Renderer CSS pixels to window pixels. Without a point the menu opens at the pointer.
    const zoom = state.window.webContents.getZoomFactor(), x = Number(at?.x), y = Number(at?.y);
    return showImageMenu(state, context, file, Number.isFinite(x) && Number.isFinite(y) ? { x: x * zoom, y: y * zoom } : undefined);
  });
  // A picture fills the screen by taking the window full screen; the viewer then covers the window. Leaving puts
  // the window back only if the viewer was what made it full screen.
  const entered = new Map<number, boolean>(), watched = new Set<number>();
  channels.handle('image:full-screen', (state, on: unknown): boolean => {
    const { window, webContentsId: id } = state;
    if (on === true) {
      if (!watched.has(id)) {
        watched.add(id);
        // The window manager's own way out (a shortcut, a title-bar button) ends the viewer's mode too.
        window.on('leave-full-screen', () => { if (entered.delete(id) && !window.isDestroyed()) window.webContents.send('image:full-screen-left'); });
        window.once('closed', () => { watched.delete(id); entered.delete(id); });
      }
      if (!entered.has(id)) entered.set(id, window.isFullScreen());
      if (!window.isFullScreen()) window.setFullScreen(true);
      return true;
    }
    const wasFullScreen = entered.get(id);
    entered.delete(id);
    if (wasFullScreen === false && window.isFullScreen()) window.setFullScreen(false);
    return false;
  });
}
