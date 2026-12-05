import { compareNames } from '../../files/folder-presentation';
import { primaryLanguage } from './language-names';

/** mpv's default `sub-auto-exts` (vendor/mpv/options/options.c), in its order, and `sami`, the long form of `smi`. */
export const SUBTITLE_EXTENSIONS: readonly string[] = ['ass', 'idx', 'lrc', 'mks', 'pgs', 'rt', 'sami', 'sbv', 'scc', 'smi', 'srt', 'srv3', 'ssa', 'sub', 'sup',
  'utf', 'utf-8', 'utf8', 'vtt', 'ytt'];
/** Folders beside the video that are searched as well: Cine's `sub_file_paths` (vendor/cine/src/window.py). */
export const SUBTITLE_DIRECTORIES: readonly string[] = ['sub', 'subs', 'subtitles', 'Sub', 'Subs', 'Subtitles', 'srt', 'srts', 'Srt', 'Srts'];

/** A file found by listing the video's folder (`directory` '') or one of the folders above. */
export interface SubtitleFileCandidate { directory: string; name: string }
/**
 * `exact`: the video's name with a subtitle extension. `language`: that name and a language tag
 * (`.ko`, `.kor`, `.en-US`). `contains`: the video's name somewhere in a longer one.
 *
 * The `language` field is the two-letter code of the tag the name ends in, whatever the rank,
 * and '' without one. Like mpv, the rank takes any two or three letters for a tag, so
 * `movie.xyz.srt` ranks as `language` with a `language` of ''.
 */
export interface SubtitleFileMatch extends SubtitleFileCandidate { rank: 'exact' | 'language' | 'contains'; language: string }

// macOS hands out decomposed names (ᄒ ᅡ ᆫ for 한) and a subtitle copied from elsewhere may not be: mpv converts both sides too.
const folded = (name: string) => name.normalize('NFC').toLowerCase();
/** mpv's `mp_strip_ext` and `mp_get_ext`: the extension follows the last full stop, and leading full stops are not one. */
function splitExtension(name: string): [stem: string, extension: string] {
  const dot = name.lastIndexOf('.');
  return dot < 0 || dot === name.length - 1 || /^\.*$/.test(name.slice(0, dot)) ? [name, ''] : [name.slice(0, dot), name.slice(dot + 1)];
}

const letter = (character: string | undefined) => character !== undefined && /^[a-z]$/i.test(character);
/** Words mpv reads as track flags, not languages: `movie.en.sdh.srt` is English. */
const FLAGS = new Set(['sdh', 'hi', 'cc', 'forced', 'default']);

/**
 * mpv's `mp_guess_lang_from_filename` (vendor/mpv/misc/language.c), step for step: a tag of two
 * or three letters, with optional subtags after hyphens, at the end of the name after a full
 * stop or inside `( )` or `[ ]`, behind any flag words. `at` is where its delimiter stands.
 */
function languageTag(stem: string): { tag: string; at: number } | null {
  if (stem.length < 2) return null;
  let at = stem.length - 1, length = 0, subtags = 0, delimiter = '.';
  if (stem[at] === ')') { delimiter = '('; at--; }
  if (stem[at] === ']') { delimiter = '['; at--; }
  for (;;) {
    while (letter(stem[at])) { length++; at--; }
    if (at >= 0 && length >= 2 && stem[at] === delimiter && FLAGS.has(stem.slice(at + 1, at + 1 + length).toLowerCase())) {
      length = 0;
      at -= delimiter === '.' ? 1 : 2;
      continue;
    }
    // A subtag is one to eight letters.
    if (length < subtags + 1 || length > subtags + 8) return null;
    if (stem[at] !== '-') break;
    length++;
    at--;
    subtags = length;
  }
  return length < subtags + 2 || length > subtags + 3 || at <= 0 || stem[at] !== delimiter ? null : { tag: stem.slice(at + 1, at + 1 + length), at };
}

/**
 * The subtitle files that belong to a video, best first, as mpv's `sub-auto=fuzzy` picks and
 * orders them (the priorities in vendor/mpv/player/external_files.c): the exact name, then the
 * name followed by a language tag, then names that begin with the video's name and end in a
 * tag (`movie.1080p.ko.srt`), then names that merely contain it. Within one of those the video's
 * own folder comes before the subtitle folders, and names are in the order a folder shows them.
 *
 * Two departures from mpv. Names are compared without case throughout; mpv does so for all but
 * the "contains" test, which leaves `MOVIE.extra.srt` out for `movie.mkv` for no stated reason.
 * And a language mpv was told to prefer (`--slang`) does not lift a file: choosing the language
 * is done by the player, with the tracks in hand.
 *
 * Like mpv, a `.sub` beside an `.idx` of the same name is left out: the `.idx` loads both.
 */
export function matchSubtitleFiles(videoFileName: string, candidates: readonly SubtitleFileCandidate[]): SubtitleFileMatch[] {
  const video = splitExtension(folded(videoFileName.slice(Math.max(videoFileName.lastIndexOf('/'), videoFileName.lastIndexOf('\\')) + 1)))[0].trim();
  if (!video) return [];
  const names = new Set(candidates.map(candidate => `${candidate.directory}/${folded(candidate.name)}`));
  const directories = ['', ...SUBTITLE_DIRECTORIES];
  const matches: { match: SubtitleFileMatch; priority: number; directory: number }[] = [];
  for (const candidate of candidates) {
    const [untrimmed, extension] = splitExtension(folded(candidate.name)), stem = untrimmed.trim();
    if (!SUBTITLE_EXTENSIONS.includes(extension)) continue;
    if (extension === 'sub' && names.has(`${candidate.directory}/${untrimmed}.idx`)) continue;
    const language = languageTag(stem), begins = stem.startsWith(video);
    const priority = stem === video ? 4 : begins && language?.at === video.length ? 3 : begins && language ? 2 : stem.includes(video) ? 1 : 0;
    if (!priority) continue;
    const directory = directories.indexOf(candidate.directory);
    matches.push({ priority, directory: directory < 0 ? directories.length : directory, match: {
      directory: candidate.directory, name: candidate.name, rank: priority === 4 ? 'exact' : priority === 3 ? 'language' : 'contains',
      language: language ? primaryLanguage(language.tag) : '',
    } });
  }
  // Array.prototype.sort is stable, so files the three keys cannot tell apart keep the order they were listed in.
  return matches.sort((a, b) => b.priority - a.priority || a.directory - b.directory || compareNames(a.match.name, b.match.name)).map(entry => entry.match);
}
