import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { PrismaService } from '../../shared-kernel/infrastructure/prisma/prisma.service';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { HybridSearch, SEARCH_SETTINGS, type SearchSettings } from './application/hybrid-search.use-case';
import { GLOSSARY, SEARCH_INDEX } from './application/search-index.port';
import { PostgresHybridIndex, PrismaGlossary } from './infrastructure/postgres-hybrid.index';
import { SearchController } from './presentation/search.controller';

@Module({
  imports: [KnowledgeModule],
  controllers: [SearchController],
  providers: [
    {
      provide: SEARCH_INDEX,
      inject: [PrismaService, APP_CONFIG],
      useFactory: (prisma: PrismaService, config: AppConfig) => new PostgresHybridIndex(prisma, config.env.SEARCH_MIN_SIMILARITY),
    },
    { provide: GLOSSARY, useClass: PrismaGlossary },
    {
      provide: SEARCH_SETTINGS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): SearchSettings => ({ queryTimeoutMs: config.env.ML_QUERY_TIMEOUT_MS, rerank: config.env.SEARCH_RERANK }),
    },
    HybridSearch,
  ],
  exports: [HybridSearch],
})
export class SearchModule {}
