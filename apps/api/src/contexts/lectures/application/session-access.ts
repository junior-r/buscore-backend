import { asSubject, buildAbility, type Principal } from '../../identity/application';

/**
 * Who may change a class (add, reorder or remove audio): anyone with `content:write` in its
 * category, or its owner while they may still upload audio there.
 */
export function canChangeSession(actor: Principal, session: { readonly ownerId: string }, categoryAncestorIds: readonly string[], now: Date): boolean {
  const ability = buildAbility(actor, now);
  // asSubject tags the object it gets: one fresh object per subject type.
  const where = () => ({ categoryAncestorIds: [...categoryAncestorIds] });
  if (ability.can('update', asSubject('Content', where()))) return true;
  return session.ownerId === actor.userId && ability.can('create', asSubject('AudioUpload', where()));
}
