import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { IdentityModule } from '../identity/identity.module';
import { APK_INSPECTOR, APK_RELEASES, APK_RETENTION, APK_STORE, DOWNLOAD_LINKS, PUBLISH_POLICY, type ApkRetention } from './application/ports/distribution.ports';
import { ApkPortal, ServeApkDownload } from './application/use-cases/apk-portal.use-cases';
import { ManageApkReleases, PublishApk, RetainLatestApks } from './application/use-cases/apk-publishing.use-cases';
import type { PublishPolicy } from './domain/apk-release';
import { FsApkStore } from './infrastructure/fs-apk-store';
import { HmacDownloadLinks } from './infrastructure/hmac-download-links';
import { MediaWorkerApkInspector } from './infrastructure/media-worker-apk-inspector';
import { PrismaApkReleases } from './infrastructure/prisma-apk-releases';
import { AdminApkController, ApkController, ApkDownloadController } from './presentation/apk.controllers';

/** Protected APK portal (PROJECT_PROPOSAL §8.4): no Play Store. */
@Module({
  imports: [IdentityModule],
  controllers: [ApkController, ApkDownloadController, AdminApkController],
  providers: [
    { provide: APK_RELEASES, useClass: PrismaApkReleases },
    { provide: APK_STORE, inject: [APP_CONFIG], useFactory: (c: AppConfig) => new FsApkStore(c.env.APK_DIR) },
    { provide: APK_INSPECTOR, inject: [APP_CONFIG], useFactory: (c: AppConfig) => new MediaWorkerApkInspector(c.env.MEDIA_WORKER_URL, c.secrets.internalToken) },
    { provide: DOWNLOAD_LINKS, inject: [APP_CONFIG], useFactory: (c: AppConfig) => new HmacDownloadLinks(c.secrets.downloadLinkSecret, c.env.APK_LINK_TTL_SEC) },
    {
      provide: PUBLISH_POLICY,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig): PublishPolicy => ({ packageName: c.env.APK_PACKAGE_NAME, pinnedCerts: c.env.APK_SIGNING_CERT_SHA256 }),
    },
    { provide: APK_RETENTION, inject: [APP_CONFIG], useFactory: (c: AppConfig): ApkRetention => ({ keepPerChannel: c.env.APK_RETAIN_PER_CHANNEL }) },
    RetainLatestApks,
    PublishApk,
    ManageApkReleases,
    ApkPortal,
    ServeApkDownload,
  ],
})
export class DistributionModule {}
