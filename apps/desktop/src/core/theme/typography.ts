/**
 * One locally installed family for shell, editors, terminals and reading
 * surfaces. Monoplex KR (IBM Plex Mono + IBM Plex Sans KR) keeps Hangul at
 * exactly two Latin cells; D2Coding remains the fallback where it is absent.
 * `--app-font-family` in renderer/style.css must declare the same stack.
 */
export const APP_FONT_FAMILY = '"Monoplex KR", "D2Coding", ui-monospace, monospace';

/**
 * Screen body size of rendered Markdown, before application and tab zoom. It
 * stays in proportion with the 12px app chrome and the 14px source editor.
 */
export const MARKDOWN_FONT_SIZE = 14;
/**
 * Screen body size of the web Reader, a little above Markdown's: 90% of the 18px
 * it had until 2026-11-30. Reader is the Markdown theme scaled by
 * READER_FONT_SIZE / MARKDOWN_FONT_SIZE, so every theme length keeps its
 * proportion to the text.
 */
export const READER_FONT_SIZE = 16.2;

/**
 * Widest reading column in CSS px at 100% content zoom (about 49 Hangul
 * characters of the Reader's 16.2px monospace body, 57 of Markdown's 14px: a
 * Monoplex KR syllable is 1.056em wide). A wider pane centers the column
 * instead of stretching lines across the window. Content zoom changes only the
 * text: the column keeps this width on screen at every tab zoom.
 */
export const DOCUMENT_MEASURE_PX = 840;
/**
 * Widest picture of the web Reader in CSS px: two thirds of the text measure. A
 * picture as wide as the text column fills the pane and pushes the text out of
 * it; news pages draw theirs about this wide. A column narrower than this gives
 * a picture its whole width.
 */
export const READER_PICTURE_MEASURE_PX = 560;
/** Set on the Markdown preview's root by main: its tab zoom, which native zoom also applies to lengths. */
export const CONTENT_ZOOM_PROPERTY = '--setdown-content-zoom';
