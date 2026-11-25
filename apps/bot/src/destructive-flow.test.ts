import { createFinanceServices, createMemoryRepository } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { createDestructiveFlow } from './destructive-flow.js';

const NOW = '2026-11-24T08:00:00Z';

describe('підтвердження видалення в боті', () => {
  it('просить перевірити пошту і приймає код', async () => {
    const repo = createMemoryRepository({ clock: () => NOW });
    const services = createFinanceServices(repo, () => NOW);
    const hid = await services.households.create({ name: 'Дім', displayName: 'Макс' });
    const messages: string[] = [];
    const flow = createDestructiveFlow((_chat, text) => {
      messages.push(text);
      return Promise.resolve();
    });
    const ctx = { chatId: 1, services };
    await flow.start(ctx, { action: 'delete_household', householdId: hid, targets: [hid] });
    expect(messages.at(-1)).toMatch(/перевірте пошту/);
    const code = repo.confirmMailbox.at(-1)?.code;
    if (!code) throw new Error('expected code');
    expect(await flow.handleCode(ctx, code)).toBe(true);
    expect(messages.at(-1)).toBe('Видалення підтверджено.');
    expect((await services.households.list()).find((h) => h.id === hid)?.deletedAt).not.toBeNull();
  });

  it('відхиляє невірний код і не видаляє', async () => {
    const repo = createMemoryRepository({ clock: () => NOW });
    const services = createFinanceServices(repo, () => NOW);
    const hid = await services.households.create({ name: 'Дім', displayName: 'Макс' });
    const messages: string[] = [];
    const flow = createDestructiveFlow((_chat, text) => {
      messages.push(text);
      return Promise.resolve();
    });
    const ctx = { chatId: 2, services };
    await flow.start(ctx, { action: 'delete_household', householdId: hid, targets: [hid] });
    expect(await flow.handleCode(ctx, '000000')).toBe(true);
    expect(messages.at(-1)).toMatch(/Невірний/);
    expect((await services.households.list()).find((h) => h.id === hid)?.deletedAt).toBeNull();
  });

  it('без пошти вимагає /confirm з точною назвою і ігнорує голу назву', async () => {
    const repo = createMemoryRepository({ clock: () => NOW });
    repo.setDestructiveEmailDelivery(false);
    const services = createFinanceServices(repo, () => NOW);
    const hid = await services.households.create({ name: 'Дім', displayName: 'Макс' });
    const messages: string[] = [];
    const flow = createDestructiveFlow((_chat, text) => {
      messages.push(text);
      return Promise.resolve();
    });
    const ctx = { chatId: 3, services };
    await flow.start(ctx, { action: 'delete_household', householdId: hid, targets: [hid] });
    expect(messages.at(-1)).toMatch(/\/confirm Дім/);
    expect(repo.confirmMailbox).toHaveLength(0);
    // гола назва не повинна перехоплювати звичайне повідомлення витрати
    expect(await flow.handleCode(ctx, 'Дім')).toBe(false);
    expect((await services.households.list()).find((h) => h.id === hid)?.deletedAt).toBeNull();
    expect(await flow.handleCode(ctx, '/confirm дім')).toBe(true);
    expect(messages.at(-1)).toMatch(/не збігається/);
    expect((await services.households.list()).find((h) => h.id === hid)?.deletedAt).toBeNull();
    expect(await flow.handleCode(ctx, '/confirm Дім')).toBe(true);
    expect(messages.at(-1)).toBe('Видалення підтверджено.');
    expect((await services.households.list()).find((h) => h.id === hid)?.deletedAt).not.toBeNull();
  });
});
