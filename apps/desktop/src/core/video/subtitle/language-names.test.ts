import { describe, expect, it } from 'vitest';
import { primaryLanguage } from './language-names';

describe('primary language of a tag', () => {
  it('reads two-letter codes, with a region or script and in any case', () => {
    expect(primaryLanguage('ko')).toBe('ko');
    expect(primaryLanguage('KO')).toBe('ko');
    expect(primaryLanguage('ko-KR')).toBe('ko');
    expect(primaryLanguage('en_US')).toBe('en');
    expect(primaryLanguage(' zh-Hant-TW ')).toBe('zh');
  });

  it('maps three-letter codes in both their bibliographic and terminology spellings', () => {
    expect(primaryLanguage('kor')).toBe('ko');
    expect(primaryLanguage('ENG')).toBe('en');
    expect(primaryLanguage('jpn')).toBe('ja');
    expect([primaryLanguage('chi'), primaryLanguage('zho')]).toEqual(['zh', 'zh']);
    expect([primaryLanguage('ger'), primaryLanguage('deu')]).toEqual(['de', 'de']);
    expect([primaryLanguage('fre'), primaryLanguage('fra')]).toEqual(['fr', 'fr']);
    expect([primaryLanguage('spa'), primaryLanguage('rus'), primaryLanguage('vie'), primaryLanguage('tha')]).toEqual(['es', 'ru', 'vi', 'th']);
  });

  it('reads the country codes that files write for a language', () => {
    // `lang:kr-KR` is in 8 of the 24 real SMI files.
    expect(primaryLanguage('kr-KR')).toBe('ko');
    expect(primaryLanguage('jp')).toBe('ja');
    expect(primaryLanguage('cn')).toBe('zh');
  });

  it('gives nothing for an empty, undetermined or unknown tag', () => {
    expect(primaryLanguage('')).toBe('');
    expect(primaryLanguage('und')).toBe('');
    expect(primaryLanguage('xx')).toBe('');
    expect(primaryLanguage('cd1')).toBe('');
    expect(primaryLanguage('forced')).toBe('');
    expect(primaryLanguage('constructor')).toBe('');
    expect(primaryLanguage('-ko')).toBe('');
  });
});
