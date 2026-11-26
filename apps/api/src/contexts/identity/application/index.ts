/**
 * Public API of the identity context for other contexts and the platform layer: authorization
 * types and the ability builder. Other contexts never import identity infrastructure.
 */
export { asSubject, buildAbility, type Action, type AppAbility, type SubjectType } from './authorization/ability';
export { Authenticate, type Authenticated } from './use-cases/authenticate.use-case';
export { AuthenticateDeployToken } from './use-cases/deploy-tokens.use-cases';
export type { Principal, AccessScope } from '../domain/principal';
export { accessScope } from '../domain/principal';
export type { Permission } from '../domain/permission';
export { AUDIT_LOG, type AuditEntry, type AuditLog } from './ports/audit-log.port';
