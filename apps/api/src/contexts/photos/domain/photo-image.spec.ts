import { describe, expect, it } from 'vitest';
import { MalformedPhoto, sniffPhoto, stripPhotoMetadata } from './photo-image';

// Real 64×64 JPEG (ffmpeg: APP0, COM "Lavc…", DQT, DHT, SOF0, SOS) and 16×16 lossy WebP.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAE0AAQEAAAAAAAAAAAAAAAAAAAAGAQEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCABAAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLASbfwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH/2Q==', 'base64');
const WEBP = Buffer.from('UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoQABAAAgA0JaACdLoB+AADsAD+8Oj3/yC5YXXI1/8gP+QH/ID/+PIAAAA=', 'base64');

const segment = (marker: number, payload: string) => {
  const body = Buffer.from(payload, 'latin1');
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};

/** The real JPEG with EXIF (incl. a GPS tag), XMP and ICC segments inserted after APP0. */
function withMetadata(): Buffer {
  const app0End = 2 + 2 + JPEG.readUInt16BE(4);
  return Buffer.concat([
    JPEG.subarray(0, app0End),
    segment(0xe1, 'Exif\0\0GPSLatitude=10.5;GPSLongitude=-66.9;Make=Phone'),
    segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>secret</x:xmpmeta>'),
    segment(0xe2, 'ICC_PROFILE\0profile'),
    JPEG.subarray(app0End),
  ]);
}

describe('photo image sanitizing', () => {
  it('detects JPEG and WebP by magic bytes, nothing else', () => {
    expect(sniffPhoto(JPEG)).toBe('image/jpeg');
    expect(sniffPhoto(WEBP)).toBe('image/webp');
    expect(sniffPhoto(Buffer.from('\x89PNG\r\n\x1a\n0000000000', 'latin1'))).toBeNull();
    expect(sniffPhoto(Buffer.from('GIF89a'))).toBeNull();
  });

  it('JPEG: drops EXIF/GPS, XMP, ICC and comments; keeps the image data byte for byte', () => {
    const dirty = withMetadata();
    const clean = stripPhotoMetadata(dirty, 'image/jpeg');
    const text = clean.toString('latin1');
    for (const leak of ['Exif', 'GPS', 'xmpmeta', 'ICC_PROFILE', 'Lavc']) expect(text).not.toContain(leak);
    expect(sniffPhoto(clean)).toBe('image/jpeg');
    const sos = JPEG.indexOf(Buffer.from([0xff, 0xda]));
    expect(clean.subarray(clean.indexOf(Buffer.from([0xff, 0xda])))).toEqual(JPEG.subarray(sos));
    expect(stripPhotoMetadata(clean, 'image/jpeg')).toEqual(clean); // idempotent
  });

  it('WebP: drops EXIF/XMP chunks, clears VP8X flags and fixes the RIFF size', () => {
    const vp8x = Buffer.alloc(18);
    vp8x.write('VP8X', 0, 'ascii');
    vp8x.writeUInt32LE(10, 4);
    vp8x[8] = 0x08 | 0x04 | 0x10; // EXIF, XMP, ALPHA
    const chunk = (id: string, data: string) => {
      const body = Buffer.from(data, 'latin1');
      const head = Buffer.alloc(8);
      head.write(id, 0, 'ascii');
      head.writeUInt32LE(body.length, 4);
      return Buffer.concat([head, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
    };
    const inner = Buffer.concat([vp8x, WEBP.subarray(12), chunk('EXIF', 'GPSLatitude=10.5'), chunk('XMP ', '<x:xmpmeta/>')]);
    const riff = Buffer.alloc(12);
    riff.write('RIFF', 0, 'ascii');
    riff.writeUInt32LE(inner.length + 4, 4);
    riff.write('WEBP', 8, 'ascii');
    const clean = stripPhotoMetadata(Buffer.concat([riff, inner]), 'image/webp');
    expect(clean.toString('latin1')).not.toContain('GPS');
    expect(clean.toString('latin1')).not.toContain('xmpmeta');
    expect(clean.readUInt32LE(4)).toBe(clean.length - 8);
    expect(clean[20]).toBe(0x10); // only ALPHA left
    expect(clean.subarray(30)).toEqual(WEBP.subarray(12));
  });

  it('rejects broken structures', () => {
    expect(() => stripPhotoMetadata(JPEG.subarray(0, 30), 'image/jpeg')).toThrow(MalformedPhoto);
    const bad = Buffer.from(WEBP);
    bad.writeUInt32LE(9999, 4);
    expect(() => stripPhotoMetadata(bad, 'image/webp')).toThrow(MalformedPhoto);
  });
});
