import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../../shared-kernel/application/clock.port';
import { isGrantActive, type AccessGrant } from '../../domain/access-grant';
import type { Permission } from '../../domain/permission';
import type { Principal } from '../../domain/principal';
import type { RoleKey } from '../../domain/role';

export interface CurrentUserView {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly roles: readonly RoleKey[];
  readonly permissions: readonly Permission[];
  /** Active grants only. Empty for OWNER/ADMIN, whose permissions apply everywhere. */
  readonly grants: readonly AccessGrant[];
}

@Injectable()
export class GetCurrentUser {
  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  execute(principal: Principal): CurrentUserView {
    const now = this.clock.now();
    return {
      id: principal.userId,
      email: principal.email,
      displayName: principal.displayName,
      roles: principal.roles,
      permissions: principal.permissions,
      grants: principal.grants.filter((g) => isGrantActive(g, now)),
    };
  }
}
