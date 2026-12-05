export type SubtitleEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'cp949';

/** UTF-16 by hand for the big-endian order: `TextDecoder('utf-16be')` exists only where the runtime was built with full ICU. */
function utf16(bytes: Uint8Array, littleEndian: boolean): string {
  if (littleEndian) return new TextDecoder('utf-16le').decode(bytes);
  const swapped = new Uint8Array(bytes.length - (bytes.length & 1));
  for (let at = 0; at < swapped.length; at += 2) { swapped[at] = bytes[at + 1]; swapped[at + 1] = bytes[at]; }
  return new TextDecoder('utf-16le').decode(swapped);
}

/**
 * The text of a subtitle file. A Korean subtitle is UTF-8 or CP949 in practice, so there is no
 * guessing library here, only an order:
 *  1. a byte order mark says what the file is (9 of 24 real SMI files start with the UTF-8 one);
 *  2. bytes that are valid UTF-8 from end to end are UTF-8. CP949 text of subtitle length does
 *     not pass that test by accident: most Hangul syllables start with a byte (0xB0 to 0xC1)
 *     that cannot start a UTF-8 character;
 *  3. anything else is CP949.
 *
 * `TextDecoder('euc-kr')` is the CP949 decoder by the Encoding Standard, and Electron's reads
 * all of it. Plain Node 22's lacks the syllables CP949 added to EUC-KR (쌰, 롥, 웟), so unit
 * tests can check this order but not those letters; a real CP949 file is checked in the app.
 * FFmpeg, given the same bytes without `-sub_charenc`, fails with "Invalid UTF-8".
 */
export function decodeSubtitleBytes(bytes: Uint8Array): { text: string; encoding: SubtitleEncoding } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: utf16(bytes.subarray(2), true), encoding: 'utf-16le' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: utf16(bytes.subarray(2), false), encoding: 'utf-16be' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch { /* not UTF-8 */ }
  try {
    return { text: new TextDecoder('euc-kr').decode(bytes), encoding: 'cp949' };
  } catch {
    // A runtime without the Korean decoder: the readable part of the file is better than no subtitle.
    return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' };
  }
}
