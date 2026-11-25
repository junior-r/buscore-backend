export const CLOCK = Symbol('CLOCK');

/** Port for time, so domain and use cases stay deterministic in tests. */
export interface Clock {
  now(): Date;
}
