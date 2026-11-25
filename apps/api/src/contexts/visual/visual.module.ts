import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/ai-gateway.module';
import { IdentityModule } from '../identity/identity.module';
import { SCHEMATIC_JOBS, SCHEMATIC_STORE, SESSION_CONTENT } from './application/ports/visual.ports';
import { GenerateSchematic, ReconcileSchematics, RequestSchematic, SchematicQueries } from './application/use-cases/schematic.use-cases';
import { PrismaSchematicStore, PrismaSessionContent } from './infrastructure/prisma-visual';
import { BullmqSchematicJobs, SchematicWorkers } from './infrastructure/schematic-queue';
import { SchematicsController } from './presentation/schematics.controller';

/** Diagrams (PROJECT_PROPOSAL §5.4): BSG generation through the AI gateway + deterministic renderers. */
@Module({
  imports: [AiGatewayModule, IdentityModule],
  controllers: [SchematicsController],
  providers: [
    { provide: SCHEMATIC_STORE, useClass: PrismaSchematicStore },
    { provide: SESSION_CONTENT, useClass: PrismaSessionContent },
    { provide: SCHEMATIC_JOBS, useClass: BullmqSchematicJobs },
    RequestSchematic,
    GenerateSchematic,
    SchematicQueries,
    ReconcileSchematics,
    SchematicWorkers,
  ],
})
export class VisualModule {}
