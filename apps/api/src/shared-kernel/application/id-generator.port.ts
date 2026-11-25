export const ID_GENERATOR = Symbol('ID_GENERATOR');

/** Port for new entity ids (UUIDv7: time-ordered, index-friendly). */
export interface IdGenerator {
  next(): string;
}
