import { AbilityBuilder, createMongoAbility, subject, type ForcedSubject, type MongoAbility } from '@casl/ability';
import { CATEGORY_SCOPED_PERMISSIONS, type CategoryScopedPermission } from '../../domain/permission';
import { accessScope, isOwner, type Principal } from '../../domain/principal';

export type Action = 'manage' | 'read' | 'create' | 'update' | 'delete' | 'use';

/**
 * Subjects other contexts check against. Category content carries `categoryAncestorIds`
 * (the item's category and all its ancestors), so a grant on a category covers its subtree.
 */
export type SubjectType =
  | 'Content'
  | 'AudioUpload'
  | 'Study'
  | 'Voice'
  | 'ApkRelease'
  | 'User'
  | 'Invite'
  | 'AuditLog'
  | 'System'
  | 'all';

type ScopedSubjectType = 'Content' | 'AudioUpload' | 'Study' | 'Voice';

/** Fields that rules may test. Build instances with `asSubject(type, fields)`. */
export interface ScopedFields {
  readonly categoryAncestorIds: readonly string[];
}
export interface UserFields {
  readonly id: string;
  readonly roles: readonly string[];
}
export interface InviteFields {
  readonly roleKey: string;
}

type Subjects =
  | SubjectType
  | { [K in ScopedSubjectType]: ScopedFields & ForcedSubject<K> }[ScopedSubjectType]
  | (UserFields & ForcedSubject<'User'>)
  | (InviteFields & ForcedSubject<'Invite'>);

export type AppAbility = MongoAbility<[Action, Subjects]>;

const SCOPED_RULES: Record<CategoryScopedPermission, { actions: Action[]; subject: ScopedSubjectType }> = {
  'content:read': { actions: ['read'], subject: 'Content' },
  'content:write': { actions: ['create', 'update', 'delete'], subject: 'Content' },
  'audio:upload': { actions: ['create'], subject: 'AudioUpload' },
  'study:use': { actions: ['use'], subject: 'Study' },
  'voice:use': { actions: ['use'], subject: 'Voice' },
};

/** Builds the CASL ability of one request from role permissions (what) and active grants (where). */
export function buildAbility(principal: Principal, now: Date): AppAbility {
  const { can, cannot, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

  if (isOwner(principal)) {
    can('manage', 'all');
    return build();
  }

  for (const permission of CATEGORY_SCOPED_PERMISSIONS) {
    const rule = SCOPED_RULES[permission];
    const scope = accessScope(principal, permission, now);
    if (scope.kind === 'ALL') can(rule.actions, rule.subject);
    if (scope.kind === 'CATEGORIES') {
      can(rule.actions, rule.subject, { categoryAncestorIds: { $in: [...scope.categoryIds] } });
    }
  }

  const has = (p: string) => principal.permissions.some((x) => x === p);
  if (has('users:manage')) {
    can('manage', ['User', 'Invite']);
    can('read', 'AuditLog');
    // Admins never manage the owner or other admins, and never invite admins or owners.
    cannot('manage', 'User', { roles: { $in: ['OWNER', 'ADMIN'] } });
    cannot('create', 'Invite', { roleKey: { $in: ['OWNER', 'ADMIN'] } });
  }
  if (has('system:read')) can('read', 'System');
  if (has('apk:download')) can('read', 'ApkRelease');
  if (has('apk:publish')) can(['create', 'update'], 'ApkRelease');

  return build();
}

/** Typed helper for instance checks: `ability.can('read', asSubject('Content', { categoryAncestorIds }))`. */
export const asSubject = subject;
