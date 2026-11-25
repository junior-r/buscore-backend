export const CATALOG_QUERIES = Symbol('CATALOG_QUERIES');

/** Where a topic sits in the tree: what authorization and the privacy switch need. */
export interface TopicScope {
  readonly topicId: string;
  readonly categoryId: string;
  /** Root → topic's category, inclusive: the `categoryAncestorIds` of CASL content subjects. */
  readonly categoryAncestorIds: readonly string[];
  readonly externalAiAllowed: boolean;
}

/** Read-only port other contexts (ingestion, identity, search) use to ask the catalog. */
export interface CatalogQueries {
  topicScope(topicId: string): Promise<TopicScope | null>;
  /** Ids from the list that do not exist. */
  missingCategories(ids: readonly string[]): Promise<string[]>;
}
