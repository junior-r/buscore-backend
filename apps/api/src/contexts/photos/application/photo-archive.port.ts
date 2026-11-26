export const PHOTO_ARCHIVE = Symbol('PHOTO_ARCHIVE');

/** Optional copy of analyzed photos (already without metadata). Off by default: photos are not kept. */
export interface PhotoArchive {
  keep(bytes: Buffer, type: 'image/jpeg' | 'image/webp', userId: string): Promise<void>;
}
