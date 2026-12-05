import { promises as fs } from 'node:fs';
import path from 'node:path';
import { cuesToSrt } from '../../core/video/subtitle/sami-srt';
import { parseSami, type SubtitleCue } from '../../core/video/subtitle/sami';
import { parseSrt } from '../../core/video/subtitle/srt';
import { decodeSubtitleBytes } from '../../core/video/subtitle/subtitle-encoding';
import { matchSubtitleFiles, SUBTITLE_DIRECTORIES, SUBTITLE_EXTENSIONS, type SubtitleFileCandidate } from '../../core/video/subtitle/subtitle-files';

/** A subtitle file larger than this is not a subtitle file. */
const MAX_SUBTITLE_BYTES = 32 * 1024 * 1024;
/** More matches than this beside one video are a folder of something else. */
const MAX_FILES = 24;
const extensionOf = (file: string) => path.extname(file).slice(1).toLowerCase();
export const isSami = (file: string): boolean => ['smi', 'sami'].includes(extensionOf(file));
export const isSubtitleFile = (file: string): boolean => SUBTITLE_EXTENSIONS.includes(extensionOf(file));

export type FoundSubtitle = { path: string; language: string };

/**
 * The subtitle files that belong to a video: in its folder and in the subtitle folders beside it, by mpv's fuzzy
 * rule (core/video/subtitle/subtitle-files.ts). Setdown looks itself, with mpv's own search off, because an SMI
 * file must come through Setdown's parser: FFmpeg's merges its languages into one track.
 */
export async function findSubtitles(video: string): Promise<FoundSubtitle[]> {
  const folder = path.dirname(video), candidates: SubtitleFileCandidate[] = [];
  // Where names differ only by case, `sub` and `Sub` are one folder: it is read once.
  const read = new Set<string>();
  const list = async (directory: string) => {
    try {
      const { dev, ino } = await fs.stat(path.join(folder, directory)), identity = `${dev}:${ino}`;
      if (read.has(identity)) return;
      read.add(identity);
      for (const entry of await fs.readdir(path.join(folder, directory), { withFileTypes: true }))
        if (!entry.isDirectory() && isSubtitleFile(entry.name)) candidates.push({ directory, name: entry.name });
    } catch { /* A folder that is not there holds no subtitles. */ }
  };
  await list('');
  await Promise.all(SUBTITLE_DIRECTORIES.map(list));
  return matchSubtitleFiles(path.basename(video), candidates).slice(0, MAX_FILES)
    .map(match => ({ path: path.join(folder, match.directory, match.name), language: match.language }));
}

async function readText(file: string): Promise<string> {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > MAX_SUBTITLE_BYTES) throw new Error('Not a subtitle file.');
  return decodeSubtitleBytes(await fs.readFile(file)).text;
}

export type ParsedSubtitle = { title: string; language: string; cues: SubtitleCue[] };
/** A class with fewer lines than this share of the file's largest one is not a translation of the film. */
const SMALL_TRACK = .1;
/**
 * An SMI file as one track per language it holds, the one with the most lines first. `fallback` is the language
 * its file name gives. A class far smaller than the largest keeps its name but not its language: files exist
 * whose few credit lines are labelled Korean while the film's Korean lines carry another label, and the track
 * chosen by language must be the film's.
 */
export async function readSami(file: string, fallback = ''): Promise<ParsedSubtitle[]> {
  const tracks = parseSami(await readText(file)).filter(track => track.cues.length);
  const most = Math.max(0, ...tracks.map(track => track.cues.length));
  const isSmall = (track: { cues: unknown[] }) => track.cues.length < most * SMALL_TRACK;
  // The file name's language is that of the film's lines when one class holds them, whatever small ones stand beside it.
  const alone = tracks.filter(track => !isSmall(track)).length === 1;
  return tracks.map((track, index) => ({ track, index })).sort((a, b) => b.track.cues.length - a.track.cues.length || a.index - b.index).map(({ track }) => {
    const small = isSmall(track);
    // A known language is named by the menu itself; a class without one keeps the name its file gave it.
    const language = small ? '' : track.language || (alone ? fallback : '');
    return { language, title: language ? '' : track.name || track.className, cues: track.cues };
  });
}
/** The tracks of a subtitle file the page itself can draw: SMI, SubRip and WebVTT. */
export async function readPlainSubtitle(file: string, language = ''): Promise<ParsedSubtitle[]> {
  if (isSami(file)) return readSami(file, language);
  if (!['srt', 'vtt'].includes(extensionOf(file))) return [];
  const cues = parseSrt(await readText(file));
  return cues.length ? [{ title: '', language, cues }] : [];
}
export const subtitleAsSrt = (subtitle: ParsedSubtitle): string => cuesToSrt(subtitle.cues);
