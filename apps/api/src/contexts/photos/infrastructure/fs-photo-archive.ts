import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PhotoArchive } from '../application/photo-archive.port';

/** PHOTO_ARCHIVE_DIR set: `<dir>/<userId>/<epoch-ms>-<rand>.{jpg,webp}`. Unset: nothing is written. */
export class FsPhotoArchive implements PhotoArchive {
  constructor(
    private readonly dir: string | undefined,
    private readonly ids: () => string,
  ) {}

  async keep(bytes: Buffer, type: 'image/jpeg' | 'image/webp', userId: string): Promise<void> {
    if (!this.dir) return;
    const folder = join(this.dir, userId);
    await mkdir(folder, { recursive: true, mode: 0o750 });
    await writeFile(join(folder, `${this.ids()}.${type === 'image/jpeg' ? 'jpg' : 'webp'}`), bytes, { mode: 0o640 });
  }
}
