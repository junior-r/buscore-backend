import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { LECTURE_REGISTRY } from './application/lecture-registry.port';
import { MEDIA_READER } from './application/ports/media-reader.port';
import { SESSION_QUERIES } from './application/ports/session-queries.port';
import { SESSION_COMMANDS } from './application/ports/session-commands.port';
import { SessionCommandsUseCases } from './application/use-cases/session-commands.use-cases';
import { SessionReads } from './application/use-cases/session-reads.use-cases';
import { PrismaSessionCommands } from './infrastructure/prisma-session-commands';
import { FsMediaReader } from './infrastructure/fs-media-reader';
import { PrismaLectureRegistry } from './infrastructure/prisma-lecture-registry';
import { PrismaSessionQueries } from './infrastructure/prisma-session-queries';
import { SessionsController } from './presentation/sessions.controller';

/** Class sessions and audio assets: uploads written by ingestion (LectureRegistry); class editing and reads here. */
@Module({
  imports: [CatalogModule],
  controllers: [SessionsController],
  providers: [
    { provide: LECTURE_REGISTRY, useClass: PrismaLectureRegistry },
    { provide: SESSION_QUERIES, useClass: PrismaSessionQueries },
    { provide: MEDIA_READER, inject: [APP_CONFIG], useFactory: (config: AppConfig) => new FsMediaReader(config.env.MEDIA_DIR) },
    { provide: SESSION_COMMANDS, useClass: PrismaSessionCommands },
    SessionReads,
    SessionCommandsUseCases,
  ],
  exports: [LECTURE_REGISTRY],
})
export class LecturesModule {}
