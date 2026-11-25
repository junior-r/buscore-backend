import { Inject, Injectable, Logger } from '@nestjs/common';
import { glossaryFromConcepts, type GlossaryPair } from '../../domain/glossary';

export const GLOSSARY_STORE = Symbol('GLOSSARY_STORE');

export interface GlossaryStore {
  /** Name + aliases of every VERIFIED concept. */
  verifiedConceptNames(): Promise<{ canonicalName: string; aliases: string[] }[]>;
  /** Replaces all `ALIAS` rows; hand-seeded `SEED` rows are never touched. */
  replaceAliasTerms(pairs: readonly GlossaryPair[]): Promise<void>;
}

/**
 * Rebuilds the alias part of the glossary from verified concepts. A full rebuild is cheap (a few
 * hundred concepts) and keeps it consistent after merges, rejections and approvals.
 */
@Injectable()
export class RefreshGlossary {
  private readonly log = new Logger('RefreshGlossary');

  constructor(@Inject(GLOSSARY_STORE) private readonly store: GlossaryStore) {}

  async execute(): Promise<number> {
    const pairs = glossaryFromConcepts(await this.store.verifiedConceptNames());
    await this.store.replaceAliasTerms(pairs);
    this.log.log(`glossary: ${pairs.length} alias synonym pair(s)`);
    return pairs.length;
  }
}
