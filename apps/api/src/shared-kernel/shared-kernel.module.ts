import { Global, Module } from '@nestjs/common';
import { CLOCK } from './application/clock.port';
import { ID_GENERATOR } from './application/id-generator.port';
import { OUTBOX } from './application/outbox.port';
import { UNIT_OF_WORK } from './application/unit-of-work.port';
import { PrismaService } from './infrastructure/prisma/prisma.service';
import { PrismaOutbox } from './infrastructure/prisma/prisma-outbox';
import { PrismaUnitOfWork } from './infrastructure/prisma/prisma-unit-of-work';
import { SystemClock } from './infrastructure/system-clock';
import { UuidV7Generator } from './infrastructure/uuid-v7';

@Global()
@Module({
  providers: [
    { provide: CLOCK, useClass: SystemClock },
    { provide: ID_GENERATOR, useClass: UuidV7Generator },
    PrismaService,
    { provide: UNIT_OF_WORK, useClass: PrismaUnitOfWork },
    { provide: OUTBOX, useClass: PrismaOutbox },
  ],
  exports: [CLOCK, ID_GENERATOR, PrismaService, UNIT_OF_WORK, OUTBOX],
})
export class SharedKernelModule {}
