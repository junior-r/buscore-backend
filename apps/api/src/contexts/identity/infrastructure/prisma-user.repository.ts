import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { ID_GENERATOR, type IdGenerator } from '../../../shared-kernel/application/id-generator.port';
import { PrismaService } from '../../../shared-kernel/infrastructure/prisma/prisma.service';
import type { NewUser, UserRepository, UserSummary } from '../application/ports/user.repository';
import type { AccessGrant } from '../domain/access-grant';
import { EmailAlreadyRegistered, OwnerAlreadyExists } from '../domain/identity-errors';
import { isPermission, type Permission } from '../domain/permission';
import type { Principal } from '../domain/principal';
import { isRoleKey, type RoleKey } from '../domain/role';
import type { UserCredentials } from '../domain/user';

const roleKeys = (rows: { role: { key: string } }[]): RoleKey[] => rows.map((r) => r.role.key).filter(isRoleKey);

@Injectable()
export class PrismaUserRepository implements UserRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async findCredentialsByEmail(email: string): Promise<UserCredentials | null> {
    return this.prisma.db.user.findUnique({
      where: { email },
      select: { id: true, status: true, passwordHash: true },
    });
  }

  async findCredentialsById(userId: string): Promise<UserCredentials | null> {
    return this.prisma.db.user.findUnique({ where: { id: userId }, select: { id: true, status: true, passwordHash: true } });
  }

  async findSummary(userId: string): Promise<UserSummary | null> {
    const user = await this.prisma.db.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true, roles: { select: { role: { select: { key: true } } } } },
    });
    return user ? { id: user.id, status: user.status, roles: roleKeys(user.roles) } : null;
  }

  async findActivePrincipal(userId: string): Promise<Principal | null> {
    const user = await this.prisma.db.user.findFirst({
      where: { id: userId, status: 'ACTIVE' },
      select: {
        id: true,
        email: true,
        displayName: true,
        roles: { select: { role: { select: { key: true, permissions: { select: { permission: true } } } } } },
        grants: { select: { scopeType: true, categoryId: true, level: true, expiresAt: true } },
      },
    });
    if (!user) return null;
    const permissions = new Set<Permission>();
    for (const { role } of user.roles) {
      for (const { permission } of role.permissions) if (isPermission(permission)) permissions.add(permission);
    }
    return {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      roles: roleKeys(user.roles),
      permissions: [...permissions],
      grants: user.grants,
    };
  }

  async emailExists(email: string): Promise<boolean> {
    return (await this.prisma.db.user.count({ where: { email } })) > 0;
  }

  async ownerExists(): Promise<boolean> {
    return (await this.prisma.db.userRole.count({ where: { role: { key: 'OWNER' } } })) > 0;
  }

  async create(user: NewUser): Promise<void> {
    const role = await this.prisma.db.role.findUniqueOrThrow({ where: { key: user.role }, select: { id: true } });
    try {
      await this.prisma.db.user.create({
        data: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          passwordHash: user.passwordHash,
          roles: { create: { roleId: role.id } },
          grants: { create: user.grants.map((g) => ({ id: this.ids.next(), ...g, grantedBy: user.grantedBy })) },
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Unique violation: the email, or the single-owner index on user_roles.
        throw /email/i.test(JSON.stringify(error.meta ?? {})) || user.role !== 'OWNER'
          ? new EmailAlreadyRegistered()
          : new OwnerAlreadyExists();
      }
      throw error;
    }
  }

  async recordLogin(userId: string, at: Date): Promise<void> {
    await this.prisma.db.user.update({ where: { id: userId }, data: { lastLoginAt: at } });
  }

  async replaceGrants(userId: string, grants: readonly AccessGrant[], grantedBy: string): Promise<void> {
    await this.prisma.db.accessGrant.deleteMany({ where: { userId } });
    if (grants.length === 0) return;
    await this.prisma.db.accessGrant.createMany({
      data: grants.map((g) => ({ id: this.ids.next(), userId, ...g, grantedBy })),
    });
  }
}
