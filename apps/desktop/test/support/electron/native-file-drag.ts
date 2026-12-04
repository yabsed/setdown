import type { Page } from '@playwright/test';
import type { TestApplication } from './electron-app';
import { nativeInput } from './native-input';

/**
 * The Explorer and folder tabs drag their files as OS file drags (file-drag.ts):
 * synthetic DragEvents cannot start one, nor carry files to a web page or to
 * another process. These helpers move the display's real pointer.
 *
 * While Electron runs such a drag the main process answers nothing, so every
 * screen position is worked out before the press.
 */
export async function screenPoint(app: TestApplication, page: Page, point: { x: number; y: number }) {
  const owner = await app.browserWindow(page);
  return owner.evaluate((window, point) => {
    const bounds = window.getContentBounds(), zoom = window.webContents.getZoomFactor();
    return { x: bounds.x + point.x * zoom, y: bounds.y + point.y * zoom };
  }, point);
}
/** Press at a screen position and carry what lies there to another; the caller asserts the hover feedback, then releases. */
export async function carryFile(from: { x: number; y: number }, to: { x: number; y: number }) {
  await nativeInput({ pointer: [from], button: 'down' });
  await nativeInput({ pointer: [{ x: from.x + 10, y: from.y + 6 }, { x: from.x + 22, y: from.y + 14 },
    { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, { x: to.x - 4, y: to.y - 3 }, to] });
  return to;
}
/**
 * An X11 drag source drops with the answer to its previous pointer position.
 * A hand keeps producing positions over the target; do the same once the
 * target has shown that it accepts, then let go.
 */
export async function releaseFile(over: { x: number; y: number }) {
  await nativeInput({ pointer: [{ x: over.x + 2, y: over.y + 1 }, { x: over.x + 1, y: over.y }, over] });
  await nativeInput({ button: 'up' });
}
