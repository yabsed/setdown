import { describe, expect, it } from 'vitest';
import { DEFAULT_VIDEO_PREFERENCES, engineProperties, languageCodes, readVideoPreferences, wantedSubtitleLanguages, type VideoPreferences } from './video-preferences';

const with_ = (change: Partial<VideoPreferences>): VideoPreferences => ({ ...DEFAULT_VIDEO_PREFERENCES, ...change });
const properties = (preferences: VideoPreferences, locale = 'en-US', copied = false) => Object.fromEntries(engineProperties(preferences, locale, copied));

describe('readVideoPreferences', () => {
  it('gives the defaults for nothing, and for what is no object', () => {
    for (const value of [undefined, null, 3, 'text', []]) expect(readVideoPreferences(value)).toEqual(DEFAULT_VIDEO_PREFERENCES);
  });
  it('plays on the primary click and opens the menu on the secondary one by default', () => {
    expect(DEFAULT_VIDEO_PREFERENCES.primaryClick).toBe('play');
    expect(DEFAULT_VIDEO_PREFERENCES.secondaryClick).toBe('menu');
  });
  it('keeps Cine\'s other defaults: no thumbnails, no loudness filter, GPU decoding, its subtitle colour, no box', () => {
    expect(DEFAULT_VIDEO_PREFERENCES).toMatchObject({ thumbnails: false, normalize: false, hardware: true, subtitleColor: '#ebebeb', subtitleBackground: false });
  });
  it('keeps each value that is what it should be', () => {
    const stored: VideoPreferences = { thumbnails: true, normalize: true, hardware: false, subtitleColor: '#ffee00', subtitleBackground: true, subtitleBackgroundColor: '#102030',
      subtitleFont: 'Noto Sans CJK KR', subtitleLanguages: 'ko,en', audioLanguages: 'ja', primaryClick: 'focus-play', secondaryClick: 'none' };
    expect(readVideoPreferences(stored)).toEqual(stored);
    expect(readVideoPreferences(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });
  it('replaces each value that is not by its default, one by one', () => {
    const read = readVideoPreferences({ thumbnails: 'yes', normalize: 1, hardware: null, subtitleColor: 'red', subtitleBackground: 'on', subtitleBackgroundColor: '#12345',
      subtitleFont: 7, subtitleLanguages: 5, audioLanguages: ['ko'], primaryClick: 'menu', secondaryClick: 'focus-play' });
    expect(read).toEqual(DEFAULT_VIDEO_PREFERENCES);
    expect(readVideoPreferences({ thumbnails: true, subtitleColor: 'nonsense' })).toEqual(with_({ thumbnails: true }));
  });
  it('writes colours in lower case and refuses anything that is no six-digit colour', () => {
    expect(readVideoPreferences({ subtitleColor: '#FFEE00' }).subtitleColor).toBe('#ffee00');
    for (const colour of ['#fff', '#ffee0000', 'ffee00', '#ffee0g', '#ffee00;', ' #ffee00']) expect(readVideoPreferences({ subtitleColor: colour }).subtitleColor).toBe('#ebebeb');
  });
  it('takes a font family as text without control characters and of a sane length', () => {
    expect(readVideoPreferences({ subtitleFont: '  나눔고딕  ' }).subtitleFont).toBe('나눔고딕');
    expect(readVideoPreferences({ subtitleFont: 'Bad\nName' }).subtitleFont).toBe('');
    expect(readVideoPreferences({ subtitleFont: 'Bad\u0000Name' }).subtitleFont).toBe('');
    expect(readVideoPreferences({ subtitleFont: 'x'.repeat(121) }).subtitleFont).toBe('');
    expect(readVideoPreferences({ subtitleFont: 'x'.repeat(120) }).subtitleFont).toBe('x'.repeat(120));
  });
  it('ignores what it does not know', () => {
    expect(readVideoPreferences({ volume: 50, anything: true })).toEqual(DEFAULT_VIDEO_PREFERENCES);
  });
});

describe('languageCodes', () => {
  it('reads a list typed with commas, spaces or semicolons', () => {
    expect(languageCodes('ko,en')).toEqual(['ko', 'en']);
    expect(languageCodes(' ko ; EN  jpn ')).toEqual(['ko', 'en', 'jpn']);
    expect(languageCodes('pt-BR, zh-Hant-TW')).toEqual(['pt-br', 'zh-hant-tw']);
  });
  it('drops what is no language code, and repeats', () => {
    expect(languageCodes('ko, korean!, k, 12, ko, en')).toEqual(['ko', 'en']);
    expect(languageCodes('ko=yes,--help,en')).toEqual(['en']);
  });
  it('keeps at most eight', () => {
    expect(languageCodes('aa,bb,cc,dd,ee,ff,gg,hh,ii,jj')).toHaveLength(8);
  });
  it('is empty for nothing', () => {
    expect(languageCodes('')).toEqual([]);
    expect(languageCodes(undefined)).toEqual([]);
    expect(languageCodes(['ko'])).toEqual([]);
  });
});

describe('wantedSubtitleLanguages', () => {
  it('is the typed list when there is one', () => {
    expect(wantedSubtitleLanguages({ subtitleLanguages: 'en,ko' }, 'ko-KR')).toEqual(['en', 'ko']);
  });
  it('is the application\'s language when nothing is typed', () => {
    expect(wantedSubtitleLanguages({ subtitleLanguages: '' }, 'ko-KR')).toEqual(['ko']);
    expect(wantedSubtitleLanguages({ subtitleLanguages: 'nonsense!' }, 'en')).toEqual(['en']);
  });
  it('is nothing for a locale that is no language', () => {
    expect(wantedSubtitleLanguages({ subtitleLanguages: '' }, '')).toEqual([]);
    expect(wantedSubtitleLanguages({ subtitleLanguages: '' }, 'C')).toEqual([]);
  });
});

describe('engineProperties', () => {
  it('gives the look Cine gives plain subtitles: its colour, an edge and a short shadow', () => {
    expect(properties(DEFAULT_VIDEO_PREFERENCES)).toMatchObject({ 'sub-color': '#ebebeb', 'sub-font': 'sans-serif', 'sub-border-style': 'outline-and-shadow',
      'sub-shadow-offset': '0.6', 'sub-back-color': '#97000000', 'sub-shadow-color': '#97000000', 'sub-border-color': '#B6000000' });
  });
  it('draws a box of the chosen colour, at Cine\'s opacity, when the background is on', () => {
    expect(properties(with_({ subtitleBackground: true, subtitleBackgroundColor: '#102030' }))).toMatchObject({ 'sub-border-style': 'background-box',
      'sub-shadow-offset': '8', 'sub-back-color': '#97102030', 'sub-shadow-color': '#97102030', 'sub-border-color': '#97102030' });
  });
  it('ignores the box colour while the background is off', () => {
    expect(properties(with_({ subtitleBackgroundColor: '#102030' }))).toMatchObject({ 'sub-back-color': '#97000000', 'sub-border-color': '#B6000000' });
  });
  it('names the chosen colour and font', () => {
    expect(properties(with_({ subtitleColor: '#ffee00', subtitleFont: 'Noto Sans CJK KR' }))).toMatchObject({ 'sub-color': '#ffee00', 'sub-font': 'Noto Sans CJK KR' });
  });
  it('asks for the application\'s language unless languages are typed, and for no audio language unless one is', () => {
    expect(properties(DEFAULT_VIDEO_PREFERENCES, 'ko-KR')).toMatchObject({ slang: 'ko', alang: '' });
    expect(properties(with_({ subtitleLanguages: 'en,ko', audioLanguages: 'ja,en' }), 'ko-KR')).toMatchObject({ slang: 'en,ko', alang: 'ja,en' });
  });
  it('decodes on the GPU where it is safe, into memory when pictures are copied, and not at all when switched off', () => {
    expect(properties(DEFAULT_VIDEO_PREFERENCES, 'en', false).hwdec).toBe('auto-safe');
    expect(properties(DEFAULT_VIDEO_PREFERENCES, 'en', true).hwdec).toBe('vaapi-copy,auto-copy-safe');
    expect(properties(with_({ hardware: false }), 'en', false).hwdec).toBe('no');
    expect(properties(with_({ hardware: false }), 'en', true).hwdec).toBe('no');
  });
  it('names every property once, each with a value mpv can be given as one option', () => {
    const list = engineProperties(with_({ subtitleFont: 'A, B = C', subtitleLanguages: 'ko' }), 'en', false);
    expect(new Set(list.map(([name]) => name)).size).toBe(list.length);
    for (const [name, value] of list) { expect(name).toMatch(/^[a-z-]+$/); expect(typeof value).toBe('string'); }
  });
});
