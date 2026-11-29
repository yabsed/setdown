import { ipcMain } from 'electron';
import { showReadingMenu } from '../menu/reading-menu';
import { isPdfDocument, isImageDocument, isVideoDocument, isOfficeDocument } from '../../core/document/document-profile';
import type { DiskVersion } from '../../core/document/document';
import type { WindowIpc } from '../ipc/window-ipc';
import type { WindowState } from '../windows/window-state';
import { canonicalPath } from '../documents/file-system';
import { readPdfRange } from '../documents/pdf-file';
import { readImageBytes } from '../documents/image-file';
import { readOfficeBytes } from '../documents/office-file';
import { exportOfficePdf } from '../documents/office-pdf-exporter';
import { validReadingRecord } from '../../core/reading/reading-position';
import type { ReadingPositionStore } from './reading-position-store';

export function installReadingIpc(channels: WindowIpc, positions: ReadingPositionStore,
  stateFor: (id: number) => WindowState | null, openLink: (owner: number, url: string, background: boolean) => void): void {
  const owned = (state: WindowState, file: string) => state.currentDocument?.path === file
    || state.rendererTabs.some((tab) => !tab.isUntitled && tab.path === file);
  channels.on('reading:save', (state, value: unknown) => {
    if (!state.window.isFocused() || !validReadingRecord(value) || !owned(state, value.path)
      || value.observedAt > Date.now() + 1000) return;
    if ((value.position.kind === 'pdf') !== isPdfDocument(value.path)) return;
    if ((value.position.kind === 'image') !== isImageDocument(value.path)) return;
    if ((value.position.kind === 'video') !== isVideoDocument(value.path)) return;
    if ((value.position.kind === 'office') !== isOfficeDocument(value.path)) return;
    positions.save({ ...value, path: canonicalPath(value.path) });
  });
  // Used only on close/reload, after the final queued save messages.
  ipcMain.on('reading:flush', (event) => {
    if (stateFor(event.sender.id)) positions.flush();
    event.returnValue = null;
  });
  channels.handle('pdf:range', (state, file: string, begin: number, end: number, version: DiskVersion) => {
    if (typeof file !== 'string' || !isPdfDocument(file) || !owned(state, file)) throw new Error('PDF is not open in this window.');
    return readPdfRange(canonicalPath(file), begin, end, version);
  });
  // The menu of a PDF file: the reading menu, as a PDF read from the web has. The file is a PDF already, so nothing is saved as one.
  channels.handle('pdf:selection-menu', (state, file: unknown, text: unknown) => {
    if (typeof file !== 'string' || !isPdfDocument(file) || !owned(state, file) || !state.window.isFocused() || typeof text !== 'string') return null;
    return showReadingMenu(state, { selection: text, link: '', selectAll: false },
      () => !state.window.isDestroyed() && owned(state, file), (url, background) => openLink(state.webContentsId, url, background));
  });
  channels.handle('image:read', (state, file: string, version: DiskVersion) => {
    if (typeof file !== 'string' || !isImageDocument(file) || !owned(state, file)) throw new Error('Image is not open in this window.');
    return readImageBytes(canonicalPath(file), version);
  });
  channels.handle('office:read', (state, file: string, version: DiskVersion) => {
    if (typeof file !== 'string' || !isOfficeDocument(file) || !owned(state, file)) throw new Error('Document is not open in this window.');
    return readOfficeBytes(canonicalPath(file), version);
  });
  channels.handle('office:export-pdf', (state, file: string, version: DiskVersion) => {
    if (typeof file !== 'string' || !isOfficeDocument(file) || !owned(state, file)) throw new Error('Document is not open in this window.');
    return exportOfficePdf(state, canonicalPath(file), version);
  });
}
