import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/ai-gateway.module';
import { SearchModule } from '../search/search.module';
import { AskQuestion, QA_POLICY } from './application/ask-question.use-case';
import { PrismaQaPolicy } from './infrastructure/prisma-qa-policy';
import { QaController } from './presentation/qa.controller';

/** Ask BusCore (PROJECT_PROPOSAL §5.5): grounded answers with citations to lecture moments. */
@Module({
  imports: [SearchModule, AiGatewayModule],
  controllers: [QaController],
  providers: [{ provide: QA_POLICY, useClass: PrismaQaPolicy }, AskQuestion],
  exports: [AskQuestion],
})
export class QaModule {}
