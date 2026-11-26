import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ID_GENERATOR, type IdGenerator } from '../../shared-kernel/application/id-generator.port';
import { AiGatewayModule } from '../ai-gateway/ai-gateway.module';
import { CatalogModule } from '../catalog/catalog.module';
import { AnalyzePhoto } from './application/analyze-photo.use-case';
import { PHOTO_ARCHIVE } from './application/photo-archive.port';
import { FsPhotoArchive } from './infrastructure/fs-photo-archive';
import { PhotosController } from './presentation/photos.controller';

/** Photo analysis for study (Android camera): `POST /api/v1/photos/analyze`. */
@Module({
  imports: [AiGatewayModule, CatalogModule],
  controllers: [PhotosController],
  providers: [
    AnalyzePhoto,
    { provide: PHOTO_ARCHIVE, inject: [APP_CONFIG, ID_GENERATOR], useFactory: (c: AppConfig, ids: IdGenerator) => new FsPhotoArchive(c.env.PHOTO_ARCHIVE_DIR || undefined, () => ids.next()) },
  ],
})
export class PhotosModule {}
