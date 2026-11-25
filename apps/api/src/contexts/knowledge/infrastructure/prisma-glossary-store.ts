import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { GlossaryStore } from '../application/use-cases/refresh-glossary.use-case';
import type { GlossaryPair } from '../domain/glossary';

@Injectable()
export class PrismaGlossaryStore implements GlossaryStore {
  constructor(private readonly prisma: PrismaService) {}

  async verifiedConceptNames(): Promise<{ canonicalName: string; aliases: string[] }[]> {
    const rows = await this.prisma.db.concept.findMany({ where: { status: 'VERIFIED' }, select: { canonicalName: true, aliases: { select: { alias: true } } } });
    return rows.map((r) => ({ canonicalName: r.canonicalName, aliases: r.aliases.map((a) => a.alias) }));
  }

  async replaceAliasTerms(pairs: readonly GlossaryPair[]): Promise<void> {
    await this.prisma.inTransaction(async () => {
      await this.prisma.db.glossaryTerm.deleteMany({ where: { source: 'ALIAS' } });
      if (pairs.length === 0) return;
      // A pair already seeded by hand stays SEED (skipDuplicates on the primary key).
      await this.prisma.db.glossaryTerm.createMany({
        data: pairs.map((p) => ({ termKey: p.termKey.slice(0, 80), canonical: p.canonical.slice(0, 80), lang: 'xx', source: 'ALIAS' })),
        skipDuplicates: true,
      });
    });
  }
}
