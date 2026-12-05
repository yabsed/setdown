import { cueMarkup } from './cue-markup';
import { primaryLanguage } from './language-names';

/** Times in milliseconds. `text` is cue markup: see cue-markup.ts. */
export interface SubtitleCue { start: number; end: number; text: string }
/** One language of a SAMI file: the paragraphs of one `<P Class=…>` name. */
export interface SamiTrack { className: string; name: string; language: string; cues: SubtitleCue[] }

/**
 * How long the last line of a track stays when the file never clears it. SAMI gives a line no
 * end: it stays until the next SYNC of its language. bomi (a map from time to caption, looked up
 * by "latest at or before now"), VLC (`i_stop = -1`, which its decoder shows until the next
 * subtitle) and mpv (FFmpeg leaves the last packet's duration at -1, which mpv reads as about
 * 25 days) all therefore keep the last line up until the film ends, across the credits.
 *
 * None of the three is copied here: a cue needs an end, and SRT cannot write "none". Five seconds
 * reads any line. Of the 14,837 lines in the real sample files that are given an end, half are
 * up for 2.1 s or less and nine in ten for 4.2 s or less. It seldom matters: all but 2 of those
 * files clear their last line themselves.
 */
export const LAST_CUE_MS = 5000;

/** Longer numbers are not times, and would overflow the hour field of the SRT text mpv reads (twelve digits is 31 years). */
const TIME_DIGITS = 12;
/** A file has a handful of languages. Beyond this a class name is junk, and junk must not cost classes × cues. */
const MAX_TRACKS = 32;

const STYLE_OPEN = /<style(?=[\s>])/i;
const STYLE_END = /<\/style|<\/head|<body(?=[\s>])|<sync(?=[\s/>])/i;
const DECLARATION = /\.([^\s{}.,;:#<>]+)\s*\{([^{}]*)\}/g;
// SYNC is taken even without its `>` (a real file has `<SYNC Start=2Lorem ipsum<P Class=KRCC>`): losing one loses the time of what follows.
const SYNC = /<sync(?=[\s/>])([^<>]*)(>?)/gi;
const START = /(?:^|\s)start\s*=\s*["']?\s*(-?)(\d+)/i;
const END = /(?:^|\s)end\s*=\s*["']?\s*(\d+)/i;
const PARAGRAPH = /<p(?=[\s/>])([^<>]*)>/gi;
const CLASS = /(?:^|\s)class\s*=\s*["']?\s*([^"'\s>]+)/i;
const BODY_END = /<\/(?:body|sami)(?=[\s>]|$)/i;

/**
 * Class names that do not begin with a language code. Korean subtitle tools write these two for
 * English and Chinese; neither occurs in the 24 real files (those have KRCC, ENCC and FRCC, which
 * the rule below reads), and `ch` alone would be Chamorro.
 */
const CLASS_LANGUAGE = new Map([['EGCC', 'en'], ['CHCC', 'zh']]);

/**
 * The language a class name stands for when its declaration names none (2 of 24 real files use a
 * class they never declare). The convention is a language or country code, optionally a country,
 * then "CC": KRCC, ENCC, FRCC in the real files, JPCC and CNCC by the same slip as `lang:kr-KR`,
 * ENUSCC in Microsoft's SAMI examples.
 */
function classLanguage(className: string): string {
  const code = /^([A-Z]{2})(?:[A-Z]{2})?CC$/.exec(className);
  return CLASS_LANGUAGE.get(className) ?? (code ? primaryLanguage(code[1]) : '');
}

/** `.KRCC { Name:한국어; lang:ko-KR; SAMIType:CC; }` in the STYLE block: every one of the 24 real files declares its classes this way. */
function declaredClasses(style: string): Map<string, { name: string; language: string }> {
  const classes = new Map<string, { name: string; language: string }>();
  for (const [, className, body] of style.matchAll(DECLARATION)) {
    const value = (wanted: string) => {
      for (const property of body.split(';')) {
        const colon = property.indexOf(':');
        if (colon > 0 && property.slice(0, colon).trim().toLowerCase() === wanted) return property.slice(colon + 1).trim().replace(/^["']|["']$/g, '').trim();
      }
      return '';
    };
    classes.set(className.toUpperCase(), { name: value('name'), language: primaryLanguage(value('lang')) });
  }
  return classes;
}

/** A search whose starting point only moves forward: each stretch of text is searched once, however often the answer is asked for. */
function seeker(find: (from: number) => number): (from: number) => number {
  let found = -2;
  return from => (found !== -1 && found < from ? (found = find(from)) : found);
}

/**
 * The body without its comments. A comment ends at `-->`, but never hides a SYNC: one that is
 * still open when the next SYNC comes ends at its first `>` or, without one, at that SYNC. So a
 * comment closed with a bare `>` or not at all costs its own text and nothing after it. bomi, VLC
 * and FFmpeg do not let a comment hide a SYNC either.
 *
 * `<-- … -->` (2 of 24 real files) is a comment with a typing slip in it. Without its `-->`
 * before the next SYNC it is an arrow someone drew in the dialogue, and stays.
 */
function withoutComments(text: string): string {
  const opener = /<!?--/g, sync = new RegExp(SYNC.source, 'gi');
  const closeFrom = seeker(from => text.indexOf('-->', from));
  const bracketFrom = seeker(from => text.indexOf('>', from));
  const syncFrom = seeker(from => { sync.lastIndex = from; return sync.exec(text)?.index ?? -1; });
  let out = '', kept = 0;
  for (let found; (found = opener.exec(text));) {
    const open = found.index, proper = found[0].length === 4;
    const limit = syncFrom(open) < 0 ? text.length : syncFrom(open);
    // `<!-->` is a whole comment, so its end may begin two characters in; `<-->` is a two-headed arrow.
    const close = closeFrom(open + (proper ? 2 : 3));
    let end: number;
    if (close >= 0 && close < limit) end = close + 3;
    else if (!proper) continue;
    else {
      const bracket = bracketFrom(open + 4);
      end = bracket >= 0 && bracket < limit ? bracket + 1 : limit;
    }
    out += text.slice(kept, open);
    kept = opener.lastIndex = end;
  }
  return out + text.slice(kept);
}

interface Entry { block: number; start: number; end: number; text: string }

/** A track's entries in file order: its own paragraphs, and those without a class, which every language shows. */
function withShared(own: Entry[], shared: Entry[]): Entry[] {
  if (!shared.length) return own;
  const entries: Entry[] = [];
  for (let a = 0, b = 0; a < own.length || b < shared.length;) {
    const mine = own[a], common = shared[b];
    if (mine && common && mine.block === common.block) {
      entries.push({ ...mine, text: [common.text, mine.text].filter(Boolean).join('\n') });
      a++;
      b++;
    } else if (mine && (!common || mine.block < common.block)) { entries.push(mine); a++; }
    else { entries.push(common); b++; }
  }
  return entries;
}

/**
 * Cues from one language's entries. An entry with no text is a "clear": it ends the line before
 * it and makes no cue (23 of 24 real files write `<P>&nbsp;`, 3 write nothing at all).
 */
function cuesOf(entries: Entry[]): SubtitleCue[] {
  // A clear exists to end the line written above it. Timed before that line it ends nothing, and sorted into place it would cut
  // short some other line: one real file gives 781 of its clears the same early time (`Start=2623`), in the middle of its first line.
  const meant = entries.filter((entry, index) => entry.text || !index || entry.start >= entries[index - 1].start);
  // SYNCs out of time order (4 of 24 real files) are put in order. The sort is stable, so entries at one time stay in file order.
  const sorted = meant.sort((a, b) => a.start - b.start);
  const cues: SubtitleCue[] = [];
  for (let index = 0; index < sorted.length; index++) {
    const { start, end: written, text } = sorted[index], next = sorted[index + 1];
    // Two SYNCs at one time: the later in the file is the one shown. FFmpeg gives the earlier a length of zero and VLC replaces it
    // when the later arrives; only bomi stacks the two. Paragraphs inside one SYNC are another matter and are joined as lines.
    if (!text || next?.start === start) continue;
    // `<SYNC Start=4561 End=7000>` (1 of 24 real files): an end the file states can shorten a line, but never run it into the next.
    const end = next ? (written > start ? Math.min(written, next.start) : next.start) : written > start ? written : start + LAST_CUE_MS;
    cues.push({ start, end, text });
  }
  return cues;
}

/**
 * The language tracks of a SAMI (.smi) file. SAMI looks like HTML but no HTML parser reads it:
 * none of the 24 real files closes a SYNC or a P, so the text is cut at `<SYNC Start=ms>` and
 * `<P Class=name>` instead, as bomi's SamiParser cuts it (vendor/bomi/src/bomi/subtitle). A
 * line ends at the next SYNC of its own class, whatever the other classes do in between; FFmpeg
 * puts every class in one track, which is why mpv cannot be given the file as it is.
 *
 * Tracks come in the order the STYLE block declares them, then classes it does not declare. A
 * paragraph without a class belongs to every track; a file that names no class at all is one
 * track. Text that is not SAMI gives no tracks. Nothing here throws on any input.
 */
export function parseSami(text: string): SamiTrack[] {
  const styleOpen = STYLE_OPEN.exec(text), firstSync = text.search(SYNC);
  const styleAt = styleOpen && (firstSync < 0 || styleOpen.index < firstSync) ? styleOpen.index + 6 : -1;
  const afterOpen = styleAt < 0 ? '' : text.slice(styleAt);
  const styleEnd = STYLE_END.exec(afterOpen)?.index ?? afterOpen.length;
  // The class table sits inside an HTML comment by convention, so it is read before comments are removed, and removal starts after it.
  const declared = declaredClasses(afterOpen.slice(0, styleEnd));
  const body = withoutComments(styleAt < 0 ? text : afterOpen.slice(styleEnd));

  const syncs: { at: number; from: number; start: number | null; end: number }[] = [];
  for (const found of body.matchAll(SYNC)) {
    const time = START.exec(found[1]), closed = found[2] === '>';
    // Without `>` the tag is over where its number is; the rest is text. Without a number either, it is not a SYNC but text too.
    if (!closed && !time) continue;
    const start = time && time[2].length <= TIME_DIGITS ? (time[1] ? 0 : Number(time[2])) : null;
    const end = END.exec(found[1]);
    syncs.push({ at: found.index, from: closed ? found.index + found[0].length : found.index + 5 + time!.index + time![0].length,
      start, end: end && end[1].length <= TIME_DIGITS ? Number(end[1]) : 0 });
  }

  const own = new Map<string, Entry[]>(), shared: Entry[] = [];
  syncs.forEach((sync, block) => {
    // A SYNC whose time cannot be read still ends the one before it, but its text has no place on the timeline.
    if (sync.start === null) return;
    const whole = body.slice(sync.from, syncs[block + 1]?.at);
    // bomi and FFmpeg stop reading at </BODY>; what follows it (a second file pasted on, an advert) is not this SYNC's text.
    const content = whole.slice(0, BODY_END.exec(whole)?.index);
    const paragraphs = [...content.matchAll(PARAGRAPH)];
    const lead = cueMarkup(content.slice(0, paragraphs[0]?.index));
    // Text before the first <P>, or a SYNC with no <P> at all (`<SYNC Start=10500>&nbsp;` clears every language in a real file).
    let common: string[] | null = lead || !paragraphs.length ? [lead] : null;
    const texts = new Map<string, string[]>();
    paragraphs.forEach((paragraph, index) => {
      const markup = cueMarkup(content.slice(paragraph.index + paragraph[0].length, paragraphs[index + 1]?.index));
      const className = CLASS.exec(paragraph[1])?.[1].toUpperCase();
      if (!className) (common ??= []).push(markup);
      else if (texts.has(className)) texts.get(className)!.push(markup);
      else if (own.has(className) || own.size < MAX_TRACKS) { texts.set(className, [markup]); if (!own.has(className)) own.set(className, []); }
    });
    const entry = (lines: string[]): Entry => ({ block, start: sync.start!, end: sync.end, text: lines.filter(Boolean).join('\n') });
    if (common) shared.push(entry(common));
    for (const [className, lines] of texts) own.get(className)!.push(entry(lines));
  });

  if (!own.size) {
    // No paragraph names a class: one track, which is the declared class when the file declares exactly one.
    const cues = cuesOf(shared), only = declared.size === 1 ? [...declared][0] : null, className = only?.[0] ?? '';
    return cues.length ? [{ className, name: only?.[1].name ?? '', language: only?.[1].language || classLanguage(className), cues }] : [];
  }
  const order = [...declared.keys()].filter(className => own.has(className)).concat([...own.keys()].filter(className => !declared.has(className)));
  return order.map(className => ({
    className, name: declared.get(className)?.name ?? '', language: declared.get(className)?.language || classLanguage(className),
    cues: cuesOf(withShared(own.get(className)!, shared)),
  })).filter(track => track.cues.length);
}
