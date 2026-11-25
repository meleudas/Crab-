import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { memoryServices, renderApp, seedHousehold } from './test/render';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]);

async function seedReceipt(
  services: ReturnType<typeof memoryServices>['services'],
  hid: string,
  categoryId: string,
  accountId: string,
) {
  const r = await services.receipts.start({
    householdId: hid,
    image: JPEG,
    mimeType: 'image/jpeg',
  });
  await services.receipts.saveParse(r.id, {
    status: 'parsed',
    merchant: 'АТБ',
    totalMinor: 24550n,
    currency: 'UAH',
    purchasedOn: null,
    fiscalNumber: '3000123456',
    confidence: 0.9,
    review: [],
    ocrPayload: {},
    items: [
      {
        name: 'Молоко',
        quantity: '2',
        amountMinor: 8000n,
        categoryId,
        categorySource: 'ai',
        needsReview: false,
      },
      {
        name: 'Порошок',
        quantity: null,
        amountMinor: 16550n,
        categoryId: null,
        categorySource: null,
        needsReview: true,
      },
    ],
  });
  await services.receipts.confirm({ receiptId: r.id, accountId });
  return r;
}

describe('web: чеки (фаза 6)', () => {
  it('список чеків: позиції, фото за підписаним посиланням, дубль, видалення', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    const { hid, card, groceries } = await seedHousehold(services);
    await seedReceipt(services, hid, groceries.id, card.id);
    await seedReceipt(services, hid, groceries.id, card.id); // те саме фото
    renderApp(services, '/receipts');
    expect(await screen.findByRole('heading', { name: 'Чеки' })).toBeTruthy();
    const heads = await screen.findAllByRole('button', { name: /АТБ/ });
    expect(heads).toHaveLength(2);
    expect(screen.getAllByText('можливий дубль')).toHaveLength(2);
    const [first] = heads;
    if (!first) throw new Error('no receipt');
    await user.click(first);
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Їжа › Продукти')).toBeTruthy();
    expect(within(table).getByText('без категорії')).toBeTruthy();
    expect(within(table).getByText('перевірити')).toBeTruthy();
    const img = await screen.findByRole<HTMLImageElement>('img', { name: 'Фото чека' });
    expect(img.src).toContain('receipts');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Видалити чек' }));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /АТБ/ })).toHaveLength(1);
    });
    expect(repo.receiptImages.size).toBe(1);
    expect(screen.queryByText('можливий дубль')).toBeNull();
  });

  it('транзакції з чека позначені 🧾', async () => {
    const { services } = memoryServices();
    const { hid, card, groceries } = await seedHousehold(services);
    await seedReceipt(services, hid, groceries.id, card.id);
    renderApp(services, '/transactions');
    expect((await screen.findAllByText(/🧾 з чека/)).length).toBeGreaterThan(0);
  });

  it('порожній список — підказка про бота', async () => {
    const { services } = memoryServices();
    await seedHousehold(services);
    renderApp(services, '/receipts');
    expect(await screen.findByText(/Надішліть фото чека боту/)).toBeTruthy();
  });
});

describe('web: денний ліміт AI (фаза 6)', () => {
  it('owner бачить витрати за сьогодні й змінює ліміт', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    const { hid } = await seedHousehold(services);
    repo.recordAiCost(hid, 0.42);
    renderApp(services, '/settings');
    const section = await screen.findByRole('region', { name: 'AI-розпізнавання' });
    expect(await within(section).findByText(/Сьогодні витрачено \$0\.42 з \$1\.00/)).toBeTruthy();
    const input = within(section).getByLabelText('Денний ліміт, $');
    await user.clear(input);
    await user.type(input, '0');
    await user.click(within(section).getByRole('button', { name: 'Зберегти' }));
    await waitFor(async () => {
      expect((await services.households.aiUsage(hid)).limitUsd).toBe(0);
    });
    expect(await within(section).findByText('AI вимкнено')).toBeTruthy();
  });
});
