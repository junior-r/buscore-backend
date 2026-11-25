import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { NewRefreshToken, RefreshTokenRepository } from '../application/ports/refresh-token.repository';
import type { RefreshTokenRecord } from '../domain/refresh-token';

const RECORD = { id: true, userId: true, familyId: true, deviceLabel: true, expiresAt: true, revokedAt: true } as const;

@Injectable()
export class PrismaRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(token: NewRefreshToken): Promise<void> {
    await this.prisma.db.refreshToken.create({ data: token });
  }

  findByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return this.prisma.db.refreshToken.findUnique({ where: { tokenHash }, select: RECORD });
  }

  async rotate(currentId: string, next: NewRefreshToken, at: Date): Promise<boolean> {
    // Conditional update: of two concurrent rotations, exactly one sees count = 1.
    const { count } = await this.prisma.db.refreshToken.updateMany({
      where: { id: currentId, revokedAt: null },
      data: { revokedAt: at, replacedBy: next.id },
    });
    if (count !== 1) return false;
    await this.prisma.db.refreshToken.create({ data: next });
    return true;
  }

  async revokeFamily(familyId: string, at: Date): Promise<void> {
    await this.prisma.db.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: at } });
  }

  async isFamilyActive(familyId: string, now: Date): Promise<boolean> {
    const active = await this.prisma.db.refreshToken.count({
      where: { familyId, revokedAt: null, expiresAt: { gt: now } },
    });
    return active > 0;
  }
}
