/**
 * The handful of camera fields an image viewer shows, read straight from the file's bytes: a
 * JPEG's APP1 segment, a PNG's eXIf chunk or a WebP's EXIF chunk all carry the same small TIFF
 * structure. A metadata library would be many times the size of this for the same dozen values.
 * Every offset comes from the file, so every read is checked against the block's end.
 */
export type ExifData = {
  make?: string; model?: string; lens?: string; software?: string; taken?: string; orientation?: number;
  exposure?: number; aperture?: number; iso?: number; focalLength?: number; focalLength35?: number; bias?: number; flash?: boolean;
  latitude?: number; longitude?: number;
};

const SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
const ascii = (bytes: Uint8Array, at: number, text: string) => at >= 0 && at + text.length <= bytes.length
  && [...text].every((character, index) => bytes[at + index] === character.charCodeAt(0));

/** Where the TIFF structure lies in the file, if the format carries one. */
function tiffBlock(bytes: Uint8Array, view: DataView): { start: number; end: number } | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    // JPEG segments up to the scan data: marker, big-endian length that counts itself, payload.
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff;) {
      const marker = bytes[at + 1], length = view.getUint16(at + 2);
      if (marker === 0xda || length < 2) break;
      if (marker === 0xe1 && ascii(bytes, at + 4, 'Exif\0\0')) return { start: at + 10, end: Math.min(bytes.length, at + 2 + length) };
      at += 2 + length;
    }
    return null;
  }
  if (ascii(bytes, 1, 'PNG')) {
    for (let at = 8; at + 12 <= bytes.length;) {
      const length = view.getUint32(at);
      if (ascii(bytes, at + 4, 'eXIf')) return { start: at + 8, end: Math.min(bytes.length, at + 8 + length) };
      at += 12 + length;
    }
    return null;
  }
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) {
    for (let at = 12; at + 8 <= bytes.length;) {
      const length = view.getUint32(at + 4, true);
      if (ascii(bytes, at, 'EXIF')) {
        // Some writers keep the JPEG prefix in front of the TIFF header.
        const start = at + 8 + (ascii(bytes, at + 8, 'Exif\0\0') ? 6 : 0);
        return { start, end: Math.min(bytes.length, at + 8 + length) };
      }
      at += 8 + length + (length & 1);
    }
  }
  return null;
}

export function readExif(bytes: Uint8Array): ExifData | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const block = bytes.length > 16 ? tiffBlock(bytes, view) : null;
  if (!block || block.end - block.start < 8) return null;
  const { start, end } = block, order = view.getUint16(start);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const little = order === 0x4949;
  const u16 = (at: number) => view.getUint16(start + at, little), u32 = (at: number) => view.getUint32(start + at, little);
  if (u16(2) !== 42) return null;
  type Entry = { type: number; count: number; at: number };
  const directory = (offset: number): Map<number, Entry> => {
    const entries = new Map<number, Entry>();
    if (offset < 8 || start + offset + 2 > end) return entries;
    for (let index = 0, count = Math.min(u16(offset), 512); index < count; index++) {
      const at = offset + 2 + index * 12;
      if (start + at + 12 > end) break;
      const type = u16(at + 2), length = u32(at + 4), size = SIZES[type] ?? 0;
      if (!size || length > 65_536) continue;
      // Up to four bytes sit in the entry itself; anything longer is stored elsewhere in the block.
      const data = size * length <= 4 ? at + 8 : u32(at + 8);
      if (start + data + size * length <= end) entries.set(u16(at), { type, count: length, at: data });
    }
    return entries;
  };
  const number = (entry: Entry | undefined, index = 0): number | undefined => {
    if (!entry || index >= entry.count) return undefined;
    const at = entry.at + index * SIZES[entry.type];
    const value = entry.type === 3 ? u16(at) : entry.type === 4 ? u32(at) : entry.type === 9 ? view.getInt32(start + at, little)
      : entry.type === 5 ? u32(at) / (u32(at + 4) || NaN)
      : entry.type === 10 ? view.getInt32(start + at, little) / (view.getInt32(start + at + 4, little) || NaN)
      : entry.type === 1 || entry.type === 7 ? view.getUint8(start + at) : NaN;
    return Number.isFinite(value) ? value : undefined;
  };
  const text = (entry: Entry | undefined): string | undefined => {
    if (!entry || entry.type !== 2) return undefined;
    let value = '';
    for (let index = 0; index < Math.min(entry.count, 256); index++) {
      const code = view.getUint8(start + entry.at + index);
      if (!code) break;
      value += String.fromCharCode(code);
    }
    return value.trim() || undefined;
  };
  const main = directory(u32(4)), exif = directory(number(main.get(0x8769)) ?? 0), gps = directory(number(main.get(0x8825)) ?? 0);
  /** Degrees, minutes and seconds as three fractions; south and west are negative. */
  const coordinate = (value: Entry | undefined, reference: Entry | undefined, negative: string): number | undefined => {
    const [degrees, minutes, seconds] = [0, 1, 2].map(index => number(value, index));
    if (degrees === undefined || minutes === undefined) return undefined;
    const result = degrees + minutes / 60 + (seconds ?? 0) / 3600;
    return Math.abs(result) > 180 ? undefined : text(reference)?.toUpperCase() === negative ? -result : result;
  };
  const flash = number(exif.get(0x9209));
  const result: ExifData = {
    make: text(main.get(0x010f)), model: text(main.get(0x0110)), software: text(main.get(0x0131)), orientation: number(main.get(0x0112)),
    taken: text(exif.get(0x9003)) ?? text(main.get(0x0132)), lens: text(exif.get(0xa434)),
    exposure: number(exif.get(0x829a)), aperture: number(exif.get(0x829d)), iso: number(exif.get(0x8827)),
    focalLength: number(exif.get(0x920a)), focalLength35: number(exif.get(0xa405)), bias: number(exif.get(0x9204)),
    flash: flash === undefined ? undefined : (flash & 1) === 1,
    latitude: coordinate(gps.get(2), gps.get(1), 'S'), longitude: coordinate(gps.get(4), gps.get(3), 'W'),
  };
  const found = Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined)) as ExifData;
  return Object.keys(found).length ? found : null;
}

const trimmed = (value: number, digits: number) => String(Number(value.toFixed(digits)));

/** The fields as an information panel lists them, in the order a photographer reads them. */
export function exifRows(exif: ExifData): Array<[label: string, value: string]> {
  const rows: Array<[string, string]> = [];
  // "NIKON CORPORATION" + "NIKON D750" reads as the model alone; "Canon" + "EOS R6" needs both.
  const camera = exif.model && exif.make && !exif.model.toLowerCase().startsWith(exif.make.split(' ')[0].toLowerCase())
    ? `${exif.make} ${exif.model}` : exif.model ?? exif.make;
  if (camera) rows.push(['Camera', camera]);
  if (exif.lens) rows.push(['Lens', exif.lens]);
  if (exif.taken) rows.push(['Taken', exif.taken.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3')]);
  if (exif.exposure) rows.push(['Exposure', exif.exposure < 1 ? `1/${Math.round(1 / exif.exposure)} s` : `${trimmed(exif.exposure, 1)} s`]);
  if (exif.aperture) rows.push(['Aperture', `f/${trimmed(exif.aperture, 1)}`]);
  if (exif.iso) rows.push(['ISO', String(exif.iso)]);
  if (exif.focalLength) rows.push(['Focal length', `${trimmed(exif.focalLength, 1)} mm${exif.focalLength35 ? ` (${exif.focalLength35} mm in 35 mm film)` : ''}`]);
  if (exif.bias) rows.push(['Exposure bias', `${exif.bias > 0 ? '+' : '−'}${trimmed(Math.abs(exif.bias), 2)} EV`]);
  if (exif.flash !== undefined) rows.push(['Flash', exif.flash ? 'Fired' : 'Did not fire']);
  if (exif.latitude !== undefined && exif.longitude !== undefined) rows.push(['Location',
    `${Math.abs(exif.latitude).toFixed(5)}° ${exif.latitude < 0 ? 'S' : 'N'}, ${Math.abs(exif.longitude).toFixed(5)}° ${exif.longitude < 0 ? 'W' : 'E'}`]);
  if (exif.software) rows.push(['Software', exif.software]);
  return rows;
}

/** "24.2 MP"; small pictures keep two digits so an icon is not "0.0 MP". */
export function megapixels(width: number, height: number): string {
  const value = width * height / 1e6;
  return `${value >= 10 ? value.toFixed(1) : value >= .1 ? trimmed(value, 2) : trimmed(value, 3)} MP`;
}
