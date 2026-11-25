/** What a user may do. Stored in role_permissions; never renamed without a migration. */
export const PERMISSIONS = [
  'content:read',
  'content:write',
  'audio:upload',
  'study:use',
  'voice:use',
  'apk:download',
  'apk:publish',
  'users:manage',
  'system:read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Permissions that apply to category content, so access grants limit where they apply. */
export const CATEGORY_SCOPED_PERMISSIONS = [
  'content:read',
  'content:write',
  'audio:upload',
  'study:use',
  'voice:use',
] as const satisfies readonly Permission[];
export type CategoryScopedPermission = (typeof CATEGORY_SCOPED_PERMISSIONS)[number];

export const isCategoryScoped = (p: Permission): p is CategoryScopedPermission =>
  (CATEGORY_SCOPED_PERMISSIONS as readonly Permission[]).includes(p);

export const isPermission = (value: string): value is Permission => (PERMISSIONS as readonly string[]).includes(value);
