import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { APK_CHANNELS } from '../domain/apk-release';

export const apkReleaseSchema = z
  .object({
    id: z.uuid(),
    channel: z.enum(APK_CHANNELS),
    versionCode: z.number().int(),
    versionName: z.string(),
    minSdk: z.number().int().nullable(),
    sizeBytes: z.number().int(),
    sha256: z.string().describe('SHA-256 of the APK file (hex): verify before installing'),
    signingCertSha256: z.string().nullable().describe('SHA-256 of the signing certificate (hex)'),
    releaseNotes: z.string().describe('Plain text (render as text, keep line breaks)'),
    minSupportedVersionCode: z.number().int(),
    publishedAt: z.iso.datetime(),
  })
  .meta({ id: 'ApkRelease' });
export class ApkReleaseDto extends createZodDto(apkReleaseSchema) {}

export const apkReleaseListSchema = z.object({ items: z.array(apkReleaseSchema) }).meta({ id: 'ApkReleaseList' });
export class ApkReleaseListDto extends createZodDto(apkReleaseListSchema) {}

export const downloadLinkSchema = z
  .object({
    url: z.string().describe('Path on this origin, valid until expiresAt; no session needed to fetch it'),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'ApkDownloadLink' });
export class DownloadLinkDto extends createZodDto(downloadLinkSchema) {}

export const updateCheckSchema = z
  .object({
    updateAvailable: z.boolean(),
    mandatory: z.boolean().describe('Installed version is below minSupportedVersionCode: block usage until updated'),
    latest: apkReleaseSchema.nullable(),
    download: downloadLinkSchema.nullable(),
  })
  .meta({ id: 'ApkUpdateCheck' });
export class UpdateCheckDto extends createZodDto(updateCheckSchema) {}

export class UpdateCheckQueryDto extends createZodDto(
  z.object({ channel: z.enum(APK_CHANNELS).default('STABLE'), versionCode: z.coerce.number().int().min(0) }),
) {}

export class ChannelQueryDto extends createZodDto(z.object({ channel: z.enum(APK_CHANNELS).optional() })) {}

export class ApkIdParamDto extends createZodDto(z.object({ id: z.uuid() })) {}

export class PublishQueryDto extends createZodDto(
  z.object({
    channel: z.enum(APK_CHANNELS).default('STABLE'),
    filename: z.string().trim().min(1).max(255).default('app-release.apk'),
    minSupportedVersionCode: z.coerce.number().int().min(0).optional(),
  }),
) {}

export const adminApkReleaseSchema = z
  .object({
    id: z.uuid(),
    channel: z.enum(APK_CHANNELS),
    status: z.enum(['PUBLISHED', 'REJECTED', 'WITHDRAWN', 'ARCHIVED']).describe('ARCHIVED: beyond the retention window, file deleted'),
    packageName: z.string().nullable(),
    versionCode: z.number().int().nullable(),
    versionName: z.string().nullable(),
    sizeBytes: z.number().int(),
    sha256: z.string(),
    signingCertSha256: z.string().nullable(),
    originalFilename: z.string(),
    releaseNotes: z.string(),
    minSupportedVersionCode: z.number().int(),
    rejectionReason: z.string().nullable(),
    rejectionDetail: z.string().nullable(),
    downloads: z.number().int(),
    createdAt: z.iso.datetime(),
    publishedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminApkRelease' });
export class AdminApkReleaseListDto extends createZodDto(z.object({ items: z.array(adminApkReleaseSchema) }).meta({ id: 'AdminApkReleaseList' })) {}

export class UpdateApkReleaseDto extends createZodDto(
  z
    .object({
      releaseNotes: z.string().max(10_000).optional(),
      minSupportedVersionCode: z.number().int().min(0).optional(),
      withdraw: z.literal(true).optional().describe('Stops listing and downloading this release'),
    })
    .meta({ id: 'UpdateApkReleaseRequest' }),
) {}
