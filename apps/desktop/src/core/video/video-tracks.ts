import { SUBTITLE_EXTENSIONS } from './subtitle/subtitle-files';
import { primaryLanguage } from './subtitle/language-names';

/** One entry of mpv's `track-list`, reduced to what the menus show. */
export type VideoTrack = { id: number; type: 'video' | 'audio' | 'sub'; title: string; language: string; selected: boolean; external: boolean; codec: string };

export function readTracks(value: unknown): VideoTrack[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): VideoTrack[] => {
    if (!item || typeof item !== 'object') return [];
    const track = item as Record<string, unknown>, type = track.type;
    if ((type !== 'video' && type !== 'audio' && type !== 'sub') || typeof track.id !== 'number') return [];
    // A cover picture is a "video" track that is one image; it is not something to switch to.
    if (type === 'video' && (track.image === true || track.albumart === true)) return [];
    return [{ id: track.id, type, title: typeof track.title === 'string' ? track.title : '', language: typeof track.lang === 'string' ? track.lang : '',
      selected: track.selected === true, external: track.external === true, codec: typeof track.codec === 'string' ? track.codec : '' }];
  });
}

/** The language's own name in the reader's language ("한국어", "English"), or '' when the code is unknown. */
export function languageName(code: string, locale = 'en'): string {
  const language = primaryLanguage(code);
  if (!language) return '';
  try { return new Intl.DisplayNames([locale], { type: 'language' }).of(language) ?? ''; } catch { return ''; }
}

/**
 * A track's row in a menu, by Cine's rule (vendor/cine/src/window.py:669-690): the title, else the language's name,
 * followed by the language code; `Track N` when the file says neither. The code `und` counts as none.
 */
export function trackLabel(track: Pick<VideoTrack, 'id' | 'title' | 'language'>, locale = 'en'): string {
  const language = track.language?.trim() ?? '';
  const code = language.toLowerCase() === 'und' ? '' : language;
  const name = track.title?.trim() || languageName(code, locale);
  if (name && code) return `${name} ‣ ${code}`;
  return name || code || `Track ${track.id}`;
}

/**
 * The subtitle track to start with: a file beside the video in the reader's language, else a track of the video
 * in that language, else any file beside the video (somebody put it there to be read). With none of these mpv's
 * own choice stands (a track the file marks as default or forced). Audio is never chosen by language: in a file
 * with the original and a dub, the dub must not win by itself.
 */
export function preferredSubtitle(tracks: readonly VideoTrack[], wanted: string | readonly string[]): number | null {
  const subtitles = tracks.filter(track => track.type === 'sub');
  // Several wanted languages are tried in their order (Cine's "Preferred Subtitle Languages"), each as above.
  for (const language of (typeof wanted === 'string' ? [wanted] : wanted).map(primaryLanguage)) {
    if (!language) continue;
    const mine = (track: VideoTrack) => primaryLanguage(track.language) === language;
    const found = subtitles.find(track => track.external && mine(track)) ?? subtitles.find(mine);
    if (found) return found.id;
  }
  return subtitles.find(track => track.external)?.id ?? null;
}

/** Whether a file name is a subtitle file's, by its extension. */
export function isSubtitleName(name: string): boolean {
  // A name that is all extension (`.srt`) or has none (`sub`) is no subtitle file, as for main's isSubtitleFile.
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1), dot = base.lastIndexOf('.');
  return dot > 0 && SUBTITLE_EXTENSIONS.includes(base.slice(dot + 1).toLowerCase());
}
