import { rulePattern } from '../entry/rules.js';
import { ValidationError, NotFoundError } from './errors.js';
import type { Category, CategoryKind, CategoryRule } from './model.js';
import type { FinanceRepository } from './ports.js';

export interface CategoryNode extends Category {
  readonly children: readonly Category[];
}

/** Дерево категорій (2 рівні), відсортоване за sort_order, потім за назвою (uk). */
export function buildCategoryTree(
  categories: readonly Category[],
  options: { kind?: CategoryKind; includeArchived?: boolean } = {},
): CategoryNode[] {
  const visible = categories.filter((c) => (options.includeArchived ?? false) || !c.archived);
  const byOrder = (a: Category, b: Category) =>
    a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'uk');
  return visible
    .filter((c) => c.parentId === null && (options.kind === undefined || c.kind === options.kind))
    .sort(byOrder)
    .map((root) => ({
      ...root,
      children: visible.filter((c) => c.parentId === root.id).sort(byOrder),
    }));
}

/** Id категорії разом з усіма її підкатегоріями (для фільтра «Їжа» → Їжа + Продукти + …). */
export function categoryWithDescendants(
  categories: readonly Category[],
  categoryId: string,
): string[] {
  return [categoryId, ...categories.filter((c) => c.parentId === categoryId).map((c) => c.id)];
}

function normalizeName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (trimmed.length === 0) throw new ValidationError('name', 'required');
  if (trimmed.length > 64) throw new ValidationError('name', 'too_long');
  return trimmed;
}

export function createCategoryService(repo: FinanceRepository) {
  async function loadSiblingsCheck(
    householdId: string,
    name: string,
    parentId: string | null,
    excludeId?: string,
  ): Promise<Category[]> {
    const all = await repo.listCategories(householdId);
    const clash = all.find(
      (c) =>
        !c.archived &&
        c.id !== excludeId &&
        c.parentId === parentId &&
        c.name.toLocaleLowerCase('uk') === name.toLocaleLowerCase('uk'),
    );
    if (clash) throw new ValidationError('name', 'duplicate');
    return all;
  }

  return {
    list: (householdId: string) => repo.listCategories(householdId),

    async tree(householdId: string, kind?: CategoryKind) {
      return buildCategoryTree(await repo.listCategories(householdId), kind ? { kind } : {});
    },

    async create(input: {
      householdId: string;
      name: string;
      parentId?: string | null;
      kind?: CategoryKind;
      icon?: string | null;
    }): Promise<Category> {
      const name = normalizeName(input.name);
      const parentId = input.parentId ?? null;
      const all = await loadSiblingsCheck(input.householdId, name, parentId);
      let kind: CategoryKind = input.kind ?? 'expense';
      if (parentId !== null) {
        const parent = all.find((c) => c.id === parentId);
        if (!parent || parent.archived) throw new ValidationError('parentId', 'not_found');
        if (parent.parentId !== null) throw new ValidationError('parentId', 'too_deep');
        if (input.kind !== undefined && input.kind !== parent.kind) {
          throw new ValidationError('kind', 'parent_kind_mismatch');
        }
        kind = parent.kind;
      }
      return repo.createCategory({
        householdId: input.householdId,
        parentId,
        kind,
        name,
        icon: input.icon?.trim() ? input.icon.trim() : null,
      });
    },

    async rename(category: Category, newName: string): Promise<Category> {
      const name = normalizeName(newName);
      await loadSiblingsCheck(category.householdId, name, category.parentId, category.id);
      return repo.updateCategory(category.id, { name });
    },

    async archive(category: Category): Promise<Category> {
      if (category.archived) throw new NotFoundError('Category already archived');
      return repo.updateCategory(category.id, { archived: true });
    },

    restore: (category: Category) => repo.updateCategory(category.id, { archived: false }),

    /** Мої правила «слово → категорія» (фаза 5, навчання на виправленнях). */
    rules: (householdId: string): Promise<CategoryRule[]> => repo.listCategoryRules(householdId),

    /** Запам'ятати виправлення: subject — слово/merchant, categoryId — вибрана категорія. */
    async learnRule(
      householdId: string,
      subject: string,
      categoryId: string,
    ): Promise<CategoryRule> {
      const pattern = rulePattern(subject);
      if (!pattern) throw new ValidationError('pattern', 'required');
      const category = (await repo.listCategories(householdId)).find((c) => c.id === categoryId);
      if (!category || category.archived) throw new ValidationError('categoryId', 'not_found');
      return repo.learnCategoryRule(householdId, pattern, categoryId);
    },

    deleteRule: (ruleId: string) => repo.deleteCategoryRule(ruleId),
    touchRule: (ruleId: string) => repo.touchCategoryRule(ruleId),
  };
}

export type CategoryService = ReturnType<typeof createCategoryService>;
