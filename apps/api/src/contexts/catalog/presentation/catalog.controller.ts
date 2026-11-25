import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import { ZodResponse } from 'nestjs-zod';
import { CurrentPrincipal } from '../../../platform/auth-guards/decorators';
import type { Principal } from '../../identity/application';
import { ListCatalog } from '../application/use-cases/list-catalog.use-case';
import { ManageCategories } from '../application/use-cases/manage-categories.use-case';
import { ManageTopics } from '../application/use-cases/manage-topics.use-case';
import type { Category } from '../domain/category';
import {
  CategoryDto,
  CategoryListDto,
  CreateCategoryDto,
  CreateTopicDto,
  IdParamDto,
  TopicDto,
  TopicListDto,
  UpdateCategoryDto,
  UpdateTopicDto,
} from './catalog.schemas';

const toDto = (c: Category): CategoryDto => ({ ...c, ancestorIds: [...c.ancestorIds] });

@ApiTags('catalog')
@ApiBearerAuth()
@ApiCookieAuth()
@Controller()
export class CatalogController {
  constructor(
    private readonly list: ListCatalog,
    private readonly categories: ManageCategories,
    private readonly topics: ManageTopics,
  ) {}

  @Get('categories')
  @ZodResponse({ status: 200, type: CategoryListDto, description: 'Category tree (flat), filtered by your grants' })
  async getCategories(@CurrentPrincipal() actor: Principal): Promise<CategoryListDto> {
    return { items: (await this.list.categoriesFor(actor)).map(toDto) };
  }

  @Post('categories')
  @ZodResponse({ status: 201, type: CategoryDto, description: 'Category created' })
  async postCategory(@CurrentPrincipal() actor: Principal, @Body() body: CreateCategoryDto): Promise<CategoryDto> {
    return toDto(await this.categories.create(actor, body));
  }

  @Patch('categories/:id')
  @ZodResponse({ status: 200, type: CategoryDto, description: 'Category changed or moved' })
  async patchCategory(@CurrentPrincipal() actor: Principal, @Param() { id }: IdParamDto, @Body() body: UpdateCategoryDto): Promise<CategoryDto> {
    return toDto(await this.categories.update(actor, id, body));
  }

  @Delete('categories/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Deleted (only empty categories)' })
  async deleteCategory(@CurrentPrincipal() actor: Principal, @Param() { id }: IdParamDto): Promise<void> {
    await this.categories.delete(actor, id);
  }

  @Get('categories/:id/topics')
  @ZodResponse({ status: 200, type: TopicListDto, description: 'Topics of a category' })
  async getTopics(@CurrentPrincipal() actor: Principal, @Param() { id }: IdParamDto): Promise<TopicListDto> {
    return { items: await this.list.topicsOf(actor, id) };
  }

  @Post('categories/:id/topics')
  @ZodResponse({ status: 201, type: TopicDto, description: 'Topic created' })
  async postTopic(@CurrentPrincipal() actor: Principal, @Param() { id }: IdParamDto, @Body() body: CreateTopicDto): Promise<TopicDto> {
    return this.topics.create(actor, id, body);
  }

  @Patch('topics/:id')
  @ZodResponse({ status: 200, type: TopicDto, description: 'Topic changed' })
  async patchTopic(@CurrentPrincipal() actor: Principal, @Param() { id }: IdParamDto, @Body() body: UpdateTopicDto): Promise<TopicDto> {
    return this.topics.update(actor, id, body);
  }

  @Delete('topics/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Deleted (only topics without sessions)' })
  async deleteTopic(@CurrentPrincipal() actor: Principal, @Param() { id }: IdParamDto): Promise<void> {
    await this.topics.delete(actor, id);
  }
}
