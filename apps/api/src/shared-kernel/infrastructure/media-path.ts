import { resolve, sep } from 'node:path';

/** Resolves a path stored in the DB ("<jobId>/playback.ogg") under the media root; never outside it. */
export function resolveMediaPath(root: string, relativePath: string): string {
  const base = resolve(root);
  const path = resolve(base, relativePath);
  if (!path.startsWith(base + sep)) throw new Error(`media path outside the media root: ${relativePath}`);
  return path;
}
