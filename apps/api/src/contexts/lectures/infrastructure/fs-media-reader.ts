import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { resolveMediaPath } from '../../../shared-kernel/infrastructure/media-path';
import type { MediaRange, MediaReader } from '../application/ports/media-reader.port';

export class FsMediaReader implements MediaReader {
  constructor(private readonly root: string) {}

  async size(relativePath: string): Promise<number | null> {
    try {
      return (await stat(resolveMediaPath(this.root, relativePath))).size;
    } catch {
      return null;
    }
  }

  open(relativePath: string, range?: MediaRange): Readable {
    return createReadStream(resolveMediaPath(this.root, relativePath), range ? { start: range.start, end: range.end } : {});
  }
}
