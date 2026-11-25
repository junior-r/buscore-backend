import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { resolveMediaPath } from '../../../shared-kernel/infrastructure/media-path';
import { ApkTooLarge, type ApkStore } from '../application/ports/distribution.ports';

/** APKs on the shared volume. Written to `<id>.apk.part`, renamed when complete. */
export class FsApkStore implements ApkStore {
  constructor(private readonly root: string) {}

  async save(releaseId: string, body: Readable, maxBytes: number): Promise<{ file: string; sizeBytes: number; sha256: string }> {
    const file = `${releaseId}.apk`;
    const path = resolveMediaPath(this.root, file);
    await mkdir(this.root, { recursive: true });
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        if (size > maxBytes) return done(new ApkTooLarge(`APK larger than ${maxBytes} bytes`));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    try {
      await pipeline(body, meter, createWriteStream(`${path}.part`, { flags: 'wx' }));
      await rename(`${path}.part`, path);
    } catch (error) {
      await rm(`${path}.part`, { force: true });
      throw error;
    }
    return { file, sizeBytes: size, sha256: hash.digest('hex') };
  }

  async size(file: string): Promise<number | null> {
    try {
      return (await stat(resolveMediaPath(this.root, file))).size;
    } catch {
      return null;
    }
  }

  open(file: string, range?: { start: number; end: number }): Readable {
    return createReadStream(resolveMediaPath(this.root, file), range ?? {});
  }

  async remove(file: string): Promise<void> {
    await rm(resolveMediaPath(this.root, file), { force: true });
  }
}
