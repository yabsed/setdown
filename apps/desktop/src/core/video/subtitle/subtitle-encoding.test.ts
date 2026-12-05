import { describe, expect, it } from 'vitest';
import { decodeSubtitleBytes } from './subtitle-encoding';

const bytes = (...values: number[]) => new Uint8Array(values);
const utf8 = (text: string) => new TextEncoder().encode(text);
const utf16 = (text: string, littleEndian: boolean) => {
  const out = new Uint8Array(text.length * 2);
  for (let index = 0; index < text.length; index++) new DataView(out.buffer).setUint16(index * 2, text.charCodeAt(index), littleEndian);
  return out;
};
// "한글 자막" in EUC-KR. These syllables are in KS X 1001, the part of CP949 that Node's decoder and Electron's read alike.
const KOREAN = bytes(0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0xc0, 0xda, 0xb8, 0xb7);

describe('step 1: a byte order mark decides', () => {
  it('reads UTF-8 with its mark and leaves the mark out of the text', () => {
    expect(decodeSubtitleBytes(bytes(0xef, 0xbb, 0xbf, ...utf8('<SAMI>한글')))).toEqual({ text: '<SAMI>한글', encoding: 'utf-8' });
  });

  it('reads UTF-16 in either byte order', () => {
    expect(decodeSubtitleBytes(bytes(0xff, 0xfe, ...utf16('<SAMI>한글 😀', true)))).toEqual({ text: '<SAMI>한글 😀', encoding: 'utf-16le' });
    expect(decodeSubtitleBytes(bytes(0xfe, 0xff, ...utf16('<SAMI>한글 😀', false)))).toEqual({ text: '<SAMI>한글 😀', encoding: 'utf-16be' });
    expect(decodeSubtitleBytes(bytes(0xfe, 0xff, 0xd5, 0x5c, 0xae))).toEqual({ text: '한', encoding: 'utf-16be' });
  });

  it('follows the mark even when the bytes after it would pass for something else', () => {
    // After a UTF-8 mark, CP949 bytes are still read as UTF-8: the file said what it is.
    const marked = decodeSubtitleBytes(bytes(0xef, 0xbb, 0xbf, 0x61, ...KOREAN));
    expect(marked.encoding).toBe('utf-8');
    expect(marked.text.startsWith('a\ufffd')).toBe(true);
    // After a UTF-16 mark, bytes that are valid UTF-8 are still UTF-16.
    expect(decodeSubtitleBytes(bytes(0xff, 0xfe, 0x41, 0x00, 0x42, 0x00))).toEqual({ text: 'AB', encoding: 'utf-16le' });
  });
});

describe('step 2: valid UTF-8 is UTF-8', () => {
  it('reads Korean, and plain ASCII, without a mark', () => {
    expect(decodeSubtitleBytes(utf8('<SYNC Start=0><P Class=KRCC>한글 자막 ♪'))).toEqual({ text: '<SYNC Start=0><P Class=KRCC>한글 자막 ♪', encoding: 'utf-8' });
    expect(decodeSubtitleBytes(utf8('<SAMI>plain</SAMI>'))).toEqual({ text: '<SAMI>plain</SAMI>', encoding: 'utf-8' });
    expect(decodeSubtitleBytes(bytes())).toEqual({ text: '', encoding: 'utf-8' });
  });
});

describe('step 3: anything else is CP949', () => {
  it('reads Korean saved in the Windows code page', () => {
    expect(decodeSubtitleBytes(KOREAN)).toEqual({ text: '한글 자막', encoding: 'cp949' });
    expect(decodeSubtitleBytes(bytes(...utf8('<SYNC Start=0><P Class=KRCC>'), ...KOREAN, ...utf8('<br>\r\n')))).toEqual({ text: '<SYNC Start=0><P Class=KRCC>한글 자막<br>\r\n', encoding: 'cp949' });
  });

  it('is chosen by a single byte that is not UTF-8, however much valid UTF-8 surrounds it', () => {
    const mixed = decodeSubtitleBytes(bytes(...utf8('가나다 '), 0xc7, 0xd1, ...utf8(' abc')));
    expect(mixed.encoding).toBe('cp949');
    expect(mixed.text.endsWith('한 abc')).toBe(true);
  });

  it('never throws on bytes that are no text at all', () => {
    for (const junk of [bytes(0xff), bytes(0xfe), bytes(0xef, 0xbb), bytes(0x80, 0x81, 0xfe, 0xff, 0x00), bytes(0xff, 0xfe, 0x41), bytes(0xfe, 0xff, 0xd8, 0x00)]) {
      expect(typeof decodeSubtitleBytes(junk).text).toBe('string');
    }
  });
});
