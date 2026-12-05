import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUBTITLE_DIRECTORIES } from '../../core/video/subtitle/subtitle-files';
import { isSubtitleName } from '../../core/video/video-tracks';
import { findSubtitles, isSami, isSubtitleFile, readPlainSubtitle, readSami, subtitleAsSrt, type ParsedSubtitle } from './subtitle-reader';

/**
 * A folder of real files for one test, removed whether the test passes or not. Each key is a path inside the
 * folder; `null` makes a folder of that name.
 */
async function inFolder(files: Record<string, string | Uint8Array | null>, run: (folder: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'setdown-subtitle-reader-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(folder, name);
      await mkdir(content === null ? file : path.dirname(file), { recursive: true });
      if (content !== null) await writeFile(file, content);
    }
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** A two-language SMI file as Windows subtitle tools write it. */
const SMI_TEXT = ['<SAMI>', '<HEAD>', '<TITLE>자막</TITLE>', '<STYLE TYPE="text/css">', '<!--', 'P { margin-left:2pt; font-family:굴림, Arial; color:white; }',
  '.KRCC { Name:한국어; lang:ko-KR; SAMIType:CC; }', '.ENCC { Name:English; lang:en-US; SAMIType:CC; }', '-->', '</STYLE>', '</HEAD>', '<BODY>',
  '<SYNC Start=1000><P Class=KRCC>안녕하세요<br>반갑습니다', '<P Class=ENCC>Hello', '<SYNC Start=3000><P Class=KRCC>&nbsp;', '<P Class=ENCC>&nbsp;',
  '<SYNC Start=4000><P Class=KRCC>어디 가세요?', '<SYNC Start=5000><P Class=ENCC>Where are you going?', '<SYNC Start=7000><P Class=KRCC>집에 갑니다', '<P Class=ENCC>&nbsp;',
  '<SYNC Start=9000><P Class=KRCC>&nbsp;', '</BODY>', '</SAMI>', ''].join('\r\n');
/**
 * The same file in CP949, the encoding most Korean SMI files are in. Made once with `iconv -f UTF-8 -t CP949` and
 * kept as bytes: Node can read this encoding but cannot write it.
 */
const SMI_CP949 = Buffer.from('PFNBTUk+DQo8SEVBRD4NCjxUSVRMRT7A2ri3PC9USVRMRT4NCjxTVFlMRSBUWVBFPSJ0ZXh0L2NzcyI+DQo8IS0tDQpQIHsgbWFy'
  + 'Z2luLWxlZnQ6MnB0OyBmb250LWZhbWlseTqxvLiyLCBBcmlhbDsgY29sb3I6d2hpdGU7IH0NCi5LUkNDIHsgTmFtZTrH0bG5vu47'
  + 'IGxhbmc6a28tS1I7IFNBTUlUeXBlOkNDOyB9DQouRU5DQyB7IE5hbWU6RW5nbGlzaDsgbGFuZzplbi1VUzsgU0FNSVR5cGU6Q0M7'
  + 'IH0NCi0tPg0KPC9TVFlMRT4NCjwvSEVBRD4NCjxCT0RZPg0KPFNZTkMgU3RhcnQ9MTAwMD48UCBDbGFzcz1LUkNDPr7Is+fHz7y8'
  + 'v+Q8YnI+ud2wqb3AtM+02Q0KPFAgQ2xhc3M9RU5DQz5IZWxsbw0KPFNZTkMgU3RhcnQ9MzAwMD48UCBDbGFzcz1LUkNDPiZuYnNw'
  + 'Ow0KPFAgQ2xhc3M9RU5DQz4mbmJzcDsNCjxTWU5DIFN0YXJ0PTQwMDA+PFAgQ2xhc3M9S1JDQz6+7rXwILChvLy/5D8NCjxTWU5D'
  + 'IFN0YXJ0PTUwMDA+PFAgQ2xhc3M9RU5DQz5XaGVyZSBhcmUgeW91IGdvaW5nPw0KPFNZTkMgU3RhcnQ9NzAwMD48UCBDbGFzcz1L'
  + 'UkNDPsH9v6EgsKm0z7TZDQo8UCBDbGFzcz1FTkNDPiZuYnNwOw0KPFNZTkMgU3RhcnQ9OTAwMD48UCBDbGFzcz1LUkNDPiZuYnNw'
  + 'Ow0KPC9CT0RZPg0KPC9TQU1JPg0K', 'base64');
const KOREAN = [{ start: 1000, end: 3000, text: '안녕하세요\n반갑습니다' }, { start: 4000, end: 7000, text: '어디 가세요?' }, { start: 7000, end: 9000, text: '집에 갑니다' }];
const ENGLISH = [{ start: 1000, end: 3000, text: 'Hello' }, { start: 5000, end: 7000, text: 'Where are you going?' }];
// "한글 자막" in CP949.
const HANGUL_CP949 = [0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0xc0, 0xda, 0xb8, 0xb7];

const STYLE = '.KRCC { Name:한국어; lang:ko-KR; SAMIType:CC; }\n.ENCC { Name:English; lang:en-US; SAMIType:CC; }';
const smi = (body: string, style = STYLE) => `<SAMI>\n<HEAD>\n<STYLE TYPE="text/css">\n<!--\nP { font-family:굴림; }\n${style}\n-->\n</STYLE>\n</HEAD>\n<BODY>\n${body}\n</BODY>\n</SAMI>\n`;
/** `count` lines of one class, each shown for a second and then cleared. */
const lines = (className: string, count: number) => Array.from({ length: count }, (_, index) =>
  `<SYNC Start=${index * 2000}><P Class=${className}>${className} ${index + 1}\n<SYNC Start=${index * 2000 + 1000}><P Class=${className}>&nbsp;`).join('\n');
const shape = (tracks: ParsedSubtitle[]) => tracks.map(track => [track.language, track.title, track.cues.length]);
const utf16 = (text: string, littleEndian: boolean) => {
  const out = new Uint8Array(2 + text.length * 2), view = new DataView(out.buffer);
  view.setUint16(0, 0xfeff, littleEndian);
  for (let index = 0; index < text.length; index++) view.setUint16(2 + index * 2, text.charCodeAt(index), littleEndian);
  return out;
};
const relative = (folder: string, found: { path: string; language: string }[]) => found.map(({ path: file, language }) => `${path.relative(folder, file)}${language ? ` ${language}` : ''}`);
const MEGABYTE = 1024 * 1024;

describe('which files are subtitles', () => {
  it('is told by the extension, in any case', () => {
    for (const file of ['movie.srt', 'movie.smi', 'MOVIE.SMI', 'movie.ko.vtt', '/films/영화.ass', 'C:\\films\\movie.sub', 'movie.idx', 'movie.utf-8'])
      expect(isSubtitleFile(file), file).toBe(true);
    for (const file of ['movie.mkv', 'movie.txt', 'movie.srt.bak', 'movie', 'movie.', '/films/Subs', '/films/movie.srt/readme', ''])
      expect(isSubtitleFile(file), file).toBe(false);
  });

  it('takes the long extension of an SMI file as well: every file it would parse as one is a subtitle file', () => {
    for (const file of ['movie.sami', 'MOVIE.SAMI', '/films/영화.ko.sami']) {
      expect(isSami(file), file).toBe(true);
      expect(isSubtitleFile(file), file).toBe(true);
      expect(isSubtitleName(path.basename(file)), file).toBe(true);
    }
  });

  it('knows an SMI file from the other kinds, which mpv reads by itself', () => {
    for (const file of ['movie.smi', 'MOVIE.SMI', '/films/영화.ko.smi', 'movie.sami']) expect(isSami(file), file).toBe(true);
    for (const file of ['movie.srt', 'movie.smi.srt', 'movie.smil', 'smi', '/films/smi/movie.ass', '']) expect(isSami(file), file).toBe(false);
  });

  it('agrees with the test the page makes before it hands a dropped file over', () => {
    // A file the page takes for a subtitle and the main process then refuses would be a drop that does nothing.
    for (const name of ['movie.srt', 'movie.SMI', 'movie.ko.vtt', 'movie.ass', 'movie.sub', 'movie.mkv', 'movie.txt', 'movie.srt.bak', 'movie', 'notes.md',
      'srt', 'sub', 'ass', '.srt', '.smi', 'movie.sami', 'movie.'])
      expect(isSubtitleFile(path.join('/films', name)), name).toBe(isSubtitleName(name));
  });
});

describe('the subtitle files beside a video', () => {
  it('are those named after it, the exact name first, each with the language its name gives', () =>
    inFolder({ 'movie.mkv': '', 'movie.en.srt': '', 'movie.smi': '', 'movie.kor.ass': '', 'Movie.JA.SRT': '', 'movie.txt': '', 'movie.nfo': '', 'movie.srt.bak': '', 'other.srt': '', 'movie.mp4': '' }, async folder => {
      expect(relative(folder, await findSubtitles(path.join(folder, 'movie.mkv')))).toEqual(['movie.smi', 'movie.en.srt en', 'Movie.JA.SRT ja', 'movie.kor.ass ko']);
    }));

  it('come with paths that open the file', () =>
    inFolder({ 'movie.mkv': '', 'movie.ko.srt': '1\n00:00:01,000 --> 00:00:02,000\n하나\n', 'Subs/movie.en.srt': '1\n00:00:01,000 --> 00:00:02,000\nOne\n' }, async folder => {
      const found = await findSubtitles(path.join(folder, 'movie.mkv'));
      expect(found.map(subtitle => path.isAbsolute(subtitle.path))).toEqual([true, true]);
      expect(await Promise.all(found.map(subtitle => readFile(subtitle.path, 'utf8')))).toEqual(['1\n00:00:01,000 --> 00:00:02,000\n하나\n', '1\n00:00:01,000 --> 00:00:02,000\nOne\n']);
    }));

  it('are looked for in the subtitle folders too, after the video\'s own folder', () =>
    inFolder({ 'movie.mkv': '', 'movie.srt': '', 'Subs/movie.srt': '', 'Subs/movie.ko.srt': '', 'Subs/other.srt': '', 'subtitles/movie.en.vtt': '', 'srt/movie.ja.srt': '' }, async folder => {
      expect(relative(folder, await findSubtitles(path.join(folder, 'movie.mkv'))))
        .toEqual(['movie.srt', path.join('Subs', 'movie.srt'), path.join('subtitles', 'movie.en.vtt') + ' en', path.join('Subs', 'movie.ko.srt') + ' ko', path.join('srt', 'movie.ja.srt') + ' ja']);
    }));

  it('are looked for in every folder name the list has', async () => {
    // One video per folder name, each in a folder of its own: a file system that ignores case then sees no two of them as one.
    const files = Object.fromEntries(SUBTITLE_DIRECTORIES.flatMap((directory, index) => [[`${index}/movie.mkv`, ''], [`${index}/${directory}/movie.ko.srt`, '']]));
    await inFolder(files, async folder => {
      for (const [index, directory] of SUBTITLE_DIRECTORIES.entries())
        expect(relative(path.join(folder, String(index)), await findSubtitles(path.join(folder, String(index), 'movie.mkv'))), directory).toEqual([`${path.join(directory, 'movie.ko.srt')} ko`]);
    });
  });

  it('are not looked for in other folders, nor deeper than one folder down', () =>
    inFolder({ 'movie.mkv': '', 'extras/movie.srt': '', 'Subtitle/movie.srt': '', 'Subs/English/movie.srt': '', 'Subs/movie.srt/movie.srt': '' }, async folder => {
      expect(await findSubtitles(path.join(folder, 'movie.mkv'))).toEqual([]);
    }));

  it('do not include a folder that is named like one', () =>
    inFolder({ 'movie.mkv': '', 'movie.srt': null, 'movie.ko.smi': null, 'movie.en.srt': '' }, async folder => {
      expect(relative(folder, await findSubtitles(path.join(folder, 'movie.mkv')))).toEqual(['movie.en.srt en']);
    }));

  it('are found under the name the folder really has, when the video\'s name is the same letters written differently', async () => {
    // A name copied from a Mac is decomposed (ᄋ ᅧ ᆼ for 영); the video beside it may not be. The path given back must still open.
    const decomposed = `${'영화'.normalize('NFD')}.ko.smi`;
    expect(decomposed).not.toBe('영화.ko.smi');
    await inFolder({ '영화.mkv': '', [decomposed]: SMI_TEXT }, async folder => {
      const found = await findSubtitles(path.join(folder, '영화.mkv'));
      expect(found.map(subtitle => subtitle.language)).toEqual(['ko']);
      expect(shape(await readSami(found[0].path))).toEqual([['ko', '', 3], ['en', '', 2]]);
    });
  });

  it('stop at twenty-four, keeping the best matches', async () => {
    // More than that beside one video is a folder of something else; the file that is plainly the video's must not be among the ones dropped.
    const parts = Array.from({ length: 40 }, (_, index) => `movie.part${String(index + 1).padStart(2, '0')}.srt`);
    await inFolder({ 'movie.mkv': '', ...Object.fromEntries(parts.map(name => [name, ''])), 'Subs/movie.srt': '', 'movie.ko.smi': '', 'movie.srt': '' }, async folder => {
      const found = relative(folder, await findSubtitles(path.join(folder, 'movie.mkv')));
      expect(found).toHaveLength(24);
      expect(found).toEqual(['movie.srt', path.join('Subs', 'movie.srt'), 'movie.ko.smi ko', ...parts.slice(0, 21)]);
    });
  });

  it('are none for a video alone in its folder, and none for a folder that is not there', async () => {
    await inFolder({ 'movie.mkv': '', 'notes.txt': '' }, async folder => {
      expect(await findSubtitles(path.join(folder, 'movie.mkv'))).toEqual([]);
      expect(await findSubtitles(path.join(folder, 'gone', 'movie.mkv'))).toEqual([]);
      // The video itself need not exist: a tab can outlive its file.
      expect(await findSubtitles(path.join(folder, 'deleted.mkv'))).toEqual([]);
    });
  });
});

describe('an SMI file', () => {
  it('saved in CP949 is read as one track per language, each known by its language', () =>
    inFolder({ 'movie.smi': SMI_CP949 }, async folder => {
      // The bytes are what they are said to be: not UTF-8, and "한국어" as CP949 writes it.
      expect(() => new TextDecoder('utf-8', { fatal: true }).decode(SMI_CP949)).toThrow();
      expect(SMI_CP949.includes(Buffer.from([0xc7, 0xd1, 0xb1, 0xb9, 0xbe, 0xee]))).toBe(true);
      expect(await readSami(path.join(folder, 'movie.smi'))).toEqual([{ language: 'ko', title: '', cues: KOREAN }, { language: 'en', title: '', cues: ENGLISH }]);
    }));

  it('gives the same lines whatever it was saved as', () =>
    inFolder({ 'cp949.smi': SMI_CP949, 'utf8.smi': SMI_TEXT, 'utf8-marked.smi': `\ufeff${SMI_TEXT}`, 'utf16le.smi': utf16(SMI_TEXT, true), 'utf16be.smi': utf16(SMI_TEXT, false) }, async folder => {
      const expected = [{ language: 'ko', title: '', cues: KOREAN }, { language: 'en', title: '', cues: ENGLISH }];
      for (const name of ['cp949.smi', 'utf8.smi', 'utf8-marked.smi', 'utf16le.smi', 'utf16be.smi']) expect(await readSami(path.join(folder, name)), name).toEqual(expected);
    }));

  it('puts the language with the most lines first, and keeps the file\'s order between equals', () =>
    inFolder({ 'more-english.smi': smi(`${lines('KRCC', 3)}\n${lines('ENCC', 8)}`), 'equal.smi': smi(`${lines('ENCC', 4)}\n${lines('KRCC', 4)}`) }, async folder => {
      // The first track is the one a player starts with when nothing else decides.
      expect(shape(await readSami(path.join(folder, 'more-english.smi')))).toEqual([['en', '', 8], ['ko', '', 3]]);
      // The file's order is the order of its class table, not of its lines.
      expect(shape(await readSami(path.join(folder, 'equal.smi')))).toEqual([['ko', '', 4], ['en', '', 4]]);
    }));

  it('takes the language from a class with fewer than a tenth of the largest one\'s lines, and leaves it its name', () =>
    inFolder({ 'credits.smi': smi(`${lines('KRCC', 1)}\n${lines('ENCC', 20)}`), 'eleven.smi': smi(`${lines('KRCC', 1)}\n${lines('ENCC', 11)}`),
      'unnamed.smi': smi(`${lines('KRCC', 1)}\n${lines('ENCC', 20)}`, '.KRCC { lang:ko-KR; }\n.ENCC { lang:en-US; }') }, async folder => {
      // Files exist whose few credit lines are labelled Korean: chosen by language, that track would hide the film's own.
      expect(shape(await readSami(path.join(folder, 'credits.smi')))).toEqual([['en', '', 20], ['', '한국어', 1]]);
      expect(shape(await readSami(path.join(folder, 'eleven.smi')))).toEqual([['en', '', 11], ['', '한국어', 1]]);
      // Without a name of its own the class name is what is left to call it by.
      expect(shape(await readSami(path.join(folder, 'unnamed.smi')))).toEqual([['en', '', 20], ['', 'KRCC', 1]]);
    }));

  it('leaves its language to a class with exactly a tenth, or more', () =>
    inFolder({ 'tenth.smi': smi(`${lines('KRCC', 2)}\n${lines('ENCC', 20)}`), 'one-of-ten.smi': smi(`${lines('KRCC', 1)}\n${lines('ENCC', 10)}`), 'short.smi': smi(`${lines('KRCC', 1)}\n${lines('ENCC', 2)}`) }, async folder => {
      expect(shape(await readSami(path.join(folder, 'tenth.smi')))).toEqual([['en', '', 20], ['ko', '', 2]]);
      expect(shape(await readSami(path.join(folder, 'one-of-ten.smi')))).toEqual([['en', '', 10], ['ko', '', 1]]);
      // A trailer's subtitles are short in every language: small is measured against the file, not against a film.
      expect(shape(await readSami(path.join(folder, 'short.smi')))).toEqual([['en', '', 2], ['ko', '', 1]]);
    }));

  it('whose film lines are in one class gets the file name\'s language for it, whatever small classes stand beside it', () =>
    inFolder({ 'movie.ko.smi': smi(`${lines('KRCC', 1)}\n${lines('SUBTITLE', 20)}`, '.KRCC { Name:한국어; lang:ko-KR; }\n.SUBTITLE { Name:SUBTITLE; }'),
      'movie.sami': smi(lines('KRCC', 2)) }, async folder => {
      // The one line labelled Korean is a credit; the twenty without a language are the film, and the file is named `ko`.
      expect(shape(await readSami(path.join(folder, 'movie.ko.smi'), 'ko'))).toEqual([['ko', '', 20], ['', '한국어', 1]]);
      expect(shape(await readSami(path.join(folder, 'movie.ko.smi')))).toEqual([['', 'SUBTITLE', 20], ['', '한국어', 1]]);
      expect(shape(await readSami(path.join(folder, 'movie.sami')))).toEqual([['ko', '', 2]]);
      expect(relative(folder, await findSubtitles(path.join(folder, 'movie.mkv'))).sort()).toEqual(['movie.ko.smi ko', 'movie.sami']);
    }));

  it('with one language that it does not name gets the language of its file name', () =>
    inFolder({ 'movie.ko.smi': smi('<SYNC Start=0><P>하나\n<SYNC Start=1000><P>&nbsp;\n<SYNC Start=2000><P>둘', ''), 'movie.en.smi': smi(lines('KRCC', 2)) }, async folder => {
      expect(shape(await readSami(path.join(folder, 'movie.ko.smi'), 'ko'))).toEqual([['ko', '', 2]]);
      expect(shape(await readSami(path.join(folder, 'movie.ko.smi')))).toEqual([['', '', 2]]);
      // What the file says about itself counts for more than its name.
      expect(shape(await readSami(path.join(folder, 'movie.en.smi'), 'en'))).toEqual([['ko', '', 2]]);
    }));

  it('with several languages it does not name gives none of them the file name\'s: which one that is cannot be known', () =>
    inFolder({ 'movie.ko.smi': smi(`${lines('SUBTITLE', 3)}\n${lines('UNKNOWNCC', 3)}`, '.SUBTITLE { Name:자막; }') }, async folder => {
      expect(shape(await readSami(path.join(folder, 'movie.ko.smi'), 'ko'))).toEqual([['', '자막', 3], ['', 'UNKNOWNCC', 3]]);
    }));

  it('that holds no lines gives no track', () =>
    inFolder({ 'empty.smi': '', 'text.smi': '그냥 글', 'head-only.smi': smi(''), 'srt.smi': '1\n00:00:01,000 --> 00:00:02,000\nhello\n', 'bytes.smi': new Uint8Array([0xff, 0x00, 0x80, 0xfe, 0x01]) }, async folder => {
      for (const name of ['empty.smi', 'text.smi', 'head-only.smi', 'srt.smi', 'bytes.smi']) expect(await readSami(path.join(folder, name)), name).toEqual([]);
    }));

  it('that is missing, is a folder or is too large to be a subtitle file is refused', () =>
    inFolder({ 'folder.smi': null, 'large.smi': '', 'modest.smi': '' }, async folder => {
      await expect(readSami(path.join(folder, 'missing.smi'))).rejects.toThrow(/ENOENT/);
      await expect(readSami(path.join(folder, 'folder.smi'))).rejects.toThrow('Not a subtitle file.');
      // A film's subtitles are a few hundred kilobytes. The files are sparse: no megabyte of them is written.
      await truncate(path.join(folder, 'large.smi'), 32 * MEGABYTE + 1);
      await expect(readSami(path.join(folder, 'large.smi'))).rejects.toThrow('Not a subtitle file.');
      // It is the size that is refused, not what the file holds.
      await truncate(path.join(folder, 'modest.smi'), MEGABYTE);
      expect(await readSami(path.join(folder, 'modest.smi'))).toEqual([]);
    }));
});

describe('a subtitle file the page draws itself', () => {
  const SRT = '1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>하나</i>\r\n둘\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n셋\r\n';
  const SRT_CUES = [{ start: 1000, end: 2500, text: '<i>하나</i>\n둘' }, { start: 3000, end: 4000, text: '셋' }];

  it('is one track for SubRip and WebVTT, with the language its name gave', () =>
    inFolder({ 'movie.ko.srt': SRT, 'MOVIE.SRT': SRT, 'movie.en.vtt': 'WEBVTT\n\nNOTE made by hand\n\nintro\n00:01.000 --> 00:02.500 line:90%\nHello\n\n00:03.000 --> 00:04.000\n<v Anna>World\n' }, async folder => {
      expect(await readPlainSubtitle(path.join(folder, 'movie.ko.srt'), 'ko')).toEqual([{ title: '', language: 'ko', cues: SRT_CUES }]);
      expect(await readPlainSubtitle(path.join(folder, 'MOVIE.SRT'))).toEqual([{ title: '', language: '', cues: SRT_CUES }]);
      expect(await readPlainSubtitle(path.join(folder, 'movie.en.vtt'), 'en')).toEqual([{ title: '', language: 'en', cues: [{ start: 1000, end: 2500, text: 'Hello' }, { start: 3000, end: 4000, text: 'World' }] }]);
    }));

  it('is read in CP949 and UTF-16 as well', () =>
    inFolder({ 'cp949.srt': new Uint8Array([...Buffer.from('1\r\n00:00:01,000 --> 00:00:02,000\r\n'), ...HANGUL_CP949, ...Buffer.from('\r\n')]), 'utf16.srt': utf16(SRT, true) }, async folder => {
      expect(await readPlainSubtitle(path.join(folder, 'cp949.srt'), 'ko')).toEqual([{ title: '', language: 'ko', cues: [{ start: 1000, end: 2000, text: '한글 자막' }] }]);
      expect(await readPlainSubtitle(path.join(folder, 'utf16.srt'))).toEqual([{ title: '', language: '', cues: SRT_CUES }]);
    }));

  it('is one track per language for SMI, the file name\'s language standing in where the file names none', () =>
    inFolder({ 'movie.smi': SMI_CP949, 'movie.ko.smi': smi('<SYNC Start=0><P>하나', '') }, async folder => {
      expect(await readPlainSubtitle(path.join(folder, 'movie.smi'), 'ja')).toEqual([{ language: 'ko', title: '', cues: KOREAN }, { language: 'en', title: '', cues: ENGLISH }]);
      expect(shape(await readPlainSubtitle(path.join(folder, 'movie.ko.smi'), 'ko'))).toEqual([['ko', '', 1]]);
    }));

  it('is no track at all in a format only mpv draws, without the file being opened', () =>
    inFolder({ 'movie.ass': '[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hello\n', 'movie.sub': '{25}{50}Hello', 'movie.txt': SRT }, async folder => {
      for (const name of ['movie.ass', 'movie.sub', 'movie.txt', 'movie.idx', 'missing.ass', 'movie']) expect(await readPlainSubtitle(path.join(folder, name), 'ko'), name).toEqual([]);
    }));

  it('is no track when the file has no line to show', () =>
    inFolder({ 'empty.srt': '', 'text.srt': 'not a subtitle\n', 'blank.srt': '1\n00:00:01,000 --> 00:00:02,000\n\n', 'backwards.srt': '1\n00:00:05,000 --> 00:00:02,000\nhello\n', 'header.vtt': 'WEBVTT\n' }, async folder => {
      for (const name of ['empty.srt', 'text.srt', 'blank.srt', 'backwards.srt', 'header.vtt']) expect(await readPlainSubtitle(path.join(folder, name), 'ko'), name).toEqual([]);
    }));

  it('is refused when it is missing, a folder or too large', () =>
    inFolder({ 'folder.srt': null, 'large.vtt': '' }, async folder => {
      await expect(readPlainSubtitle(path.join(folder, 'missing.srt'))).rejects.toThrow(/ENOENT/);
      await expect(readPlainSubtitle(path.join(folder, 'folder.srt'))).rejects.toThrow('Not a subtitle file.');
      await truncate(path.join(folder, 'large.vtt'), 32 * MEGABYTE + 1);
      await expect(readPlainSubtitle(path.join(folder, 'large.vtt'))).rejects.toThrow('Not a subtitle file.');
    }));
});

describe('an SMI track as the SubRip text mpv is handed', () => {
  it('numbers the lines and writes their times and line breaks', () =>
    inFolder({ 'movie.smi': SMI_CP949 }, async folder => {
      const [korean, english] = await readSami(path.join(folder, 'movie.smi'));
      expect(subtitleAsSrt(korean)).toBe('1\n00:00:01,000 --> 00:00:03,000\n안녕하세요\n반갑습니다\n\n2\n00:00:04,000 --> 00:00:07,000\n어디 가세요?\n\n3\n00:00:07,000 --> 00:00:09,000\n집에 갑니다\n');
      expect(subtitleAsSrt(english)).toBe('1\n00:00:01,000 --> 00:00:03,000\nHello\n\n2\n00:00:05,000 --> 00:00:07,000\nWhere are you going?\n');
    }));

  it('is empty for a track without lines', () => {
    expect(subtitleAsSrt({ title: '', language: 'ko', cues: [] })).toBe('');
  });

  it('reads back as the lines it was written from', () =>
    inFolder({ 'movie.smi': SMI_CP949, 'styled.smi': smi('<SYNC Start=500><P Class=KRCC><i>빵</i> &amp; <font color=yellow>커피</font><br>둘째 줄\n<SYNC Start=90061001><P Class=KRCC>한참 뒤\n<SYNC Start=90062500><P Class=KRCC>&nbsp;') }, async folder => {
      // mpv shows the temporary .srt, the <video> element the parsed lines: both must say the same.
      for (const name of ['movie.smi', 'styled.smi']) for (const [index, track] of (await readSami(path.join(folder, name))).entries()) {
        const written = path.join(folder, `${name}-${index}.srt`);
        await writeFile(written, subtitleAsSrt(track));
        expect(await readPlainSubtitle(written, track.language), name).toEqual([{ title: '', language: track.language, cues: track.cues }]);
      }
      // More than a day in: 25 hours, 1 minute, 1.001 seconds.
      expect(subtitleAsSrt((await readSami(path.join(folder, 'styled.smi')))[0])).toContain('25:01:01,001 --> 25:01:02,500');
    }));
});
