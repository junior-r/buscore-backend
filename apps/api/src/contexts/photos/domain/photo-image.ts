/**
 * Photo bytes before they reach an AI provider: only JPEG and WebP (by magic bytes, not by the
 * declared type), metadata removed (EXIF incl. GPS, XMP, ICC comments). Pure functions, no codecs:
 * the pixels are never decoded or re-encoded.
 */
export type PhotoMediaType = 'image/jpeg' | 'image/webp';

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

export function sniffPhoto(buf: Uint8Array): PhotoMediaType | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

export class MalformedPhoto extends Error {}

/** Returns a copy without metadata. Throws MalformedPhoto when the structure is broken. */
export function stripPhotoMetadata(buf: Buffer, type: PhotoMediaType): Buffer {
  return type === 'image/jpeg' ? stripJpeg(buf) : stripWebp(buf);
}

/**
 * JPEG: keep SOI, APP0 (JFIF), APP14 (Adobe colour transform) and every non-APP marker; drop
 * APP1–APP13, APP15 (EXIF, XMP, ICC, Photoshop IRB…) and COM. After SOS the entropy-coded data
 * is copied as is.
 */
function stripJpeg(buf: Buffer): Buffer {
  const out: Buffer[] = [buf.subarray(0, 2)];
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw new MalformedPhoto('JPEG: marker expected');
    let marker = buf[i + 1]!;
    while (marker === 0xff) {
      i += 1; // fill bytes
      marker = buf[i + 1]!;
    }
    if (marker === 0xd9) {
      out.push(buf.subarray(i, i + 2)); // EOI
      return Buffer.concat(out);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(buf.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > buf.length) throw new MalformedPhoto('JPEG: truncated segment');
    const length = buf.readUInt16BE(i + 2);
    const end = i + 2 + length;
    if (length < 2 || end > buf.length) throw new MalformedPhoto('JPEG: bad segment length');
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const keep = !(marker === 0xfe || (isApp && marker !== 0xe0 && marker !== 0xee));
    if (keep) out.push(buf.subarray(i, end));
    if (marker === 0xda) {
      out.push(buf.subarray(end)); // SOS: the rest is image data up to EOI
      return Buffer.concat(out);
    }
    i = end;
  }
  throw new MalformedPhoto('JPEG: no image data');
}

/** WebP (RIFF): drop EXIF and XMP chunks, clear their VP8X flags, fix the RIFF size. */
function stripWebp(buf: Buffer): Buffer {
  const declared = buf.readUInt32LE(4) + 8;
  if (declared > buf.length || declared < 20) throw new MalformedPhoto('WebP: bad RIFF size');
  const chunks: Buffer[] = [];
  let i = 12;
  while (i + 8 <= declared) {
    const id = ascii(buf, i, 4);
    const size = buf.readUInt32LE(i + 4);
    const end = i + 8 + size + (size % 2);
    if (end > declared) throw new MalformedPhoto('WebP: truncated chunk');
    if (id !== 'EXIF' && id !== 'XMP ') {
      const chunk = Buffer.from(buf.subarray(i, end));
      if (id === 'VP8X' && size >= 1) chunk[8] = chunk[8]! & ~0x0c; // EXIF (0x08) and XMP (0x04) flags
      chunks.push(chunk);
    }
    i = end;
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

function ascii(buf: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...buf.subarray(start, start + length));
}
