/** Serializable page state. Live WebContents and profile data remain in main. */
export type BrowserPage = {
  id: string;
  url: string;
  title: string;
  /** The site's icon as a small PNG data URL, decoded outside the trusted processes. */
  favicon?: string;
  startPage: boolean;
  sleeping?: boolean;
  keepAwake?: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  audible: boolean;
  muted: boolean;
  zoomPercent: number;
  error: string | null;
  pdf?: { token: string; size?: number; error?: string };
  failure?: import('./browser-failure').BrowserFailure;
  /** A passkey or security-key request of this page is waiting for the user's key. */
  securityKey?: boolean;
  /** The site's certificate could not be verified and the user chose to continue. */
  unverified?: boolean;
  protection: 'starting' | 'ready' | 'error';
};

/**
 * Whether "Save as PDF" has something to write for this web tab: a page that loaded (it is printed,
 * or its article in reader mode), or a PDF that arrived whole (its own file is copied).
 */
export const canSaveWebPdf = (page: BrowserPage): boolean =>
  page.pdf ? !!page.pdf.size && !page.pdf.error : !page.startPage && !page.error && !page.sleeping;
