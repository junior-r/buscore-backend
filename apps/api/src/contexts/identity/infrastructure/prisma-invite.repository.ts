import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { InviteRepository, NewInvite } from '../application/ports/invite.repository';
import type { InviteRecord } from '../domain/invite';
import { isRoleKey } from '../domain/role';
import { grantsFromJson, grantsToJson } from './prisma-mappers';

@Injectable()
export class PrismaInviteRepository implements InviteRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(invite: NewInvite): Promise<void> {
    await this.prisma.db.invite.create({ data: { ...invite, grants: grantsToJson(invite.grants) } });
  }

  async findByHash(tokenHash: string): Promise<InviteRecord | null> {
    const row = await this.prisma.db.invite.findUnique({ where: { tokenHash } });
    if (!row || !isRoleKey(row.roleKey)) return null;
    return {
      id: row.id,
      email: row.email,
      roleKey: row.roleKey,
      grants: grantsFromJson(row.grants),
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      createdBy: row.createdBy,
    };
  }

  async markAccepted(inviteId: string, at: Date): Promise<boolean> {
    const { count } = await this.prisma.db.invite.updateMany({
      where: { id: inviteId, acceptedAt: null },
      data: { acceptedAt: at },
    });
    return count === 1;
  }
}
