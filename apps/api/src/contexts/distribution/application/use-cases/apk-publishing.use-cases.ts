import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { AUDIT_LOG, buildAbility, type AuditLog, type Principal } from '../../../identity/application';
import {
  ApkRejected,
  ApkReleaseNotFound,
  DistributionForbidden,
  evaluateUpload,
  InvalidMinSupported,
  type ApkChannel,
  type ApkRelease,
  type PublishPolicy,
} from '../../domain/apk-release';
import {
  APK_INSPECTOR,
  APK_RELEASES,
  APK_RETENTION,
  APK_STORE,
  ApkUnreadable,
  PUBLISH_POLICY,
  type ApkInspector,
  type ApkRetention,
  type ApkReleaseRepository,
  type ApkStore,
} from '../ports/distribution.ports';

export interface PublishInput {
  readonly body: Readable;
  readonly originalFilename: string;
  readonly channel: ApkChannel;
  readonly releaseNotes?: string;
  readonly minSupportedVersionCode?: number;
  readonly maxBytes: number;
  readonly ip?: string;
  /** For the audit log: a person's session or a CI deploy token. */
  readonly via?: 'session' | 'deploy-token';
}

/**
 * Keeps the newest N published APKs per channel (APK_RETAIN_PER_CHANNEL, default 3): older ones are
 * archived (hidden from the portal and the updater) and their files deleted. The newest release is
 * never touched (N ≥ 1). Audited per release as `apk.archived`.
 */
@Injectable()
export class RetainLatestApks {
  constructor(
    @Inject(APK_RELEASES) private readonly releases: ApkReleaseRepository,
    @Inject(APK_STORE) private readonly store: ApkStore,
    @Inject(APK_RETENTION) private readonly retention: ApkRetention,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(channel: ApkChannel, actorId: string | null, ip?: string): Promise<number> {
    const archived = await this.releases.archiveBeyond(channel, Math.max(1, this.retention.keepPerChannel), this.clock.now());
    for (const r of archived) {
      if (r.filePath) await this.store.remove(r.filePath);
      await this.audit.record({
        actorId,
        action: 'apk.archived',
        targetType: 'ApkRelease',
        targetId: r.id,
        metadata: { channel, versionCode: r.versionCode, keep: this.retention.keepPerChannel, fileDeleted: r.filePath !== null },
        ip,
      });
    }
    return archived.length;
  }
}

/**
 * Admin upload: store → verify signature + read manifest (media-worker) → apply the publication
 * rules. Accepted → PUBLISHED at once. Refused → REJECTED row kept for audit, file deleted, and
 * the caller gets ApkRejected with the reason.
 */
@Injectable()
export class PublishApk {
  constructor(
    @Inject(APK_RELEASES) private readonly releases: ApkReleaseRepository,
    @Inject(APK_INSPECTOR) private readonly inspector: ApkInspector,
    @Inject(APK_STORE) private readonly store: ApkStore,
    @Inject(PUBLISH_POLICY) private readonly policy: PublishPolicy,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly retention: RetainLatestApks,
  ) {}

  async execute(actor: Principal, input: PublishInput): Promise<ApkRelease> {
    const now = this.clock.now();
    if (!buildAbility(actor, now).can('create', 'ApkRelease')) throw new DistributionForbidden();
    const id = this.ids.next();
    const saved = await this.store.save(id, input.body, input.maxBytes);

    const base = {
      id,
      channel: input.channel,
      sha256: saved.sha256,
      sizeBytes: saved.sizeBytes,
      originalFilename: input.originalFilename,
      releaseNotes: input.releaseNotes ?? '',
      uploadedBy: actor.userId,
    };
    let inspection;
    try {
      inspection = await this.inspector.inspect(saved.file);
    } catch (error) {
      if (!(error instanceof ApkUnreadable)) {
        await this.store.remove(saved.file);
        throw error;
      }
      return this.reject(actor, base, saved.file, 'INVALID_APK', error.message, null, input.ip);
    }

    const latest = await this.releases.latestPublished(input.channel);
    const verdict = evaluateUpload(inspection, this.policy, latest?.versionCode ?? null);
    if (!verdict.ok) return this.reject(actor, base, saved.file, verdict.reason, verdict.detail, inspection, input.ip);
    const minSupported = input.minSupportedVersionCode ?? 0;
    if (minSupported > inspection.versionCode) {
      await this.store.remove(saved.file);
      throw new InvalidMinSupported();
    }

    const release = {
      ...base,
      status: 'PUBLISHED' as const,
      packageName: inspection.packageName,
      versionCode: inspection.versionCode,
      versionName: inspection.versionName,
      minSdk: inspection.minSdk,
      signingCertSha256: inspection.signingCertSha256[0] ?? null,
      filePath: saved.file,
      minSupportedVersionCode: minSupported,
      rejectionReason: null,
      rejectionDetail: null,
      publishedAt: now,
    };
    try {
      await this.releases.create(release);
    } catch (error) {
      // Two uploads of the same versionCode at once: the partial unique index lets only one win.
      await this.store.remove(saved.file);
      if (String(error).includes('apk_releases_published_version_key') || String(error).includes('23505') || String(error).includes('P2002')) {
        throw new ApkRejected('VERSION_NOT_NEWER', `versionCode ${inspection.versionCode} was just published`);
      }
      throw error;
    }
    await this.audit.record({
      actorId: actor.userId,
      action: 'apk.published',
      targetType: 'ApkRelease',
      targetId: id,
      metadata: { channel: input.channel, versionCode: inspection.versionCode, sha256: saved.sha256, via: input.via ?? 'session' },
      ip: input.ip,
    });
    await this.retention.execute(input.channel, actor.userId, input.ip);
    return { ...release, createdAt: now };
  }

  private async reject(
    actor: Principal,
    base: { id: string; channel: ApkChannel; sha256: string; sizeBytes: number; originalFilename: string; releaseNotes: string; uploadedBy: string },
    file: string,
    reason: ApkRejected['code'],
    detail: string,
    inspection: { packageName: string; versionCode: number; versionName: string; minSdk: number; signingCertSha256: readonly string[] } | null,
    ip?: string,
  ): Promise<never> {
    await this.store.remove(file);
    await this.releases.create({
      ...base,
      status: 'REJECTED',
      packageName: inspection?.packageName ?? null,
      versionCode: inspection?.versionCode ?? null,
      versionName: inspection?.versionName ?? null,
      minSdk: inspection?.minSdk ?? null,
      signingCertSha256: inspection?.signingCertSha256[0] ?? null,
      filePath: null,
      minSupportedVersionCode: 0,
      rejectionReason: reason,
      rejectionDetail: detail.slice(0, 1000),
      publishedAt: null,
    });
    await this.audit.record({ actorId: actor.userId, action: 'apk.rejected', targetType: 'ApkRelease', targetId: base.id, metadata: { reason, detail }, ip });
    throw new ApkRejected(reason, detail);
  }
}

/** Admin changes: release notes, minimum supported version, withdraw. */
@Injectable()
export class ManageApkReleases {
  constructor(
    @Inject(APK_RELEASES) private readonly releases: ApkReleaseRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  listAll(actor: Principal) {
    this.assertPublisher(actor);
    return this.releases.listAll();
  }

  async update(
    actor: Principal,
    id: string,
    changes: { releaseNotes?: string; minSupportedVersionCode?: number; withdraw?: boolean },
    ip?: string,
  ): Promise<ApkRelease> {
    this.assertPublisher(actor);
    const release = await this.releases.findById(id);
    if (!release || release.status === 'REJECTED') throw new ApkReleaseNotFound();
    if (changes.minSupportedVersionCode !== undefined && changes.minSupportedVersionCode > (release.versionCode ?? 0)) throw new InvalidMinSupported();
    await this.releases.update(id, {
      releaseNotes: changes.releaseNotes,
      minSupportedVersionCode: changes.minSupportedVersionCode,
      status: changes.withdraw ? 'WITHDRAWN' : undefined,
    });
    await this.audit.record({
      actorId: actor.userId,
      action: changes.withdraw ? 'apk.withdrawn' : 'apk.updated',
      targetType: 'ApkRelease',
      targetId: id,
      metadata: { minSupportedVersionCode: changes.minSupportedVersionCode ?? null, notesChanged: changes.releaseNotes !== undefined },
      ip,
    });
    return (await this.releases.findById(id))!;
  }

  private assertPublisher(actor: Principal): void {
    if (!buildAbility(actor, this.clock.now()).can('update', 'ApkRelease')) throw new DistributionForbidden();
  }
}
