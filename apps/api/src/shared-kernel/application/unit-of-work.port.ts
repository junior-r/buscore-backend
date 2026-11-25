export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');

/**
 * Runs `work` in one database transaction. Repositories called inside it join the transaction;
 * a thrown error rolls everything back.
 */
export interface UnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}
