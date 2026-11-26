import { DomainError, type DomainErrorKind } from '../../../shared-kernel/domain/domain-error';

export const APK_CHANNELS = ['STABLE', 'BETA'] as const;
export type ApkChannel = (typeof APK_CHANNELS)[number];
export type ApkReleaseStatus = 'PUBLISHED' | 'REJECTED' | 'WITHDRAWN' | 'ARCHIVED';

/** What the media-worker read from a verified APK (signature checked cryptographically). */
export interface ApkInspection {
  readonly packageName: string;
  readonly versionCode: number;
  readonly versionName: string;
  readonly minSdk: number;
  readonly signingCertSha256: readonly string[];
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface ApkRelease {
  readonly id: string;
  readonly channel: ApkChannel;
  readonly status: ApkReleaseStatus;
  readonly packageName: string | null;
  readonly versionCode: number | null;
  readonly versionName: string | null;
  readonly minSdk: number | null;
  readonly signingCertSha256: string | null;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly filePath: string | null;
  readonly originalFilename: string;
  readonly releaseNotes: string;
  readonly minSupportedVersionCode: number;
  readonly rejectionReason: string | null;
  readonly rejectionDetail: string | null;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
}

export interface PublishPolicy {
  readonly packageName: string;
  /** Hex SHA-256 of the allowed signing certificates (owner's release key). */
  readonly pinnedCerts: readonly string[];
}

export type RejectionReason = 'INVALID_APK' | 'WRONG_PACKAGE' | 'UNTRUSTED_SIGNER' | 'VERSION_NOT_NEWER';

export type UploadVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: RejectionReason; readonly detail: string };

/**
 * Publication rules (PROJECT_PROPOSAL §8.4): our package, signed only by pinned certificates (a
 * leaked admin account cannot ship an APK signed with another key), and a versionCode above the
 * latest published one in the channel.
 */
export function evaluateUpload(apk: ApkInspection, policy: PublishPolicy, latestVersionCode: number | null): UploadVerdict {
  if (apk.packageName !== policy.packageName) {
    return { ok: false, reason: 'WRONG_PACKAGE', detail: `package ${apk.packageName}, expected ${policy.packageName}` };
  }
  if (policy.pinnedCerts.length === 0) {
    return { ok: false, reason: 'UNTRUSTED_SIGNER', detail: 'no signing certificate is pinned (APK_SIGNING_CERT_SHA256)' };
  }
  const untrusted = apk.signingCertSha256.filter((c) => !policy.pinnedCerts.includes(c));
  if (apk.signingCertSha256.length === 0 || untrusted.length > 0) {
    return { ok: false, reason: 'UNTRUSTED_SIGNER', detail: `signed by ${untrusted.join(', ') || 'nobody'}` };
  }
  if (latestVersionCode !== null && apk.versionCode <= latestVersionCode) {
    return { ok: false, reason: 'VERSION_NOT_NEWER', detail: `versionCode ${apk.versionCode} ≤ published ${latestVersionCode}` };
  }
  return { ok: true };
}

export interface UpdateDecision {
  readonly updateAvailable: boolean;
  /** The installed version is below the latest release's minimum: block usage until updated. */
  readonly mandatory: boolean;
}

export function updateDecision(currentVersionCode: number, latest: Pick<ApkRelease, 'versionCode' | 'minSupportedVersionCode'> | null): UpdateDecision {
  if (!latest?.versionCode) return { updateAvailable: false, mandatory: false };
  const updateAvailable = latest.versionCode > currentVersionCode;
  return { updateAvailable, mandatory: updateAvailable && currentVersionCode < latest.minSupportedVersionCode };
}

const define = (code: string, kind: DomainErrorKind, message: string) =>
  class extends DomainError {
    readonly code = code;
    readonly kind = kind;
    constructor() {
      super(message);
    }
  };

export class ApkReleaseNotFound extends define('APK_RELEASE_NOT_FOUND', 'NOT_FOUND', 'APK release not found') {}
export class DownloadLinkInvalid extends define('DOWNLOAD_LINK_INVALID', 'NOT_FOUND', 'Download link is invalid') {}
export class DownloadLinkExpired extends define('DOWNLOAD_LINK_EXPIRED', 'GONE', 'Download link has expired; request a new one') {}
export class DistributionForbidden extends define('FORBIDDEN', 'FORBIDDEN', 'You are not allowed to do this') {}
export class InvalidMinSupported extends define('INVALID_MIN_SUPPORTED', 'INVALID', 'minSupportedVersionCode cannot exceed the release versionCode') {}

/** Upload refused by the publication rules; `code` is the RejectionReason. */
export class ApkRejected extends DomainError {
  readonly kind = 'INVALID' as const;
  constructor(
    readonly code: RejectionReason,
    readonly detail: string,
  ) {
    super(`APK rejected (${code}): ${detail}`);
  }
}
