import { DomainError, type DomainErrorKind } from '../../../shared-kernel/domain/domain-error';

const define = (code: string, kind: DomainErrorKind, message: string) =>
  class extends DomainError {
    readonly code = code;
    readonly kind = kind;
    constructor() {
      super(message);
    }
  };

export class CategoryNotFound extends define('CATEGORY_NOT_FOUND', 'NOT_FOUND', 'Category not found') {}
export class TopicNotFound extends define('TOPIC_NOT_FOUND', 'NOT_FOUND', 'Topic not found') {}
export class CategoryNotEmpty extends define('CATEGORY_NOT_EMPTY', 'CONFLICT', 'Category still has subcategories or topics') {}
export class TopicNotEmpty extends define('TOPIC_NOT_EMPTY', 'CONFLICT', 'Topic still has class sessions') {}
export class SlugTaken extends define('SLUG_TAKEN', 'CONFLICT', 'Another item here already uses this slug') {}
export class InvalidMove extends define('INVALID_MOVE', 'INVALID', 'A category cannot move under itself or its descendants') {}
export class TooDeep extends define('CATEGORY_TOO_DEEP', 'INVALID', 'Categories can be nested at most 8 levels') {}
export class InvalidSlug extends define('INVALID_SLUG', 'INVALID', 'Name must contain letters or digits') {}
export class CatalogForbidden extends define('FORBIDDEN', 'FORBIDDEN', 'You are not allowed to do this') {}
export class RootCategoryForbidden extends define('ROOT_CATEGORY_FORBIDDEN', 'FORBIDDEN', 'Only the owner or an admin can create top-level categories') {}
