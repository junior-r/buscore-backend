import { Injectable } from '@nestjs/common';
import type { ApkRelease as Row } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { ApkReleaseRepository, NewApkRelease } from '../application/ports/distribution.ports';
import type { ApkChannel, ApkRelease, ApkReleaseStatus } from '../domain/apk-release';

const toDomain = (r: Row): ApkRelease => ({
  id: r.id,
  channel: r.channel,
  status: r.status,
  packageName: r.packageName,
  versionCode: r.versionCode,
  versionName: r.versionName,
  minSdk: r.minSdk,
  signingCertSha256: r.signingCertSha256,
  sha256: r.sha256,
  sizeBytes: Number(r.sizeBytes),
  filePath: r.filePath,
  originalFilename: r.originalFilename,
  releaseNotes: r.releaseNotes,
  minSupportedVersionCode: r.minSupportedVersionCode,
  rejectionReason: r.rejectionReason,
  rejectionDetail: r.rejectionDetail,
  publishedAt: r.publishedAt,
  createdAt: r.createdAt,
});

@Injectable()
export class PrismaApkReleases implements ApkReleaseRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(release: NewApkRelease): Promise<void> {
    await this.prisma.db.apkRelease.create({ data: { ...release, sizeBytes: BigInt(release.sizeBytes) }, select: { id: true } });
  }

  async findById(id: string): Promise<ApkRelease | null> {
    const row = await this.prisma.db.apkRelease.findUnique({ where: { id } });
    return row ? toDomain(row) : null;
  }

  async latestPublished(channel: ApkChannel): Promise<ApkRelease | null> {
    const row = await this.prisma.db.apkRelease.findFirst({ where: { channel, status: 'PUBLISHED' }, orderBy: { versionCode: 'desc' } });
    return row ? toDomain(row) : null;
  }

  async listPublished(channel?: ApkChannel): Promise<ApkRelease[]> {
    const rows = await this.prisma.db.apkRelease.findMany({
      where: { status: 'PUBLISHED', ...(channel ? { channel } : {}) },
      orderBy: [{ channel: 'asc' }, { versionCode: 'desc' }],
    });
    return rows.map(toDomain);
  }

  async listAll(): Promise<(ApkRelease & { downloads: number })[]> {
    const rows = await this.prisma.db.apkRelease.findMany({ orderBy: { createdAt: 'desc' }, include: { _count: { select: { downloads: true } } }, take: 200 });
    return rows.map((r) => ({ ...toDomain(r), downloads: r._count.downloads }));
  }

  async update(id: string, changes: { releaseNotes?: string; minSupportedVersionCode?: number; status?: ApkReleaseStatus }): Promise<void> {
    await this.prisma.db.apkRelease.update({ where: { id }, data: changes, select: { id: true } });
  }

  async archiveBeyond(channel: ApkChannel, keep: number, at: Date): Promise<{ id: string; versionCode: number | null; filePath: string | null }[]> {
    if (keep < 1) throw new Error('keep must be >= 1: the latest release is never archived');
    // One statement: the newest `keep` stay; the rest flip to ARCHIVED and hand back their files.
    return this.prisma.db.$queryRaw<{ id: string; versionCode: number | null; filePath: string | null }[]>`
      WITH old AS (
        SELECT id, file_path FROM apk_releases
        WHERE channel = ${channel}::"ApkChannel" AND status = 'PUBLISHED'
        ORDER BY version_code DESC NULLS LAST, published_at DESC
        OFFSET ${keep}
        FOR UPDATE
      )
      UPDATE apk_releases r SET status = 'ARCHIVED', archived_at = ${at}, file_path = NULL, updated_at = ${at}
      FROM old WHERE r.id = old.id
      RETURNING r.id::text AS id, r.version_code AS "versionCode", old.file_path AS "filePath"`;
  }

  async recordDownload(entry: { id: string; releaseId: string; userId: string; ip?: string }): Promise<void> {
    await this.prisma.db.apkDownload.create({ data: { ...entry, ip: entry.ip ?? null }, select: { id: true } });
  }
}
