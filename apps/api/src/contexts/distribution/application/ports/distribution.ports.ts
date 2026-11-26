import type { Readable } from 'node:stream';
import type { ApkChannel, ApkInspection, ApkRelease, ApkReleaseStatus } from '../../domain/apk-release';

export const APK_RELEASES = Symbol('APK_RELEASES');
export const APK_INSPECTOR = Symbol('APK_INSPECTOR');
export const APK_STORE = Symbol('APK_STORE');
export const DOWNLOAD_LINKS = Symbol('DOWNLOAD_LINKS');
export const PUBLISH_POLICY = Symbol('PUBLISH_POLICY');
export const APK_RETENTION = Symbol('APK_RETENTION');

/** How many PUBLISHED releases to keep per channel (≥ 1). */
export interface ApkRetention {
  readonly keepPerChannel: number;
}

export type NewApkRelease = Omit<ApkRelease, 'createdAt'> & { readonly uploadedBy: string };

export interface ApkReleaseRepository {
  create(release: NewApkRelease): Promise<void>;
  findById(id: string): Promise<ApkRelease | null>;
  latestPublished(channel: ApkChannel): Promise<ApkRelease | null>;
  /** PUBLISHED only, newest first. */
  listPublished(channel?: ApkChannel): Promise<ApkRelease[]>;
  /** Every upload incl. rejected/withdrawn, with download counts (admin view). */
  listAll(): Promise<(ApkRelease & { downloads: number })[]>;
  update(id: string, changes: { releaseNotes?: string; minSupportedVersionCode?: number; status?: ApkReleaseStatus }): Promise<void>;
  /**
   * Archives every PUBLISHED release of the channel except the `keep` newest (by versionCode):
   * status ARCHIVED, archived_at set, file_path cleared, in one statement. Returns what was archived
   * (with the old file path) so the caller deletes the files.
   */
  archiveBeyond(channel: ApkChannel, keep: number, at: Date): Promise<{ id: string; versionCode: number | null; filePath: string | null }[]>;
  recordDownload(entry: { id: string; releaseId: string; userId: string; ip?: string }): Promise<void>;
}

/** The file is not a valid APK or its signature does not verify. */
export class ApkUnreadable extends Error {}

/** Go media-worker: cryptographic signature check + manifest read. */
export interface ApkInspector {
  inspect(file: string): Promise<ApkInspection>;
}

export class ApkTooLarge extends Error {}

/** APK files on the shared volume ("<releaseId>.apk"). */
export interface ApkStore {
  /** Streams the upload to disk; throws ApkTooLarge past `maxBytes` (nothing is left behind). */
  save(releaseId: string, body: Readable, maxBytes: number): Promise<{ file: string; sizeBytes: number; sha256: string }>;
  size(file: string): Promise<number | null>;
  open(file: string, range?: { start: number; end: number }): Readable;
  remove(file: string): Promise<void>;
}

export interface DownloadGrant {
  readonly releaseId: string;
  readonly userId: string;
}

/** Short-lived, signed, single-purpose download tokens (usable without the session cookie). */
export interface DownloadLinks {
  sign(grant: DownloadGrant, now: Date): { token: string; expiresAt: Date };
  verify(token: string, now: Date): DownloadGrant | 'EXPIRED' | 'INVALID';
}
