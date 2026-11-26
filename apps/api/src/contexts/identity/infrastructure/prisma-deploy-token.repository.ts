import { Injectable } from '@nestjs/common';
import type { DeployToken as Row } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { DeployTokenRepository } from '../application/ports/deploy-token.repository';
import { DEPLOY_TOKEN_SCOPES, type DeployToken, type DeployTokenScope } from '../domain/deploy-token';

const isScope = (s: string): s is DeployTokenScope => (DEPLOY_TOKEN_SCOPES as readonly string[]).includes(s);

const toDomain = (r: Row): DeployToken => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  scopes: r.scopes.filter(isScope),
  createdBy: r.createdBy,
  createdAt: r.createdAt,
  lastUsedAt: r.lastUsedAt,
  revokedAt: r.revokedAt,
});

@Injectable()
export class PrismaDeployTokenRepository implements DeployTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(token: Omit<DeployToken, 'lastUsedAt' | 'revokedAt'> & { tokenHash: string }): Promise<void> {
    await this.prisma.db.deployToken.create({
      data: { id: token.id, name: token.name, prefix: token.prefix, tokenHash: token.tokenHash, scopes: [...token.scopes], createdBy: token.createdBy, createdAt: token.createdAt },
      select: { id: true },
    });
  }

  async list(): Promise<DeployToken[]> {
    return (await this.prisma.db.deployToken.findMany({ orderBy: { createdAt: 'desc' }, take: 100 })).map(toDomain);
  }

  async findActiveByHash(tokenHash: string): Promise<DeployToken | null> {
    const row = await this.prisma.db.deployToken.findFirst({ where: { tokenHash, revokedAt: null } });
    return row ? toDomain(row) : null;
  }

  async revoke(id: string, at: Date): Promise<boolean> {
    const exists = await this.prisma.db.deployToken.findUnique({ where: { id }, select: { id: true } });
    if (!exists) return false;
    await this.prisma.db.deployToken.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: at } });
    return true;
  }

  async touch(id: string, at: Date): Promise<void> {
    await this.prisma.db.deployToken.update({ where: { id }, data: { lastUsedAt: at }, select: { id: true } });
  }
}
