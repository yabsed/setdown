/**
 * Keep a line that holds only an image an image.
 *
 * Crossnote 0.9.35 reads a line of just `![alt](target)` as a file embed
 * unless the target's extension looks like an image. Two kinds of image then
 * break in the preview:
 *
 * - A web image whose address ends in a query,
 *   `https://images.wsj.net/im-85854286?width=1280&size=1.77777778`, has the
 *   "extension" `.77777778`. Crossnote downloads it and prints the JPEG bytes
 *   as text.
 * - A `<…>` destination, which is what Setdown writes when it pastes an image,
 *   is not recognised as a URL. Crossnote joins it to the document folder as a
 *   file name and shows ENOENT.
 *
 * Markdown says both are images. An empty HTML comment at the end of such a
 * line takes it out of Crossnote's embed pattern. markdown-it still renders the
 * same image, and the comment adds no text. Only lines that markdown-it parses
 * as paragraph or heading text are changed, so code, math and HTML blocks keep
 * their characters. A plain local path such as `![](notes.md)` keeps
 * Crossnote's file embed. Line numbers and every original column stay the same:
 * the comment goes after the image, before any trailing spaces.
 */

/** Crossnote's own embed pattern and blockquote prefix, as 0.9.35 applies them. */
const CROSSNOTE_EMBED = /^(\s*)!\[([^\]]*)\]\(([^)]+)\)(?:{([^}]*)})?(\s*)$/;
const CROSSNOTE_BLOCKQUOTE = /^\s*(>+)\s?/;
/** A `<…>` destination or a URL scheme. Two letters or more, so `C:\` stays a path. */
const NOT_A_PLAIN_PATH = /^(?:<|[a-z][a-z\d+.-]+:)/i;
const KEEP_AS_IMAGE = '<!---->';

type BlockToken = { type: string; map: [number, number] | null };
export type BlockParser = {
  block: { parse(src: string, md: unknown, env: object, tokens: BlockToken[]): void };
};

/** Crossnote cuts front matter off before it looks for embeds. */
function frontMatterEnd(text: string): number {
  if (!text.startsWith('---')) return 0;
  const close = text.indexOf('\n---');
  if (close <= 0) return 0;
  const next = text.indexOf('\n', close + 4);
  return next < 0 ? text.length : next + 1;
}

function embedTarget(line: string): string | null {
  const quote = CROSSNOTE_BLOCKQUOTE.exec(line);
  const match = CROSSNOTE_EMBED.exec(quote ? line.slice(quote[0].length) : line);
  return match ? match[3].trim().replace(/\s"[^"]*"\s*$/, '') : null;
}

export function keepStandaloneImagesAsImages(text: string, md: BlockParser): string {
  if (!text.includes('![')) return text;
  // Candidate lines as [line number, start offset, end offset].
  const candidates: [number, number, number][] = [];
  let lineNumber = 0;
  let counted = 0;
  let search = frontMatterEnd(text);
  for (;;) {
    const found = text.indexOf('![', search);
    if (found < 0) break;
    const start = text.lastIndexOf('\n', found - 1) + 1;
    let end = text.indexOf('\n', found);
    if (end < 0) end = text.length;
    for (let index = text.indexOf('\n', counted); index >= 0 && index < start; index = text.indexOf('\n', index + 1)) {
      lineNumber += 1;
    }
    counted = start;
    const target = embedTarget(text.slice(start, end));
    if (target !== null && NOT_A_PLAIN_PATH.test(target)) candidates.push([lineNumber, start, end]);
    search = end + 1;
  }
  if (candidates.length === 0) return text;

  const tokens: BlockToken[] = [];
  md.block.parse(text, md, {}, tokens);
  const inlineLines = new Set<number>();
  for (const token of tokens) {
    if ((token.type === 'paragraph_open' || token.type === 'heading_open') && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) inlineLines.add(line);
    }
  }

  let output = '';
  let copied = 0;
  for (const [line, start, end] of candidates) {
    if (!inlineLines.has(line)) continue;
    const content = text.slice(start, end).trimEnd();
    output += text.slice(copied, start + content.length) + KEEP_AS_IMAGE;
    copied = start + content.length;
  }
  return copied === 0 ? text : output + text.slice(copied);
}
