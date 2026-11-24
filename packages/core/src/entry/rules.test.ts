import { describe, expect, it } from 'vitest';
import { createFinanceServices, createMemoryRepository } from '../app/index.js';
import type { CategoryRule } from '../app/model.js';
import { matchCategoryRule, rulePattern, ruleSubject } from './rules.js';

const rule = (
  pattern: string,
  categoryId: string,
  updatedAt = '2026-11-24T10:00:00Z',
): CategoryRule => ({
  id: `r-${pattern}`,
  householdId: 'h',
  pattern,
  categoryId,
  hits: 0,
  updatedAt,
});

describe('правила категорій (фаза 5)', () => {
  it('rulePattern нормалізує, ruleSubject бере merchant або перше змістовне слово', () => {
    expect(rulePattern('  Нова  Пошта! ')).toBe('нова пошта');
    expect(rulePattern('!')).toBeNull();
    expect(ruleSubject({ merchant: 'АТБ', note: 'продукти', raw: 'продукти 430 атб' })).toBe('атб');
    expect(ruleSubject({ note: null, raw: 'кава 65' })).toBe('кава');
    expect(ruleSubject({ note: 'за вчора таксі', raw: '' })).toBe('таксі');
    expect(ruleSubject({ note: null, raw: '65 грн' })).toBeNull();
  });

  it('matchCategoryRule: відмінки, фрази, довший шаблон важливіший', () => {
    const rules = [rule('кава', 'groc'), rule('нова пошта', 'post'), rule('пошта', 'other')];
    expect(matchCategoryRule('каву 80', rules)?.categoryId).toBe('groc');
    expect(matchCategoryRule('кавоварка 2000', rules)).toBeNull();
    expect(matchCategoryRule('нова пошта 70', rules)?.categoryId).toBe('post');
    expect(matchCategoryRule('пошта 70', rules)?.categoryId).toBe('other');
    expect(matchCategoryRule('таксі 200', rules)).toBeNull();
  });

  it('сервіс: learnRule переписує правило, перевіряє категорію; deleteRule', async () => {
    const repo = createMemoryRepository();
    const svc = createFinanceServices(repo);
    const hid = await svc.households.create({ name: 'Дім', displayName: 'Макс' });
    const a = await svc.categories.create({ householdId: hid, name: 'Продукти' });
    const b = await svc.categories.create({ householdId: hid, name: 'Кафе' });
    const r1 = await svc.categories.learnRule(hid, 'Кава', a.id);
    const r2 = await svc.categories.learnRule(hid, 'кава', b.id);
    expect(r2.id).toBe(r1.id);
    expect(await svc.categories.rules(hid)).toEqual([
      expect.objectContaining({ pattern: 'кава', categoryId: b.id }),
    ]);
    await expect(svc.categories.learnRule(hid, '…', a.id)).rejects.toMatchObject({
      field: 'pattern',
    });
    await expect(svc.categories.learnRule(hid, 'кава', 'nope')).rejects.toMatchObject({
      field: 'categoryId',
    });
    await svc.categories.deleteRule(r1.id);
    expect(await svc.categories.rules(hid)).toEqual([]);
  });

  it('налаштування: алерти бюджетів у Telegram вмикаються/вимикаються', async () => {
    const svc = createFinanceServices(createMemoryRepository());
    const hid = await svc.households.create({ name: 'Дім', displayName: 'Макс' });
    expect((await svc.households.settings(hid)).budgetAlerts).toBe(true);
    await svc.households.setBudgetNotifications(hid, false);
    expect((await svc.households.settings(hid)).budgetAlerts).toBe(false);
  });
});
