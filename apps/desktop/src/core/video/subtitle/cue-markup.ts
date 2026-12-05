import type { SubtitleCue } from './sami';

/**
 * The text of a cue is kept in a markup small enough to check by eye: `<b>`, `<i>`, `<u>`,
 * `<font color="#rrggbb">`, a line feed between lines, and `&lt;` `&gt;` `&amp;` for those three
 * characters as text. Every line closes what it opened, so a line can be drawn or converted on
 * its own. `cueMarkup` writes it from what subtitle files contain; `cueLines` reads it back.
 */
export interface CueSpan { text: string; bold: boolean; italic: boolean; underline: boolean; color: string | null }
type Style = Omit<CueSpan, 'text'>;

/**
 * The CSS colour names. They are the 140 of FFmpeg's `color_table` (vendor/ffmpeg/libavutil/
 * parseutils.c), which is what mpv reads `<font color>` with, and Qt's QColor (bomi) knows the
 * same set; `mediumpurple` has the CSS value where FFmpeg keeps an older one. Real SMI files go
 * beyond the sixteen basic names (`gold`, `skyblue`, `lightblue`, `violet`), so the whole list
 * is here. "grey" spellings are looked up as "gray".
 */
const COLOR_NAMES = new Map(('aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 '
  + 'black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 '
  + 'chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff '
  + 'darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkkhaki:bdb76b '
  + 'darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a '
  + 'darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 '
  + 'deepskyblue:00bfff dimgray:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 '
  + 'fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 green:008000 '
  + 'greenyellow:adff2f honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c '
  + 'lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 '
  + 'lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgreen:90ee90 lightgray:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a '
  + 'lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 '
  + 'limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa mediumblue:0000cd '
  + 'mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee mediumspringgreen:00fa9a '
  + 'mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 '
  + 'navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 '
  + 'orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:d87093 papayawhip:ffefd5 '
  + 'peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 purple:800080 red:ff0000 rosybrown:bc8f8f '
  + 'royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d '
  + 'silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd slategray:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 '
  + 'tan:d2b48c teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff '
  + 'whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32').split(' ').map(entry => entry.split(':') as [string, string]));

/**
 * A `<font color>` value as `#rrggbb`, or null when it names no colour. Files write `#ffff00`,
 * `ffff00` (7 of 24 real SMI files) and `yellow` (9 of 24); `#fc0` and FFmpeg's `rrggbbaa` are
 * read too, the latter without its transparency.
 */
export function cssColor(value: string): string | null {
  const name = value.trim().replace(/^#+/, '').toLowerCase();
  if (/^[0-9a-f]+$/.test(name)) {
    if (name.length === 6 || name.length === 8) return `#${name.slice(0, 6)}`;
    return name.length === 3 ? `#${name[0]}${name[0]}${name[1]}${name[1]}${name[2]}${name[2]}` : null;
  }
  const hex = COLOR_NAMES.get(name.replace('grey', 'gray'));
  return hex ? `#${hex}` : null;
}

const sameStyle = (a: Style, b: Style) => a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.color === b.color;
function put(line: CueSpan[], text: string, style: Style): void {
  const last = line[line.length - 1];
  if (last && sameStyle(last, style)) last.text += text;
  else line.push({ text, bold: style.bold, italic: style.italic, underline: style.underline, color: style.color });
}

const blank = (character: string) => character === ' ' || character === '\u00a0';
/**
 * A line without the spaces and no-break spaces at its ends; a line of nothing else comes back
 * empty. `&nbsp;` alone is how SAMI writes "nothing", so it cannot count as text at an edge.
 * Other wide spaces (U+3000, which real files colour and stack to place text) are kept.
 */
function trimmed(line: CueSpan[]): CueSpan[] {
  let first = 0, last = line.length - 1;
  for (; first <= last; first++) {
    const text = line[first].text;
    let at = 0;
    while (at < text.length && blank(text[at])) at++;
    if (at < text.length) { line[first].text = text.slice(at); break; }
  }
  for (; last >= first; last--) {
    const text = line[last].text;
    let end = text.length;
    while (end > 0 && blank(text[end - 1])) end--;
    if (end > 0) { line[last].text = text.slice(0, end); break; }
  }
  return line.slice(first, last + 1);
}

const ENTITY = /&(?:#x([0-9a-f]{1,6});|#(\d{1,7});|(nbsp|amp|lt|gt|quot|apos|lrm|rlm);|nbsp(?![0-9a-z]))/gi;
const NAMED: Record<string, string> = { nbsp: '\u00a0', amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', lrm: '\u200e', rlm: '\u200f' };
/** Decoded in one pass, so `&amp;lt;` stays the four characters `&lt;`. An unknown or broken reference is left as written. */
function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY, (whole, hex?: string, decimal?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()];
    if (!hex && !decimal) return '\u00a0';
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? whole : String.fromCodePoint(code);
  });
}

/**
 * A tag is `<`, an optional `/`, a name made of letters and digits, and everything up to the
 * next `>`, with no `<` on the way. Anything else that starts with `<` is text: "<3", "a < b",
 * "<name@example.com>", and a tag whose `>` never comes. The same choice as FFmpeg's SRT reader
 * (vendor/ffmpeg/libavcodec/htmlsubtitles.c), whose rule is to drop markup it does not know
 * but never the words. `.class` after the name is WebVTT's (`<c.yellow>`).
 */
const TAG = /<(\/?)([a-z][a-z0-9]*)(?:\.[^\s<>.]*)*(?=[\s/>])([^<>]*)>/iy;
const COLOR_ATTRIBUTE = /(?:^|\s)color\s*=\s*["']?\s*([^"'\s>]+)/i;
const SPACE = ' \t\n\r\f\v';
// Characters that are not text: control codes (a NUL would end the string mpv is handed) and a byte order mark in mid-file.
const NOT_TEXT = /[\u0000-\u0008\u000e-\u001f\u007f\ufeff]/g;
const bracketed = (note: string) => '(（'.includes(note[0]) && ')）'.includes(note[note.length - 1]);

/**
 * Cue markup from the inside of a SAMI paragraph or the lines of an SRT/WebVTT cue. Only bold,
 * italic, underline, font colour and line breaks survive; other tags go and their text stays.
 * White space collapses as HTML's does. With `newlines` set to 'break' a line feed in the source
 * is a line break (SRT, WebVTT) instead of white space (SAMI).
 *
 * What a file leaves open is closed at the end, and a closing tag with nothing to close is
 * ignored: only 607 of the 1,683 `<font>` tags in the 24 real SMI files are ever closed.
 */
export function cueMarkup(source: string, newlines: 'space' | 'break' = 'space'): string {
  const lines: CueSpan[][] = [[]];
  // Depth counters, not flags: `<b>a<b>b</b>c</b>` keeps "c" bold, and `<b>a<i>b</b>c</i>` still ends each where the file says.
  let bold = 0, italic = 0, underline = 0;
  const colors: (string | null)[] = [];       // one per open <font>, each the colour in effect inside it
  let gap: Style | null = null;               // white space since the last character, in the style it was written in
  let ruby = 0, skipping = false;
  let annotation: string | null = null;       // the text of an open <rt>
  const style = (): Style => ({ bold: bold > 0, italic: italic > 0, underline: underline > 0, color: colors[colors.length - 1] ?? null });
  const lineBreak = () => { lines.push([]); gap = null; };

  const word = (text: string) => {
    const line = lines[lines.length - 1];
    if (gap) put(line, ' ', gap);
    gap = null;
    put(line, text, style());
  };
  const write = (raw: string) => {
    if (skipping) return;
    const text = decodeEntities(raw).replace(NOT_TEXT, '');
    if (annotation !== null) { annotation += text; return; }
    for (let at = 0; at < text.length;) {
      let end = at;
      if (SPACE.includes(text[at])) {
        while (end < text.length && SPACE.includes(text[end])) {
          if (text[end] === '\n' && newlines === 'break') lineBreak();
          end++;
        }
        if (lines[lines.length - 1].length) gap ??= style();
      } else {
        while (end < text.length && !SPACE.includes(text[end])) end++;
        word(text.slice(at, end));
      }
      at = end;
    }
  };
  // `<ruby>君<rt>きみ</rt></ruby>` is written 君(きみ). The one real file with ruby already has the brackets inside <rt>.
  const closeAnnotation = () => {
    const note = annotation?.replace(/[ \t\n\r\f\v]+/g, ' ').trim();
    annotation = null;
    if (note) word(bracketed(note) ? note : `(${note})`);
  };

  const tag = (closing: boolean, name: string, attributes: string) => {
    if (name === 'br') { if (annotation === null) lineBreak(); else annotation += ' '; }
    else if (name === 'b') bold = Math.max(0, bold + (closing ? -1 : 1));
    else if (name === 'i') italic = Math.max(0, italic + (closing ? -1 : 1));
    else if (name === 'u') underline = Math.max(0, underline + (closing ? -1 : 1));
    else if (name === 'font') {
      if (closing) colors.pop();
      else {
        const color = COLOR_ATTRIBUTE.exec(attributes);
        colors.push((color && cssColor(color[1])) ?? colors[colors.length - 1] ?? null);
      }
    } else if (name === 'ruby') {
      closeAnnotation();
      skipping = false;
      ruby = Math.max(0, ruby + (closing ? -1 : 1));
    } else if (name === 'rt' && (ruby || closing)) {
      closeAnnotation();
      skipping = false;
      if (!closing) annotation = '';
    } else if (name === 'rp' && (ruby || closing)) skipping = !closing;   // <rp>(</rp> is for readers without ruby: the brackets are added here
  };

  for (let at = 0; at < source.length;) {
    const open = source.indexOf('<', at);
    if (open < 0) { write(source.slice(at)); break; }
    if (open > at) write(source.slice(at, open));
    TAG.lastIndex = open;
    const found = TAG.exec(source);
    if (found) tag(found[1] === '/', found[2].toLowerCase(), found[3]);
    else write('<');
    at = found ? TAG.lastIndex : open + 1;
  }
  closeAnnotation();
  const shown = lines.map(trimmed).filter(line => line.length);
  // Wide spaces hold a place between lines of text, but a cue of nothing else shows nothing: that is a clear, like `&nbsp;`.
  return shown.some(line => line.some(span => /\S/.test(span.text))) ? writeCueLines(shown, escaped) : '';
}

const escaped = (text: string) => text.replace(/[&<>]/g, character => (character === '&' ? '&amp;' : character === '<' ? '&lt;' : '&gt;'));
const openTag = (mark: string) => (mark.startsWith('#') ? `<font color="${mark}">` : `<${mark}>`);
const closeTag = (mark: string) => (mark.startsWith('#') ? '</font>' : `</${mark}>`);

/**
 * Lines written as tags and text, each line closed at its end. `text` decides how a span's
 * characters are written: escaped for cue markup, as they are for SRT.
 */
export function writeCueLines(lines: readonly (readonly CueSpan[])[], text: (raw: string) => string): string {
  return lines.map(line => {
    const open: string[] = [];
    let out = '';
    for (const span of line) {
      const color = span.color && /^#[0-9a-f]{6}$/i.test(span.color) ? span.color.toLowerCase() : null;
      const want = [span.bold && 'b', span.italic && 'i', span.underline && 'u', color].filter((mark): mark is string => !!mark);
      let shared = 0;
      while (shared < open.length && shared < want.length && open[shared] === want[shared]) shared++;
      while (open.length > shared) out += closeTag(open.pop()!);
      for (const mark of want.slice(shared)) { open.push(mark); out += openTag(mark); }
      out += text(span.text);
    }
    while (open.length) out += closeTag(open.pop()!);
    return out;
  }).join('\n');
}

const MARKUP = /\n|<(\/?)([biu])>|<font color="(#[0-9a-f]{6})">|<\/font>|&(lt|gt|amp);|[^\n<&]+|[<&]/gi;

/**
 * A cue's lines as styled runs of text, for drawing it as DOM nodes without innerHTML. It reads
 * the markup `cueMarkup` writes; anything else in the text is shown as the characters it is.
 */
export function cueLines(text: string): CueSpan[][] {
  if (!text) return [];
  const lines: CueSpan[][] = [[]];
  let bold = 0, italic = 0, underline = 0;
  const colors: string[] = [];
  for (const token of text.matchAll(MARKUP)) {
    const [whole, closing, flag, color, entity] = token;
    if (whole === '\n') lines.push([]);
    else if (flag === 'b' || flag === 'B') bold = Math.max(0, bold + (closing ? -1 : 1));
    else if (flag === 'i' || flag === 'I') italic = Math.max(0, italic + (closing ? -1 : 1));
    else if (flag) underline = Math.max(0, underline + (closing ? -1 : 1));
    else if (color) colors.push(color.toLowerCase());
    else if (whole.length === 7 && whole.toLowerCase() === '</font>') colors.pop();
    else {
      const characters = entity ? NAMED[entity.toLowerCase()] : whole;
      put(lines[lines.length - 1], characters, { bold: bold > 0, italic: italic > 0, underline: underline > 0, color: colors[colors.length - 1] ?? null });
    }
  }
  return lines;
}

// The latest end among a list's cues up to each index: what lets the search below stop as soon as nothing earlier can still be showing.
const latestEnds = new WeakMap<readonly SubtitleCue[], Float64Array>();
function endsUpTo(cues: readonly SubtitleCue[]): Float64Array {
  let ends = latestEnds.get(cues);
  if (!ends || ends.length !== cues.length) {
    ends = new Float64Array(cues.length);
    for (let index = 0, latest = -Infinity; index < cues.length; index++) ends[index] = latest = Math.max(latest, cues[index].end);
    latestEnds.set(cues, ends);
  }
  return ends;
}

/**
 * The cues on screen at `timeMs` (start included, end excluded), in list order. `cues` is sorted
 * by start and not changed after the first call: a binary search finds the last cue that has
 * started, and the walk back from it ends where every earlier cue is over. SAMI cues never
 * overlap within a track, but SRT cues do (a sign that stays up while dialogue passes).
 */
export function activeCues(cues: readonly SubtitleCue[], timeMs: number): SubtitleCue[] {
  let low = 0, high = cues.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cues[middle].start <= timeMs) low = middle + 1;
    else high = middle;
  }
  const ends = endsUpTo(cues), active: SubtitleCue[] = [];
  for (let index = low - 1; index >= 0 && ends[index] > timeMs; index--) if (cues[index].end > timeMs) active.push(cues[index]);
  return active.reverse();
}
