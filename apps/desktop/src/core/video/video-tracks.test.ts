import { describe, expect, it } from 'vitest';
import { isSubtitleName, languageName, preferredSubtitle, readTracks, trackLabel, type VideoTrack } from './video-tracks';

const sub = (id: number, extra: Partial<VideoTrack> = {}): VideoTrack => ({ id, type: 'sub', title: '', language: '', selected: false, external: false, codec: '', ...extra });

describe('mpv\'s track list', () => {
  it('is reduced to what the menus show', () => {
    // The shape of a real `track-list`: mpv names the language `lang` and adds a good many fields nothing here uses.
    const list = [
      { id: 1, type: 'video', 'src-id': 1, selected: true, codec: 'h264', 'demux-w': 1920, 'demux-h': 1080, image: false, albumart: false, default: true, external: false },
      { id: 1, type: 'audio', lang: 'kor', title: '한국어 더빙', selected: true, codec: 'aac', 'demux-channel-count': 2, external: false },
      { id: 2, type: 'audio', lang: 'eng', selected: false, codec: 'ac3', external: false },
      { id: 1, type: 'sub', lang: 'eng', title: 'SDH', selected: false, codec: 'subrip', external: false },
      { id: 2, type: 'sub', lang: 'ko', title: 'movie.smi', selected: true, codec: 'subrip', external: true, 'external-filename': '/tmp/1-1-0-0.srt' },
    ];
    expect(readTracks(list)).toEqual([
      { id: 1, type: 'video', title: '', language: '', selected: true, external: false, codec: 'h264' },
      { id: 1, type: 'audio', title: '한국어 더빙', language: 'kor', selected: true, external: false, codec: 'aac' },
      { id: 2, type: 'audio', title: '', language: 'eng', selected: false, external: false, codec: 'ac3' },
      { id: 1, type: 'sub', title: 'SDH', language: 'eng', selected: false, external: false, codec: 'subrip' },
      { id: 2, type: 'sub', title: 'movie.smi', language: 'ko', selected: true, external: true, codec: 'subrip' },
    ]);
  });

  it('leaves out a cover picture: it is a "video" track nobody switches to', () => {
    const list = [{ id: 1, type: 'video', codec: 'h264' }, { id: 2, type: 'video', codec: 'mjpeg', albumart: true }, { id: 3, type: 'video', codec: 'png', image: true },
      // The same flags on other kinds of track mean nothing.
      { id: 1, type: 'audio', image: true, albumart: true }];
    expect(readTracks(list).map(track => `${track.type} ${track.id}`)).toEqual(['video 1', 'audio 1']);
  });

  it('skips entries it cannot use and never throws on a value that is no list', () => {
    expect(readTracks([null, undefined, 'sub', 7, [], {}, { type: 'sub' }, { id: '1', type: 'sub' }, { id: 1 }, { id: 1, type: 'subtitle' }, { id: 1, type: 'data' }, { id: 4, type: 'sub' }]))
      .toEqual([{ id: 4, type: 'sub', title: '', language: '', selected: false, external: false, codec: '' }]);
    for (const value of [undefined, null, 'no', 0, {}, { length: 1, 0: { id: 1, type: 'sub' } }]) expect(readTracks(value)).toEqual([]);
  });

  it('takes only true for a flag and only text for a name', () => {
    expect(readTracks([{ id: 1, type: 'sub', title: 5, lang: null, selected: 'yes', external: 1, codec: {} }]))
      .toEqual([{ id: 1, type: 'sub', title: '', language: '', selected: false, external: false, codec: '' }]);
  });
});

describe('a language\'s name', () => {
  it('is written in the reader\'s language', () => {
    expect(languageName('ko')).toBe('Korean');
    expect(languageName('ko', 'ko')).toBe('한국어');
    expect(languageName('en', 'ko')).toBe('영어');
    expect(languageName('ja', 'ko-KR')).toBe('일본어');
  });

  it('is found for the three-letter and regional spellings files use', () => {
    expect(languageName('kor')).toBe('Korean');
    expect(languageName('eng')).toBe('English');
    expect(languageName('chi')).toBe('Chinese');
    expect(languageName('en-US')).toBe('English');
    expect(languageName('pt_BR')).toBe('Portuguese');
    expect(languageName('KO')).toBe('Korean');
  });

  it('is empty for a code that is no language, and for a locale that is no locale', () => {
    for (const code of ['', 'und', 'xx', 'zzz', 'english', '한국어']) expect(languageName(code), code).toBe('');
    expect(languageName('ko', 'not a locale!')).toBe('');
  });
});

describe('a track\'s row in a menu', () => {
  it('is the title and the language code when the file gives both', () => {
    expect(trackLabel({ id: 2, title: 'Commentary', language: 'en' })).toBe('Commentary ‣ en');
    expect(trackLabel({ id: 1, title: '한국어 더빙', language: 'kor' })).toBe('한국어 더빙 ‣ kor');
  });

  it('names the language when there is no title, in the reader\'s language', () => {
    expect(trackLabel({ id: 2, title: '', language: 'kor' })).toBe('Korean ‣ kor');
    expect(trackLabel({ id: 2, title: '', language: 'eng' }, 'ko')).toBe('영어 ‣ eng');
    expect(trackLabel({ id: 2, title: '', language: 'ko' }, 'ko')).toBe('한국어 ‣ ko');
  });

  it('shows a code it cannot name as it is', () => {
    expect(trackLabel({ id: 3, title: '', language: 'xx' })).toBe('xx');
  });

  it('treats `und` as no language', () => {
    expect(trackLabel({ id: 3, title: '', language: 'und' })).toBe('Track 3');
    expect(trackLabel({ id: 4, title: 'Signs', language: 'und' })).toBe('Signs');
    // Cine compares in lower case (vendor/cine/src/window.py, _add_track_to_menu).
    expect(trackLabel({ id: 5, title: '', language: 'UND' })).toBe('Track 5');
    expect(trackLabel({ id: 6, title: 'Signs', language: 'Und' })).toBe('Signs');
  });

  it('takes a title of nothing but spaces for no title, and never makes an empty row', () => {
    expect(trackLabel({ id: 1, title: ' ', language: '' })).toBe('Track 1');
    expect(trackLabel({ id: 2, title: '  ', language: 'ko' }, 'en')).toBe('Korean ‣ ko');
    expect(trackLabel({ id: 3, title: ' Director ', language: ' en ' })).toBe('Director ‣ en');
  });

  it('numbers a track the file says nothing about', () => {
    expect(trackLabel({ id: 1, title: '', language: '' })).toBe('Track 1');
    expect(trackLabel({ id: 12, title: '', language: '' }, 'ko')).toBe('Track 12');
  });

  it('gives different rows to the tracks of an ordinary file', () => {
    const tracks = readTracks([{ id: 1, type: 'sub', lang: 'kor' }, { id: 2, type: 'sub', lang: 'eng' }, { id: 3, type: 'sub', lang: 'eng', title: 'SDH' }, { id: 4, type: 'sub' }, { id: 5, type: 'sub' }]);
    const rows = tracks.map(track => trackLabel(track));
    expect(rows).toEqual(['Korean ‣ kor', 'English ‣ eng', 'SDH ‣ eng', 'Track 4', 'Track 5']);
    expect(new Set(rows).size).toBe(rows.length);
  });
});

describe('the subtitle to start with', () => {
  it('is a file beside the video in the reader\'s language, before a track of the video in that language', () => {
    expect(preferredSubtitle([sub(1, { language: 'ko' }), sub(2, { language: 'en', external: true }), sub(3, { language: 'ko', external: true })], 'ko-KR')).toBe(3);
  });

  it('is else a track of the video in the reader\'s language, before a file in another', () => {
    expect(preferredSubtitle([sub(1, { language: 'eng' }), sub(2, { language: 'kor' }), sub(3, { language: 'en', external: true })], 'ko')).toBe(2);
  });

  it('is else any file beside the video: somebody put it there to be read', () => {
    expect(preferredSubtitle([sub(1, { language: 'en' }), sub(2, { language: 'ja', external: true }), sub(3, { external: true })], 'ko')).toBe(2);
    expect(preferredSubtitle([sub(1), sub(2, { external: true })], 'ko')).toBe(2);
  });

  it('is left to mpv when none of these exists', () => {
    expect(preferredSubtitle([sub(1, { language: 'en', selected: true }), sub(2, { language: 'ja' })], 'ko')).toBeNull();
    expect(preferredSubtitle([], 'ko')).toBeNull();
  });

  it('takes the first of several that qualify alike', () => {
    expect(preferredSubtitle([sub(1, { language: 'en' }), sub(2, { language: 'ko' }), sub(3, { language: 'ko' })], 'ko')).toBe(2);
    expect(preferredSubtitle([sub(4, { language: 'ko', external: true }), sub(5, { language: 'ko', external: true })], 'ko')).toBe(4);
  });

  it('knows the reader\'s language however the track or the locale spells it', () => {
    for (const language of ['ko', 'kor', 'ko-KR', 'KO', 'kr']) expect(preferredSubtitle([sub(1, { language: 'en' }), sub(2, { language })], 'ko-KR'), language).toBe(2);
    for (const locale of ['en', 'en-US', 'en-GB', 'eng']) expect(preferredSubtitle([sub(1, { language: 'ko' }), sub(2, { language: 'eng' })], locale), locale).toBe(2);
  });

  it('never chooses an audio or video track, whatever its language', () => {
    // In a file with the original and a dub, the dub must not win by itself; and a track's number counts within its kind.
    const audio: VideoTrack = { ...sub(1, { language: 'ko', external: true }), type: 'audio' }, video: VideoTrack = { ...sub(1, { language: 'ko' }), type: 'video' };
    expect(preferredSubtitle([video, audio], 'ko')).toBeNull();
    expect(preferredSubtitle([video, audio, sub(1, { language: 'en' }), sub(2, { language: 'ko' })], 'ko')).toBe(2);
  });

  it('tries several wanted languages in their order, each first as a file and then as a track of the video', () => {
    const tracks = [sub(1, { language: 'en' }), sub(2, { language: 'ko' }), sub(3, { language: 'ja', external: true })];
    expect(preferredSubtitle(tracks, ['ko', 'en'])).toBe(2);
    expect(preferredSubtitle(tracks, ['en', 'ko'])).toBe(1);
    expect(preferredSubtitle(tracks, ['fr', 'ja', 'ko'])).toBe(3);
    // A wanted language in the video comes before a file beside it in a language nobody asked for.
    expect(preferredSubtitle(tracks, ['fr', 'en'])).toBe(1);
    // None of them: the file beside the video, as with one language.
    expect(preferredSubtitle(tracks, ['fr', 'de'])).toBe(3);
    expect(preferredSubtitle(tracks, [])).toBe(3);
    expect(preferredSubtitle([sub(1, { language: 'en' })], ['fr', '', 'und'])).toBeNull();
  });

  it('does not take a track without a language for the reader\'s when the locale names none either', () => {
    expect(preferredSubtitle([sub(1), sub(2)], '')).toBeNull();
    expect(preferredSubtitle([sub(1), sub(2)], 'C')).toBeNull();
    expect(preferredSubtitle([sub(1, { language: 'und' }), sub(2, { language: 'xx' })], 'und')).toBeNull();
    // A file beside the video is still worth showing.
    expect(preferredSubtitle([sub(1), sub(2, { external: true })], '')).toBe(2);
  });
});

describe('a subtitle file\'s name', () => {
  it('is known by its extension, in any case, after any number of full stops', () => {
    for (const name of ['movie.srt', 'movie.smi', 'MOVIE.SMI', 'Movie.Srt', 'movie.ko.vtt', 'movie.1080p.en.ass', 'movie.utf-8', 'movie.idx', 'movie.sub', '영화.smi', '.hidden.srt'])
      expect(isSubtitleName(name), name).toBe(true);
  });

  it('needs a name in front of the extension', () => {
    // A file called `sub`, or `.srt` with nothing before the full stop, is refused by the main process too.
    for (const name of ['srt', 'sub', 'ass', 'smi', '.srt', '.smi', 'films/.srt', 'films.srt/sub']) expect(isSubtitleName(name), name).toBe(false);
    expect(isSubtitleName('movie.sami')).toBe(true);
    expect(isSubtitleName('films.d/movie.srt')).toBe(true);
  });

  it('is not a video\'s, a text file\'s, or one whose subtitle extension is not the last', () => {
    for (const name of ['movie.mkv', 'movie.mp4', 'movie.txt', 'movie.srt.bak', 'movie.srt~', 'movie', 'movie.', 'subtitles', '']) expect(isSubtitleName(name), name).toBe(false);
  });
});
