import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/ai-gateway.module';
import { IdentityModule } from '../identity/identity.module';
import { CONCEPT_MAP_SOURCE, SCHEMATIC_JOBS, SCHEMATIC_STORE, SESSION_CONTENT, SUGGESTION_STORE } from './application/ports/visual.ports';
import { GenerateSchematic, ReconcileSchematics, RequestSchematic, SchematicQueries } from './application/use-cases/schematic.use-cases';
import { GenerateSuggestions, RequestSuggestions, SessionVisualQueries } from './application/use-cases/suggestions.use-cases';
import { PrismaConceptMapSource, PrismaSchematicStore, PrismaSessionContent, PrismaSuggestionStore } from './infrastructure/prisma-visual';
import { BullmqSchematicJobs, SchematicWorkers } from './infrastructure/schematic-queue';
import { SchematicsController } from './presentation/schematics.controller';

/**
 * Diagrams and study visuals (PROJECT_PROPOSAL §5.4): BSG circuit graphs and study visuals (mind map,
 * diagnostic flow, class timeline, key components) through the AI gateway + deterministic
 * renderers; AI suggestions of which visuals fit a class; the concept map from concept relations.
 */
@Module({
  imports: [AiGatewayModule, IdentityModule],
  controllers: [SchematicsController],
  providers: [
    { provide: SCHEMATIC_STORE, useClass: PrismaSchematicStore },
    { provide: SESSION_CONTENT, useClass: PrismaSessionContent },
    { provide: SCHEMATIC_JOBS, useClass: BullmqSchematicJobs },
    { provide: SUGGESTION_STORE, useClass: PrismaSuggestionStore },
    { provide: CONCEPT_MAP_SOURCE, useClass: PrismaConceptMapSource },
    RequestSuggestions,
    GenerateSuggestions,
    SessionVisualQueries,
    RequestSchematic,
    GenerateSchematic,
    SchematicQueries,
    ReconcileSchematics,
    SchematicWorkers,
  ],
})
export class VisualModule {}
