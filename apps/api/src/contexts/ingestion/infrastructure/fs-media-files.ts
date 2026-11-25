import { open } from 'node:fs/promises';
import { resolveMediaPath } from '../../../shared-kernel/infrastructure/media-path';
import type { MediaFiles } from '../application/ports/media.port';

/** Reads prepared media from the shared volume. Paths cannot escape the media root. */
export class FsMediaFiles implements MediaFiles {
  constructor(private readonly root: string) {}

  async readChunk(relativePath: string, offset: number, length: number): Promise<Buffer> {
    const path = resolveMediaPath(this.root, relativePath);
    const file = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }
}
