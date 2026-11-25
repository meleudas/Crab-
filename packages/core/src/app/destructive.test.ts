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

  it('без пошти критична дія вимагає точної назви; регістр має збігатися', async () => {
    const { repo, svc, hid } = await setup();
    repo.setDestructiveEmailDelivery(false);
    const preview = await svc.destructive.preview({
      action: 'delete_household',
      householdId: hid,
      targets: [hid],
    });
    expect(preview.requiresEmail).toBe(false);
    expect(preview.requiresTypedConfirm).toBe(true);
    expect(preview.confirmPhrase).toBe('Дім');
    await expect(
      svc.destructive.executeDirect({
        action: 'delete_household',
        householdId: hid,
        targets: [hid],
      }),
    ).rejects.toMatchObject({ reason: 'mismatch' });
    await expect(
      svc.destructive.executeDirect({
        action: 'delete_household',
        householdId: hid,
        targets: [hid],
        confirmText: 'дім',
      }),
    ).rejects.toMatchObject({ reason: 'mismatch' });
    expect((await svc.households.list()).find((h) => h.id === hid)?.deletedAt).toBeNull();
    await svc.destructive.executeDirect({
      action: 'delete_household',
      householdId: hid,
      targets: [hid],
      confirmText: 'Дім',
    });
    expect((await svc.households.list()).find((h) => h.id === hid)?.deletedAt).not.toBeNull();
  });

  it('масове видалення без окремої назви вимагає слово «видалити»', async () => {
    const { repo, svc, hid } = await setup();
    repo.setDestructiveEmailDelivery(false);
    const acc = await svc.accounts.create({
      householdId: hid,
      name: 'Картка',
      type: 'card',
      currency: 'UAH',
    });
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: acc.id,
      type: 'expense',
      amount: '10',
    });
    const preview = await svc.destructive.preview({
      action: 'delete_transactions_bulk',
      householdId: hid,
      targets: [tx.id],
    });
    expect(preview.requiresTypedConfirm).toBe(true);
    expect(preview.confirmPhrase).toBe('видалити');
    await expect(
      svc.destructive.executeDirect({
        action: 'delete_transactions_bulk',
        householdId: hid,
        targets: [tx.id],
        confirmText: 'Видалити',
      }),
    ).rejects.toMatchObject({ reason: 'mismatch' });
    await svc.destructive.executeDirect({
      action: 'delete_transactions_bulk',
      householdId: hid,
      targets: [tx.id],
      confirmText: 'видалити',
    });
  });
});
