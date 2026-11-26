import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import type { AppConfig } from './config/app-config';
import { ConfigModule } from './config/config.module';
import { CatalogModule } from './contexts/catalog/catalog.module';
import { DistributionModule } from './contexts/distribution/distribution.module';
import { IdentityModule } from './contexts/identity/identity.module';
import { AiGatewayModule } from './contexts/ai-gateway/ai-gateway.module';
import { IngestionModule } from './contexts/ingestion/ingestion.module';
import { KnowledgeModule } from './contexts/knowledge/knowledge.module';
import { LecturesModule } from './contexts/lectures/lectures.module';
import { SearchModule } from './contexts/search/search.module';
import { QaModule } from './contexts/qa/qa.module';
import { StudyModule } from './contexts/study/study.module';
import { VoiceModule } from './contexts/voice/voice.module';
import { VisualModule } from './contexts/visual/visual.module';
import { PhotosModule } from './contexts/photos/photos.module';
import { EventsModule } from './platform/events/events.module';
import { AuthenticationGuard } from './platform/auth-guards/authentication.guard';
import { PolicyGuard } from './platform/auth-guards/policy.guard';
import { IdempotencyInterceptor } from './platform/http/idempotency.interceptor';
import { QueuesModule } from './platform/queues/queues.module';
import { HealthModule } from './platform/health/health.module';
import { ProblemDetailsFilter } from './platform/http/problem-details.filter';
import { SharedKernelModule } from './shared-kernel/shared-kernel.module';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        SharedKernelModule,
        QueuesModule,
        EventsModule,
        HealthModule,
        IdentityModule,
        CatalogModule,
        LecturesModule,
        AiGatewayModule,
        KnowledgeModule,
        IngestionModule,
        SearchModule,
        VisualModule,
        PhotosModule,
        StudyModule,
        QaModule,
        VoiceModule,
        DistributionModule,
      ],
      providers: [
        { provide: APP_PIPE, useClass: ZodValidationPipe },
        // Outermost first: idempotency replays/stores the already serialized response.
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        // Order matters: authenticate first, then check policies.
        { provide: APP_GUARD, useClass: AuthenticationGuard },
        { provide: APP_GUARD, useClass: PolicyGuard },
      ],
    };
  }
}
