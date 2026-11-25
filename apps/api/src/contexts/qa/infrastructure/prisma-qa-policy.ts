import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { QaPolicy } from '../application/ask-question.use-case';

@Injectable()
export class PrismaQaPolicy implements QaPolicy {
  constructor(private readonly prisma: PrismaService) {}

  async externalAiAllowed(sessionIds: readonly string[]): Promise<Set<string>> {
    if (sessionIds.length === 0) return new Set();
    // Nearest category on the path with a value decides; none set = allowed (§5.15).
    const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`
      SELECT s.id FROM class_sessions s JOIN topics t ON t.id = s.topic_id JOIN categories c ON c.id = t.category_id
      WHERE s.id = ANY (${[...sessionIds]}::uuid[])
        AND COALESCE((SELECT a.external_ai_allowed FROM categories a WHERE a.path @> c.path AND a.external_ai_allowed IS NOT NULL
                      ORDER BY nlevel(a.path) DESC LIMIT 1), TRUE)`;
    return new Set(rows.map((r) => r.id));
  }

  async isSystemOwner(userId: string): Promise<boolean> {
    return (await this.prisma.db.userRole.count({ where: { userId, role: { key: 'OWNER' } } })) > 0;
  }
}
