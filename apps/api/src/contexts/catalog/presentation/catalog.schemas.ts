import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const name = z.string().trim().min(1).max(120);
const slug = z.string().trim().min(1).max(80).describe('Optional; derived from the name when omitted');
const sortOrder = z.number().int().min(-10_000).max(10_000);

export const categorySchema = z
  .object({
    id: z.uuid(),
    parentId: z.uuid().nullable(),
    ancestorIds: z.array(z.uuid()).describe('Root → this category, inclusive'),
    name: z.string(),
    slug: z.string(),
    description: z.string().nullable(),
    sortOrder: z.number().int(),
    externalAiAllowed: z.boolean().nullable().describe('null = inherited from the parent (default allowed)'),
  })
  .meta({ id: 'Category' });
export class CategoryDto extends createZodDto(categorySchema) {}

export const categoryListSchema = z
  .object({ items: z.array(categorySchema).describe('Only categories you may read, ordered by depth then sortOrder') })
  .meta({ id: 'CategoryList' });
export class CategoryListDto extends createZodDto(categoryListSchema) {}

export const createCategorySchema = z
  .object({
    name,
    slug: slug.optional(),
    parentId: z.uuid().nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    sortOrder: sortOrder.optional(),
    externalAiAllowed: z.boolean().nullable().optional(),
  })
  .meta({ id: 'CreateCategoryRequest' });
export class CreateCategoryDto extends createZodDto(createCategorySchema) {}

export const updateCategorySchema = z
  .object({
    name: name.optional(),
    slug: slug.optional(),
    parentId: z.uuid().nullable().optional().describe('Move under another category (null = root)'),
    description: z.string().max(2000).nullable().optional(),
    sortOrder: sortOrder.optional(),
    externalAiAllowed: z.boolean().nullable().optional(),
  })
  .meta({ id: 'UpdateCategoryRequest' });
export class UpdateCategoryDto extends createZodDto(updateCategorySchema) {}

export const topicSchema = z
  .object({
    id: z.uuid(),
    categoryId: z.uuid(),
    name: z.string(),
    slug: z.string(),
    summary: z.string().nullable(),
    sortOrder: z.number().int(),
  })
  .meta({ id: 'Topic' });
export class TopicDto extends createZodDto(topicSchema) {}

export const topicListSchema = z.object({ items: z.array(topicSchema) }).meta({ id: 'TopicList' });
export class TopicListDto extends createZodDto(topicListSchema) {}

export const createTopicSchema = z
  .object({ name, slug: slug.optional(), summary: z.string().max(4000).nullable().optional(), sortOrder: sortOrder.optional() })
  .meta({ id: 'CreateTopicRequest' });
export class CreateTopicDto extends createZodDto(createTopicSchema) {}

export const updateTopicSchema = createTopicSchema.partial().meta({ id: 'UpdateTopicRequest' });
export class UpdateTopicDto extends createZodDto(updateTopicSchema) {}

export class IdParamDto extends createZodDto(z.object({ id: z.uuid() })) {}
