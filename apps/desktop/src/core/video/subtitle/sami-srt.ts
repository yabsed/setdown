import { cueLines, writeCueLines } from './cue-markup';
import type { SubtitleCue } from './sami';

const pad = (value: number, width: number) => String(value).padStart(width, '0');
const timestamp = (ms: number) => `${pad(Math.floor(ms / 3_600_000), 2)}:${pad(Math.floor(ms / 60_000) % 60, 2)}:${pad(Math.floor(ms / 1000) % 60, 2)},${pad(ms % 1000, 3)}`;

/** Stands for a `<` that is text until the whole cue is written, since whether it needs help depends on what follows it. */
const LESS_THAN = '\0';

/**
 * A span's characters for FFmpeg's SRT reader (vendor/ffmpeg/libavcodec/htmlsubtitles.c), which
 * is what mpv reads SRT with. It decodes no entities, so `&`, `>` and `<` are written as they
 * are. Its output is an ASS line, though, and three things in plain words would be read as ASS:
 *  - `{…}` is an override block and is not shown. FFmpeg's own text converters write a `{` as
 *    `\{{}` for this reason (`ff_ass_bprint_text_event` in ass.c): libass shows `\{` as a brace.
 *  - `\N`, `\n` and `\h` are a line break and spaces, and `\{` `\}` are braces. The same FFmpeg
 *    function parts such a backslash from its letter with a word joiner, which libass does not draw.
 */
function srtCharacters(raw: string): string {
  return raw.replace(/\0/g, '').replace(/\\(?=[Nnh{}])|[{<]/g, character => (character === '<' ? LESS_THAN : character === '{' ? '\\{{}' : '\\\u2060'));
}

/**
 * `<` as text. FFmpeg takes `<` for the start of a tag when a `>` follows before any other `<`,
 * and then drops what lies between ("a < b > c" loses " b ", and "<3 … >" loses the lot). A
 * second `<` right after it makes FFmpeg print the first as text, and `<font></font>` is a `<`
 * that changes nothing. A `<` with no `>` after it ("<3", "a < b") is safe as it is.
 */
const guarded = (text: string) => text.replace(/\0(?=[^<>\0]*>)/g, '<<font></font>').replace(/\0/g, '<');

/**
 * SRT text for mpv's `sub-add`. Cue markup maps onto SRT's own `<b>`, `<i>`, `<u>` and
 * `<font color>`; everything else in a cue is text and is written so that FFmpeg shows it as
 * text. Cues are numbered in the order given. A cue with no length or no text is left out:
 * SRT has no way to write either.
 */
export function cuesToSrt(cues: readonly SubtitleCue[]): string {
  const blocks: string[] = [];
  for (const cue of cues) {
    const start = Math.max(0, Math.round(cue.start)), end = Math.round(cue.end);
    // A blank line ends a cue in SRT, so a line without text cannot be written.
    const text = guarded(writeCueLines(cueLines(cue.text).filter(line => line.some(span => /[^ \t]/.test(span.text))), srtCharacters));
    if (!Number.isFinite(end) || !(end > start) || !text) continue;
    blocks.push(`${blocks.length + 1}\n${timestamp(start)} --> ${timestamp(end)}\n${text}\n`);
  }
  return blocks.join('\n');
}
