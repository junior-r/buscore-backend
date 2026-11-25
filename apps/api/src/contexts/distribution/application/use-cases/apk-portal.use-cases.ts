import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared-kernel/application/id-generator.port';
import { buildAbility, type Principal } from '../../../identity/application';
import {
  ApkReleaseNotFound,
  DistributionForbidden,
  DownloadLinkExpired,
  DownloadLinkInvalid,
  updateDecision,
  type ApkChannel,
  type ApkRelease,
  type UpdateDecision,
} from '../../domain/apk-release';
import { APK_RELEASES, DOWNLOAD_LINKS, type ApkReleaseRepository, type DownloadLinks } from '../ports/distribution.ports';

export interface DownloadLink {
  /** Path on this origin: `/api/v1/apk/download/<token>` (mobile prefixes its base URL). */
  readonly url: string;
  readonly expiresAt: Date;
}

/** The portal for users with `apk:download` (web /downloads and the app's update check). */
@Injectable()
export class ApkPortal {
  constructor(
    @Inject(APK_RELEASES) private readonly releases: ApkReleaseRepository,
    @Inject(DOWNLOAD_LINKS) private readonly links: DownloadLinks,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  list(actor: Principal, channel?: ApkChannel): Promise<ApkRelease[]> {
    this.assertReader(actor);
    return this.releases.listPublished(channel);
  }

  /** Update check (`GET /apk/latest?channel=&versionCode=`): decision + a fresh download link. */
  async latest(actor: Principal, channel: ApkChannel, currentVersionCode: number): Promise<{ release: ApkRelease | null; decision: UpdateDecision; link: DownloadLink | null }> {
    this.assertReader(actor);
    const release = await this.releases.latestPublished(channel);
    const decision = updateDecision(currentVersionCode, release);
    return { release, decision, link: release && decision.updateAvailable ? this.sign(actor, release.id) : null };
  }

  async createLink(actor: Principal, releaseId: string): Promise<DownloadLink> {
    this.assertReader(actor);
    const release = await this.releases.findById(releaseId);
    if (release?.status !== 'PUBLISHED') throw new ApkReleaseNotFound();
    return this.sign(actor, release.id);
  }

  private sign(actor: Principal, releaseId: string): DownloadLink {
    const { token, expiresAt } = this.links.sign({ releaseId, userId: actor.userId }, this.clock.now());
    return { url: `/api/v1/apk/download/${token}`, expiresAt };
  }

  private assertReader(actor: Principal): void {
    if (!buildAbility(actor, this.clock.now()).can('read', 'ApkRelease')) throw new DistributionForbidden();
  }
}

/** Resolves a download token to the file and records the download (once per fresh request). */
@Injectable()
export class ServeApkDownload {
  constructor(
    @Inject(APK_RELEASES) private readonly releases: ApkReleaseRepository,
    @Inject(DOWNLOAD_LINKS) private readonly links: DownloadLinks,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async resolve(token: string, opts: { record: boolean; ip?: string }): Promise<ApkRelease & { filePath: string }> {
    const grant = this.links.verify(token, this.clock.now());
    if (grant === 'EXPIRED') throw new DownloadLinkExpired();
    if (grant === 'INVALID') throw new DownloadLinkInvalid();
    const release = await this.releases.findById(grant.releaseId);
    // A withdrawn release stops downloading even with a valid link.
    if (release?.status !== 'PUBLISHED' || !release.filePath) throw new ApkReleaseNotFound();
    if (opts.record) await this.releases.recordDownload({ id: this.ids.next(), releaseId: release.id, userId: grant.userId, ip: opts.ip });
    return { ...release, filePath: release.filePath };
  }
}

