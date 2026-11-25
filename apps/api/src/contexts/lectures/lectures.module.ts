import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { LECTURE_REGISTRY } from './application/lecture-registry.port';
import { MEDIA_READER } from './application/ports/media-reader.port';
import { SESSION_QUERIES } from './application/ports/session-queries.port';
import { SessionReads } from './application/use-cases/session-reads.use-cases';
import { FsMediaReader } from './infrastructure/fs-media-reader';
import { PrismaLectureRegistry } from './infrastructure/prisma-lecture-registry';
import { PrismaSessionQueries } from './infrastructure/prisma-session-queries';
import { SessionsController } from './presentation/sessions.controller';

/** Class sessions and audio assets: written by ingestion (LectureRegistry), read here. */
@Module({
  controllers: [SessionsController],
  providers: [
    { provide: LECTURE_REGISTRY, useClass: PrismaLectureRegistry },
    { provide: SESSION_QUERIES, useClass: PrismaSessionQueries },
    { provide: MEDIA_READER, inject: [APP_CONFIG], useFactory: (config: AppConfig) => new FsMediaReader(config.env.MEDIA_DIR) },
    SessionReads,
  ],
  exports: [LECTURE_REGISTRY],
})
export class LecturesModule {}
