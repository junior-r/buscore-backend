import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/ai-gateway.module';
import { CARD_JOBS, CARD_STORE, STUDY_SOURCE } from './application/ports/study.ports';
import { GenerateCards, RequestCards, StudyQueue, SubmitReviews } from './application/use-cases/study.use-cases';
import { BullmqCardJobs, CardWorkers } from './infrastructure/card-queue';
import { PrismaCardStore, PrismaStudySource } from './infrastructure/prisma-study';
import { StudyController } from './presentation/study.controller';

/** Active recall (PROJECT_PROPOSAL §1.3): flashcards from verified knowledge + FSRS scheduling. */
@Module({
  imports: [AiGatewayModule],
  controllers: [StudyController],
  providers: [
    { provide: STUDY_SOURCE, useClass: PrismaStudySource },
    { provide: CARD_STORE, useClass: PrismaCardStore },
    { provide: CARD_JOBS, useClass: BullmqCardJobs },
    GenerateCards,
    RequestCards,
    StudyQueue,
    SubmitReviews,
    CardWorkers,
  ],
})
export class StudyModule {}
