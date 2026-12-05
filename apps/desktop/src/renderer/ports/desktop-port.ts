import type { MarkTexApi } from '../../protocol/desktop-api';

/** Renderer가 Electron preload에 요구하는 유일한 외부 포트. */
export type DesktopPort = MarkTexApi;

export type ImagePort = Pick<MarkTexApi, 'readImageBytes' | 'setTabZoom' | 'readSiblingImage' | 'copyImage' | 'showImageMenu' | 'setImageFullScreen' | 'onImageFullScreenLeft' | 'files' | 'openLink'>;
export type VideoPort = Pick<MarkTexApi, 'mediaUrl' | 'video' | 'files' | 'setImageFullScreen' | 'onImageFullScreenLeft' | 'pathForFile'>;
export type OfficePort = Pick<MarkTexApi, 'readOfficeBytes' | 'openLink'>;
export type DocxPort = Pick<MarkTexApi, 'openLink'>;
export type PptxPort = Pick<MarkTexApi, 'openLink'>;
export type PdfPort = Pick<MarkTexApi, 'showPdfMenu' | 'readPdfRange' | 'openLink' | 'setTabZoom'>;
export type LocationSuggestionsPort = Pick<MarkTexApi, 'locationSuggestions'>;
