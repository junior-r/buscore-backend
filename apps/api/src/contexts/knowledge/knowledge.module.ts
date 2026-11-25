import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { AiGatewayModule } from '../ai-gateway/ai-gateway.module';
import { IdentityModule } from '../identity/identity.module';
import { CONCEPT_READ_MODEL, CONCEPT_REVIEW } from './application/ports/concept-read.port';
import { CHUNK_STORE, CONCEPT_STORE, EMBEDDING_PROVIDER, EXTRACTION_WINDOWS, RERANKER, TEXT_CHUNKER, TRANSCRIPT_SOURCE } from './application/ports/knowledge.ports';
import { ConceptQueries, ReviewConcept } from './application/use-cases/concept.use-cases';
import { ENRICHMENT_SETTINGS, EnrichTranscript, type EnrichmentSettings } from './application/use-cases/enrich-transcript.use-case';
import { IndexTranscript } from './application/use-cases/index-transcript.use-case';
import { GLOSSARY_STORE, RefreshGlossary } from './application/use-cases/refresh-glossary.use-case';
import { PrismaGlossaryStore } from './infrastructure/prisma-glossary-store';
import { MlWorkerClient } from './infrastructure/ml-worker.client';
import { PrismaChunkStore } from './infrastructure/prisma-chunk-store';
import { PrismaConceptReadModel, PrismaConceptReview } from './infrastructure/prisma-concept-read-model';
import { PrismaConceptStore } from './infrastructure/prisma-concept-store';
import { PrismaExtractionWindows } from './infrastructure/prisma-extraction-windows';
import { PrismaTranscriptSource } from './infrastructure/prisma-transcript-source';
import { AdminConceptsController, ConceptsController } from './presentation/concepts.controller';

/** Chunks, embeddings, concepts (PROJECT_PROPOSAL §5.3, §5.5). */
@Module({
  imports: [AiGatewayModule, IdentityModule],
  controllers: [ConceptsController, AdminConceptsController],
  providers: [
    { provide: 'ML_WORKER_CLIENT', inject: [APP_CONFIG], useFactory: (config: AppConfig) => new MlWorkerClient(config.env.ML_WORKER_URL, config.secrets.internalToken) },
    { provide: TEXT_CHUNKER, useExisting: 'ML_WORKER_CLIENT' },
    { provide: EMBEDDING_PROVIDER, useExisting: 'ML_WORKER_CLIENT' },
    { provide: RERANKER, useExisting: 'ML_WORKER_CLIENT' },
    { provide: TRANSCRIPT_SOURCE, useClass: PrismaTranscriptSource },
    { provide: CHUNK_STORE, useClass: PrismaChunkStore },
    { provide: EXTRACTION_WINDOWS, useClass: PrismaExtractionWindows },
    { provide: CONCEPT_STORE, useClass: PrismaConceptStore },
    { provide: CONCEPT_READ_MODEL, useClass: PrismaConceptReadModel },
    { provide: CONCEPT_REVIEW, useClass: PrismaConceptReview },
    { provide: GLOSSARY_STORE, useClass: PrismaGlossaryStore },
    RefreshGlossary,
    {
      provide: ENRICHMENT_SETTINGS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): EnrichmentSettings => ({
        enabled: config.env.ENRICHMENT_ENABLED,
        thresholds: { merge: config.env.CONCEPT_MERGE_SIMILARITY, review: Math.min(config.env.CONCEPT_REVIEW_SIMILARITY, config.env.CONCEPT_MERGE_SIMILARITY) },
        callDeadlineMs: (config.env.CLAUDE_CLI_TIMEOUT_SEC + 60) * 1000,
      }),
    },
    IndexTranscript,
    EnrichTranscript,
    ConceptQueries,
    ReviewConcept,
  ],
  exports: [IndexTranscript, EnrichTranscript, ConceptQueries, EMBEDDING_PROVIDER, RERANKER],
})
export class KnowledgeModule {}
