import { Module } from '@nestjs/common';
import { CATALOG_QUERIES } from './application/catalog-queries.port';
import { CATEGORY_REPOSITORY, TOPIC_REPOSITORY } from './application/ports/catalog.repository';
import { ListCatalog } from './application/use-cases/list-catalog.use-case';
import { ManageCategories } from './application/use-cases/manage-categories.use-case';
import { ManageTopics } from './application/use-cases/manage-topics.use-case';
import { PrismaCatalogQueries } from './infrastructure/prisma-catalog-queries';
import { PrismaCategoryRepository, PrismaTopicRepository } from './infrastructure/prisma-catalog.repositories';
import { CatalogController } from './presentation/catalog.controller';

@Module({
  controllers: [CatalogController],
  providers: [
    { provide: CATEGORY_REPOSITORY, useClass: PrismaCategoryRepository },
    { provide: TOPIC_REPOSITORY, useClass: PrismaTopicRepository },
    { provide: CATALOG_QUERIES, useClass: PrismaCatalogQueries },
    ListCatalog,
    ManageCategories,
    ManageTopics,
  ],
  exports: [CATALOG_QUERIES],
})
export class CatalogModule {}
