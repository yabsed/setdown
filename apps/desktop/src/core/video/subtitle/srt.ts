import { cueMarkup } from './cue-markup';
import type { SubtitleCue } from './sami';

// `00:01:02,500 --> 00:01:04,000`. WebVTT writes a full stop and may leave the hours out; position settings may follow.
const TIMING = /^\s*(?:(\d{1,9}):)?(\d{1,9}):(\d{1,9})[.,](\d{1,9})\s*-->\s*(?:(\d{1,9}):)?(\d{1,9}):(\d{1,9})[.,](\d{1,9})/;
// The fraction is read as a count of milliseconds whatever its width, as FFmpeg's `%d` reads it (vendor/ffmpeg/libavformat/srtdec.c).
const time = (hours: string | undefined, minutes: string, seconds: string, fraction: string) =>
  ((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(fraction);

/**
 * What an SRT line carries besides HTML-like tags, read the way mpv shows it. FFmpeg's SRT reader
 * removes `{\…}` blocks, and its output is an ASS line in which `\N` breaks the line, `\h` is a
 * hard space and `\{` `\}` are braces. `{}` and a word joiner after a backslash are what
 * `cuesToSrt` writes around such characters when they are text. `<00:01.000>` is a WebVTT
 * karaoke time, which would otherwise read as "<" and a number.
 */
const NOT_HTML = /\{\\[^{}]*\}|\{\}|\\[Nnh{}]|\\\u2060|<\d+:\d\d(?::\d\d)?[.,]\d{3}>/g;
function withoutAss(text: string): string {
  return text.replace(NOT_HTML, found => (found[0] !== '\\' ? '' : found === '\\N' ? '\n' : found === '\\n' ? ' ' : found === '\\h' ? '\u00a0'
    : found === '\\\u2060' ? '\\' : found[1]));
}

/**
 * The cues of an SRT or WebVTT file, sorted by start. Cue text follows the same rules as SAMI
 * text: bold, italic, underline and font colour are kept, other tags (WebVTT's `<c.class>` and
 * `<v Name>` among them) are dropped with their text left in place.
 *
 * SRT is read as FFmpeg reads it: a timing line starts a cue and the cue runs to the next timing
 * line, so a blank line inside a cue does not cut it short, and the number above a timing line
 * is the counter, not text. WebVTT ends a cue at its first blank line, which is what keeps NOTE
 * and STYLE blocks and cue names out of the text. A cue that ends at or before its start is
 * dropped. Nothing here throws on any input.
 */
export function parseSrt(text: string): SubtitleCue[] {
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
  const webvtt = lines[0].startsWith('WEBVTT');
  const cues: SubtitleCue[] = [];
  let timing: RegExpExecArray | null = null, payload: string[] = [], open = false;
  const finish = (last: boolean) => {
    if (!timing) return;
    // "17" above the next timing line is that cue's counter. At the end of the file it is more likely a year or a count someone said.
    if (!webvtt && !last && /^\s*\d+\s*$/.test(payload[payload.length - 1] ?? '')) payload.pop();
    const start = time(timing[1], timing[2], timing[3], timing[4]), end = time(timing[5], timing[6], timing[7], timing[8]);
    const markup = cueMarkup(withoutAss(payload.join('\n')), 'break');
    if (end > start && markup) cues.push({ start, end, text: markup });
  };
  for (const line of lines) {
    const found = TIMING.exec(line);
    if (found) {
      finish(false);
      timing = found;
      payload = [];
      open = true;
    } else if (/^[ \t]*$/.test(line)) open = open && !webvtt;
    else if (open) payload.push(line);
  }
  finish(true);
  // FFmpeg sorts by time too; `activeCues` relies on it. The sort is stable, so cues at one time keep the file's order.
  return cues.sort((a, b) => a.start - b.start);
}
