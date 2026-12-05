import { catalogLanguage } from './language-catalog';

/** Shared policy: no Monaco, filesystem, renderer or worker dependency. */
export const MARKDOWN_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkdn', 'mkd', 'rmd', 'qmd', 'mdx'];
/** Every picture format Chromium decodes, animated ones included. TIFF, HEIC, JPEG XL and camera raw files are not among them. */
export const IMAGE_EXTENSIONS = ['png', 'apng', 'jpg', 'jpeg', 'jfif', 'webp', 'gif', 'avif', 'svg', 'bmp', 'ico'];
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon' };
export function imageMimeType(filePath: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(filePath)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(IMAGE_TYPES, extension) ? IMAGE_TYPES[extension] : undefined;
}
export const isImageDocument = (filePath: string): boolean => !!imageMimeType(filePath);
/**
 * What the video player opens: the containers FFmpeg reads that people keep films and recordings in. `ts` and `mts`
 * (MPEG transport streams) are not here, because in this application those names are TypeScript's.
 */
const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mk3d: 'video/x-matroska', avi: 'video/x-msvideo', divx: 'video/x-msvideo',
  mov: 'video/quicktime', qt: 'video/quicktime', wmv: 'video/x-ms-wmv', asf: 'video/x-ms-asf', flv: 'video/x-flv', f4v: 'video/mp4',
  mpg: 'video/mpeg', mpeg: 'video/mpeg', mpe: 'video/mpeg', m2v: 'video/mpeg', vob: 'video/mpeg', m2ts: 'video/mp2t', trp: 'video/mp2t',
  '3gp': 'video/3gpp', '3g2': 'video/3gpp2', ogv: 'video/ogg', ogm: 'video/ogg', rm: 'application/vnd.rn-realmedia', rmvb: 'application/vnd.rn-realmedia-vbr',
  mxf: 'application/mxf', wtv: 'video/x-ms-wtv', dv: 'video/x-dv', nut: 'video/x-nut',
};
export const VIDEO_EXTENSIONS = Object.keys(VIDEO_TYPES);
export function videoMimeType(filePath: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(filePath)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(VIDEO_TYPES, extension) ? VIDEO_TYPES[extension] : undefined;
}
export const isVideoDocument = (filePath: string): boolean => !!videoMimeType(filePath);
/** Microsoft Office and Hancom Hangul families shown by the read-only Office viewer; OpenDocument and CSV are not routed here. */
const OFFICE_FAMILIES = {
  word: ['docx', 'docm', 'dotx', 'dotm', 'doc', 'dot'],
  spreadsheet: ['xlsx', 'xlsm', 'xltx', 'xltm', 'xlsb', 'xls', 'xlt'],
  presentation: ['pptx', 'pptm', 'potx', 'potm', 'ppsx', 'ppsm', 'ppt', 'pot'],
  hangul: ['hwp', 'hwpx'],
} as const;
export type OfficeFamily = keyof typeof OFFICE_FAMILIES;
export const OFFICE_EXTENSIONS: readonly string[] = Object.values(OFFICE_FAMILIES).flat();
export function officeFamily(filePath: string): OfficeFamily | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(filePath)?.[1].toLowerCase() ?? '';
  return (Object.keys(OFFICE_FAMILIES) as OfficeFamily[]).find(family => (OFFICE_FAMILIES[family] as readonly string[]).includes(extension));
}
export const isOfficeDocument = (filePath: string): boolean => !!officeFamily(filePath);
/** The editors that replace the read-only viewer, and the one name each takes: `.docx` for the Word editor and `.pptx` for the
 * presentation editor. Macro-enabled, template, slide-show and legacy binary files stay in the viewer.
 * A candidate is edited only when main also verified its content (`officeEditorOf`). */
export type OfficeEditor = 'word' | 'presentation';
export const officeEditorFor = (filePath: string): OfficeEditor | undefined =>
  /\.docx$/i.test(filePath) ? 'word' : /\.pptx$/i.test(filePath) ? 'presentation' : undefined;
export const isEditableOfficeDocument = (filePath: string): boolean => !!officeEditorFor(filePath);
/** Documents without a text model or text save path. An editable Office document saves through its own content owner. */
export const isReadOnlyDocument = (filePath: string): boolean =>
  isPdfDocument(filePath) || isImageDocument(filePath) || isVideoDocument(filePath) || isOfficeDocument(filePath);
const MARKDOWN = /\.(?:md|markdown|mdown|mkdn|mkd|rmd|qmd|mdx)$/i;
const BINARY = new Set(('pdf png jpg jpeg gif webp avif bmp ico icns tif tiff heic '
  + 'zip gz bz2 xz zst 7z rar tar tgz jar war odt ods odp '
  + OFFICE_EXTENSIONS.join(' ') + ' '
  + 'exe dll so dylib bin class pyc pyo wasm sqlite sqlite3 db woff woff2 ttf otf eot '
  + VIDEO_EXTENSIONS.join(' ') + ' '
  + 'mp3 m4a wav ogg flac psd ai sketch').split(' '));

export const isNotebookDocument = (filePath: string): boolean => /\.ipynb$/i.test(filePath);
export type DocumentSurface = 'notebook' | 'viewer' | 'editor' | 'pdf' | 'image' | 'video' | 'office';
export type DocumentProfile = { readonly kind: 'markdown' | 'text' | 'pdf' | 'image' | 'video' | 'office'; readonly preview: 'markdown' | 'pdf' | 'image' | 'video' | 'office' | null };
const pdf: DocumentProfile = Object.freeze({ kind: 'pdf', preview: 'pdf' });
const image: DocumentProfile = Object.freeze({ kind: 'image', preview: 'image' });
const video: DocumentProfile = Object.freeze({ kind: 'video', preview: 'video' });
const office: DocumentProfile = Object.freeze({ kind: 'office', preview: 'office' });
export const isPdfDocument = (filePath: string): boolean => /\.pdf$/i.test(filePath);
export const isOpenableDocument = (filePath: string): boolean => isReadOnlyDocument(filePath) || isTextCandidate(filePath);
const markdown: DocumentProfile = Object.freeze({ kind: 'markdown', preview: 'markdown' });
const text: DocumentProfile = Object.freeze({ kind: 'text', preview: null });
export const isMarkdownDocument = (filePath: string): boolean => MARKDOWN.test(filePath);
export const documentProfile = (filePath: string): DocumentProfile => isMarkdownDocument(filePath) ? markdown : isPdfDocument(filePath) ? pdf : isImageDocument(filePath) ? image : isVideoDocument(filePath) ? video : isOfficeDocument(filePath) ? office : text;
export const fileName = (filePath: string): string => filePath.split(/[\\/]/).at(-1) ?? filePath;
/** A cheap navigation/search filter, NOT proof that bytes are editable text. */
export function isTextCandidate(filePath: string): boolean {
  const name = fileName(filePath);
  return !BINARY.has(name.includes('.') ? name.split('.').at(-1)!.toLowerCase() : '');
}
export function documentSurface(filePath: string, preferred: DocumentSurface = 'viewer'): DocumentSurface {
  return isNotebookDocument(filePath) ? 'notebook' : isPdfDocument(filePath) ? 'pdf' : isImageDocument(filePath) ? 'image'
    : isVideoDocument(filePath) ? 'video' : isOfficeDocument(filePath) ? 'office'
    : isMarkdownDocument(filePath) ? (preferred === 'editor' ? 'editor' : 'viewer') : 'editor';
}
export type RegisteredLanguage = {
  id: string; extensions?: readonly string[]; filenames?: readonly string[];
  filenamePatterns?: readonly string[]; firstLine?: string;
};
function matchesPattern(name: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`).test(name);
}
/** Call only at model creation/retargeting; highlighting never gates file opening. */
export function documentLanguage(filePath: string, languages: readonly RegisteredLanguage[], firstLine = ''): string {
  if (isMarkdownDocument(filePath)) return 'markdown';
  const cLanguage = filePath.endsWith('.C') || /\.(cc|cpp|cxx|c\+\+|hh|hpp|hxx|h\+\+|ipp|inl|tpp|ixx|cppm)$/i.test(filePath) ? 'cpp' : /\.(c|h)$/.test(filePath) ? 'c' : undefined;
  if (cLanguage && languages.some(language => language.id === cLanguage)) return cLanguage;
  const known = catalogLanguage(filePath, firstLine);
  if (known) return known.id;
  const name = fileName(filePath);
  const lower = name.toLowerCase();
  const exact = languages.find((language) => language.filenames?.includes(name));
  if (exact) return exact.id;
  let found: string | undefined;
  let longest = 0;
  for (const language of languages) for (const extension of language.extensions ?? []) {
    if (extension.length > longest && lower.endsWith(extension.toLowerCase())) {
      found = language.id; longest = extension.length;
    }
  }
  if (found) return found;
  const pattern = languages.find((language) => language.filenamePatterns?.some((value) => matchesPattern(name, value)));
  if (pattern) return pattern.id;
  if ((name === '.env' || name.startsWith('.env.')) && languages.some((language) => language.id === 'ini')) return 'ini';
  for (const language of languages) {
    if (!language.firstLine) continue;
    try { if (new RegExp(language.firstLine).test(firstLine.slice(0, 256))) return language.id; }
    catch { /* A malformed contributed hint cannot prevent opening plain text. */ }
  }
  return 'plaintext';
}
