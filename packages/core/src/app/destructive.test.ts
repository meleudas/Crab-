import { describe, expect, it } from 'vitest';
import { ConfirmationError } from './errors.js';
import { createFinanceServices } from './index.js';
import { createMemoryRepository } from './memory-repository.js';

const NOW = '2026-11-24T08:00:00Z';

async function setup() {
  const repo = createMemoryRepository({ clock: () => NOW });
  const svc = createFinanceServices(repo, () => NOW);
  const hid = await svc.households.create({ name: 'Дім', displayName: 'Макс' });
  return { repo, svc, hid };
}

describe('підтвердження важливих видалень', () => {
  it('без коду household не видаляється; валідний код — soft delete', async () => {
    const { repo, svc, hid } = await setup();
    const preview = await svc.destructive.preview({
      action: 'delete_household',
      householdId: hid,
      targets: [hid],
    });
    expect(preview.requiresEmail).toBe(true);
    const challenge = await svc.destructive.request({
      action: 'delete_household',
      householdId: hid,
      targets: [hid],
    });
    await expect(svc.destructive.execute(challenge.id, { code: '000000' })).rejects.toBeInstanceOf(
      ConfirmationError,
    );
    expect((await svc.households.list()).find((h) => h.id === hid)?.deletedAt).toBeNull();
    const code = repo.confirmMailbox.at(-1)?.code;
    if (!code) throw new Error('expected code');
    await svc.destructive.execute(challenge.id, { code });
    expect((await svc.households.list()).find((h) => h.id === hid)?.deletedAt).not.toBeNull();
    await expect(svc.destructive.execute(challenge.id, { code })).rejects.toMatchObject({
      reason: 'used',
    });
  });

  it('порожній рахунок архівується без листа; рахунок з операцією — ні', async () => {
    const { svc, hid } = await setup();
    const empty = await svc.accounts.create({
      householdId: hid,
      name: 'Порожній',
      type: 'cash',
      currency: 'UAH',
    });
    const card = await svc.accounts.create({
      householdId: hid,
      name: 'Картка',
      type: 'card',
      currency: 'UAH',
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '10',
    });
    expect(
      (
        await svc.destructive.preview({
          action: 'archive_account',
          householdId: hid,
          targets: [empty.id],
        })
      ).requiresEmail,
    ).toBe(false);
    await svc.destructive.executeDirect({
      action: 'archive_account',
      householdId: hid,
      targets: [empty.id],
    });
    await expect(
      svc.destructive.executeDirect({
        action: 'archive_account',
        householdId: hid,
        targets: [card.id],
      }),
    ).rejects.toMatchObject({ reason: 'required' });
  });
});
