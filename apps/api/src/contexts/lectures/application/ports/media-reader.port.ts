import type { Readable } from 'node:stream';

export const MEDIA_READER = Symbol('MEDIA_READER');

export interface MediaRange {
  readonly start: number;
  readonly end: number; // inclusive
}

/** Streams prepared media from the shared volume (relative paths only). */
export interface MediaReader {
  size(relativePath: string): Promise<number | null>;
  open(relativePath: string, range?: MediaRange): Readable;
}
