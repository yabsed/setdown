import { describe, expect, it } from 'vitest';
import { exifRows, megapixels, readExif } from './exif';

// A writer for the TIFF structure the parser reads: text (2), 16-bit (3), 32-bit (4) and fraction (5, 10) fields.
// Fractions are given as numerator and denominator one after the other.
type Field = { tag: number; type: 2 | 3 | 4 | 5 | 10; values: number[] | string };
const bytesOf = (field: Field) => typeof field.values === 'string' ? field.values.length + 1
  : field.values.length * (field.type === 3 ? 2 : 4);
const sizeOf = (fields: Field[]) => 2 + fields.length * 12 + 4 + fields.reduce((sum, field) => sum + (bytesOf(field) > 4 ? bytesOf(field) + (bytesOf(field) & 1) : 0), 0);
function directory(view: DataView, base: number, fields: Field[], little: boolean): void {
  let tail = base + 2 + fields.length * 12 + 4;
  view.setUint16(base, fields.length, little);
  fields.forEach((field, index) => {
    const at = base + 2 + index * 12, length = bytesOf(field);
    view.setUint16(at, field.tag, little); view.setUint16(at + 2, field.type, little);
    view.setUint32(at + 4, typeof field.values === 'string' ? length : field.type === 5 || field.type === 10 ? field.values.length / 2 : field.values.length, little);
    const data = length > 4 ? tail : at + 8;
    if (length > 4) { view.setUint32(at + 8, tail, little); tail += length + (length & 1); }
    if (typeof field.values === 'string') [...field.values].forEach((character, offset) => view.setUint8(data + offset, character.charCodeAt(0)));
    else field.values.forEach((value, offset) => field.type === 3 ? view.setUint16(data + offset * 2, value, little)
      : field.type === 10 ? view.setInt32(data + offset * 4, value, little) : view.setUint32(data + offset * 4, value, little));
  });
}
function tiff(little: boolean, main: Field[], exif: Field[] = [], gps: Field[] = []): Uint8Array {
  const pointers = (exifAt: number, gpsAt: number): Field[] => [...main,
    ...(exif.length ? [{ tag: 0x8769, type: 4 as const, values: [exifAt] }] : []), ...(gps.length ? [{ tag: 0x8825, type: 4 as const, values: [gpsAt] }] : [])];
  const exifAt = 8 + sizeOf(pointers(0, 0)), gpsAt = exifAt + (exif.length ? sizeOf(exif) : 0);
  const bytes = new Uint8Array(gpsAt + sizeOf(gps)), view = new DataView(bytes.buffer);
  view.setUint16(0, little ? 0x4949 : 0x4d4d); view.setUint16(2, 42, little); view.setUint32(4, 8, little);
  directory(view, 8, pointers(exifAt, gpsAt), little);
  if (exif.length) directory(view, exifAt, exif, little);
  if (gps.length) directory(view, gpsAt, gps, little);
  return bytes;
}
const join = (...parts: Array<number[] | Uint8Array | string>) => new Uint8Array(parts.flatMap(part =>
  typeof part === 'string' ? [...part].map(character => character.charCodeAt(0)) : [...part]));
const be32 = (value: number) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const le32 = (value: number) => be32(value).reverse();
const jpeg = (block: Uint8Array) => join([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xe1, (block.length + 8) >> 8, (block.length + 8) & 255], 'Exif\0\0', block, [0xff, 0xda, 0, 2, 0xff, 0xd9]);
const png = (block: Uint8Array) => join([0x89], 'PNG\r\n\x1a\n', be32(13), 'IHDR', new Uint8Array(13), be32(0), be32(block.length), 'eXIf', block, be32(0), be32(0), 'IEND', be32(0));
const webp = (block: Uint8Array, prefixed = false) => join('RIFF', le32(0), 'WEBP', 'VP8X', le32(9), new Uint8Array(10), 'EXIF', le32(block.length + (prefixed ? 6 : 0)), prefixed ? 'Exif\0\0' : '', block);

const camera: Field[] = [{ tag: 0x010f, type: 2, values: 'Canon' }, { tag: 0x0110, type: 2, values: 'EOS R6' }, { tag: 0x0112, type: 3, values: [6] }];
const shot: Field[] = [
  { tag: 0x829a, type: 5, values: [1, 250] }, { tag: 0x829d, type: 5, values: [28, 10] }, { tag: 0x8827, type: 3, values: [400] },
  { tag: 0x9003, type: 2, values: '2024:05:17 14:03:22' }, { tag: 0x9204, type: 10, values: [-2, 3] }, { tag: 0x9209, type: 3, values: [16] },
  { tag: 0x920a, type: 5, values: [35, 1] }, { tag: 0xa405, type: 3, values: [52] }, { tag: 0xa434, type: 2, values: 'RF35mm F1.8 MACRO IS STM' },
];
const place: Field[] = [{ tag: 1, type: 2, values: 'N' }, { tag: 2, type: 5, values: [37, 1, 33, 1, 5994, 100] },
  { tag: 3, type: 2, values: 'W' }, { tag: 4, type: 5, values: [122, 1, 25, 1, 0, 1] }];

describe('EXIF', () => {
  it('reads camera, exposure and place from a JPEG in either byte order', () => {
    for (const little of [true, false]) {
      expect(readExif(jpeg(tiff(little, camera, shot, place))), little ? 'little-endian' : 'big-endian').toEqual({
        make: 'Canon', model: 'EOS R6', orientation: 6, taken: '2024:05:17 14:03:22', lens: 'RF35mm F1.8 MACRO IS STM',
        exposure: 1 / 250, aperture: 2.8, iso: 400, focalLength: 35, focalLength35: 52, bias: -2 / 3, flash: false,
        latitude: 37 + 33 / 60 + 59.94 / 3600, longitude: -(122 + 25 / 60),
      });
    }
  });

  it('finds the same block in a PNG and in a WebP, with or without the JPEG prefix', () => {
    const block = tiff(true, camera);
    const expected = { make: 'Canon', model: 'EOS R6', orientation: 6 };
    expect(readExif(png(block))).toEqual(expected);
    expect(readExif(webp(block))).toEqual(expected);
    expect(readExif(webp(block, true))).toEqual(expected);
  });

  it('answers nothing for files without the block and for damaged ones, without throwing', () => {
    expect(readExif(new Uint8Array(0))).toBeNull();
    expect(readExif(join([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9], new Uint8Array(32)))).toBeNull();
    expect(readExif(png(new Uint8Array(4)))).toBeNull();
    const whole = jpeg(tiff(true, camera, shot, place));
    // Every truncation and every single corrupted byte must come back as data or null.
    for (let length = 0; length < whole.length; length += 3) expect(() => readExif(whole.subarray(0, length))).not.toThrow();
    for (let at = 12; at < whole.length; at += 5) {
      const damaged = whole.slice(); damaged[at] = 0xff;
      expect(() => readExif(damaged)).not.toThrow();
    }
    // A directory that points at itself is read once, not for ever.
    const loop = tiff(true, [{ tag: 0x8769, type: 4, values: [8] }, { tag: 0x8825, type: 4, values: [8] }]);
    expect(readExif(jpeg(loop))).toBeNull();
  });

  it('lists the fields the way a photographer reads them', () => {
    expect(exifRows(readExif(jpeg(tiff(true, camera, shot, place)))!)).toEqual([
      ['Camera', 'Canon EOS R6'], ['Lens', 'RF35mm F1.8 MACRO IS STM'], ['Taken', '2024-05-17 14:03:22'], ['Exposure', '1/250 s'],
      ['Aperture', 'f/2.8'], ['ISO', '400'], ['Focal length', '35 mm (52 mm in 35 mm film)'], ['Exposure bias', '−0.67 EV'],
      ['Flash', 'Did not fire'], ['Location', '37.56665° N, 122.41667° W'],
    ]);
    expect(exifRows({ make: 'NIKON CORPORATION', model: 'NIKON D750', exposure: 2.5, flash: true, bias: 1 / 3 })).toEqual([
      ['Camera', 'NIKON D750'], ['Exposure', '2.5 s'], ['Exposure bias', '+0.33 EV'], ['Flash', 'Fired']]);
    expect(exifRows({ software: 'GIMP 2.10' })).toEqual([['Software', 'GIMP 2.10']]);
  });
});

it('states megapixels at a precision that suits the size', () => {
  expect(megapixels(6000, 4000)).toBe('24.0 MP'); expect(megapixels(1200, 800)).toBe('0.96 MP'); expect(megapixels(64, 48)).toBe('0.003 MP');
});
