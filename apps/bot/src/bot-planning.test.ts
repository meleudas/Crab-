import { writeFileSync } from 'node:fs';
import { parseLocalDate } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { createHarness, plain } from './harness.test-utils.js';

describe('фаза 7: цілі, регулярні платежі, зміни цін, дайджест', () => {
  it('сценарій зі стенограмою', async () => {
    let now = '2026-11-24T10:00:00Z'; // вівторок, 12:00 за Києвом
    const h = await createHarness({ clock: () => now });
    const { svc, hid, mono, salary, groceries } = h;
    const subs = await svc.categories.create({ householdId: hid, name: 'Підписки', icon: '📺' });
    await h.link();

    // історія для прогнозу: вересень і жовтень, +40 000 / −25 000
    for (const month of ['2026-09-05', '2026-10-05']) {
      await svc.transactions.create({
        householdId: hid,
        accountId: mono.id,
        type: 'income',
        amount: '40000',
        categoryId: salary.id,
        localDate: month,
      });
      await svc.transactions.create({
        householdId: hid,
        accountId: mono.id,
        type: 'expense',
        amount: '25000',
        categoryId: groceries.id,
        localDate: month,
      });
    }
    await svc.goals.create({
      householdId: hid,
      name: 'Подушка безпеки',
      target: '90 000',
      deadline: '2027-05-31',
      accountId: h.savings.id,
      priority: 1,
    });
    await svc.goals.create({ householdId: hid, name: 'Відпустка', target: '30 000', priority: 2 });

    // ---------- цілі й «Внесок»
    let m = await h.say('/goals');
    expect(m?.text).toContain('Середні заощадження: 15 000 грн/міс (за 2 міс.)');
    expect(m?.text).toContain('🎯 Подушка безпеки: 0 грн з 90 000 грн (0%)');
    expect(m?.text).toContain('✅ встигаємо · прогноз: травень 2027');
    expect(m?.text).toContain('дедлайн: 31.05.2027 · треба 12 857,15 грн/міс');
    expect(m?.text).toContain(
      '🎯 Відпустка: 0 грн з 30 000 грн (0%)\n   ✅ встигаємо · прогноз: липень 2027',
    );
    await h.click('➕ Внесок: Подушка безпеки');
    expect(plain(h.tg.messages.at(-1)?.text ?? '')).toContain(
      'Скільки внести в «Подушка безпеки»?',
    );
    m = await h.say('5000');
    expect(m?.text).toBe(
      '✅ Внесок 5 000 грн у «Подушка безпеки».\nНакопичено 5 000 грн з 90 000 грн (5%).',
    );
    expect(h.buttons(m)).toEqual(['↩️ Скасувати внесок']);
    m = await h.click('↩️ Скасувати внесок');
    expect(m?.text).toBe('↩️ Внесок скасовано.');
    await h.click('➕ Внесок: Подушка безпеки');
    m = await h.say('12 000');
    expect(m?.text).toContain('Накопичено 12 000 грн з 90 000 грн (13%).');
    // переказ на накопичувальний рахунок НЕ є внеском (рішення п. 1)
    await h.say('переказ 3000 моно → накопичувальний');
    await h.click('✅ Зберегти');
    expect((await svc.goals.overview(hid)).goals[0]?.goal.saved.amount).toBe(1_200_000n);

    // ---------- регулярний платіж: нагадування в день оплати → «Записати»
    await svc.budgets.set({ householdId: hid, categoryId: subs.id, amount: '1000' });
    await svc.recurring.create({
      householdId: hid,
      name: 'Netflix',
      amount: '299',
      accountId: mono.id,
      categoryId: subs.id,
      merchant: 'Netflix',
      frequency: 'monthly',
      startDate: '2026-11-24',
    });
    m = await h.say('/month');
    expect(m?.text).toContain('✅ Підписки: 0 грн з 1 000 грн (0%) · заплановано ще 299 грн');
    await h.bot.notifier.drain(20, { schedules: true });
    h.note('⏰ (cron: настав день платежу)');
    expect(plain(h.tg.messages.at(-1)?.text ?? '')).toBe(
      '🔔 Платіж «Netflix» — 299 грн, сьогодні, 24.11.2026.\nЗаписати витрату?',
    );
    m = await h.click('✅ Записати');
    expect(m?.text).toBe(
      '✅ Записано: Netflix — 299 грн (сьогодні, 24.11.2026).\nСкасувати — /undo.',
    );
    const recorded = (await svc.transactions.list({ householdId: hid })).items.find(
      (t) => t.source === 'recurring',
    );
    expect([recorded?.amount.amount, recorded?.categoryId]).toEqual([29_900n, subs.id]);
    m = await h.say('/month');
    expect(m?.text).toContain('✅ Підписки: 299 грн з 1 000 грн (30%)');
    expect(m?.text).not.toContain('заплановано ще 299');

    // ---------- «Пропустити»
    await svc.recurring.create({
      householdId: hid,
      name: 'Спортзал',
      amount: '700',
      accountId: mono.id,
      categoryId: subs.id,
      frequency: 'weekly',
      startDate: '2026-11-24',
    });
    await h.bot.notifier.drain(20, { schedules: true });
    h.note('⏰ (cron)');
    m = await h.click('⏭ Пропустити');
    expect(m?.text).toBe(
      '🔔 Платіж «Спортзал» — 700 грн, сьогодні, 24.11.2026.\n⏭ Пропущено — бюджет більше не резервує цю суму.',
    );
    expect((await svc.recurring.pending(hid)).length).toBe(0);

    // ---------- тихі години: о 00:30 нагадування не приходить, о 08:05 — так
    await svc.recurring.create({
      householdId: hid,
      name: 'Інтернет',
      amount: '250',
      accountId: mono.id,
      categoryId: subs.id,
      frequency: 'monthly',
      startDate: '2026-11-25',
    });
    now = '2026-11-24T22:30:00Z'; // 00:30 25.11 за Києвом
    const sentBefore = h.tg.messages.length;
    await h.bot.notifier.drain(20, { schedules: true });
    expect(h.tg.messages.length).toBe(sentBefore);
    h.note('🌙 (00:30 — тихі години, нагадування відкладено до 08:00)');
    now = '2026-11-25T06:05:00Z'; // 08:05
    await h.bot.notifier.drain(20, { schedules: true });
    h.note('⏰ (08:05)');
    expect(plain(h.tg.messages.at(-1)?.text ?? '')).toContain(
      '«Інтернет» — 250 грн, сьогодні, 25.11.2026',
    );

    // ---------- /payments
    m = await h.say('/payments');
    expect(m?.text).toContain('🔔 Чекають запису:\n• Інтернет — 250 грн (сьогодні, 25.11.2026)');
    expect(m?.text).toContain('📆 Наступні 7 днів:\n• 01.12 Спортзал — 700 грн');
    expect(h.buttons(m)).toEqual(['✅ Інтернет', '⏭ Пропустити']);
    m = await h.click('✅ Інтернет');
    expect(m?.text).toContain('✅ Записано: Інтернет — 250 грн');

    // ---------- зміна ціни підписки
    await svc.recurring.create({
      householdId: hid,
      name: 'Spotify',
      amount: '189',
      accountId: mono.id,
      categoryId: subs.id,
      merchant: 'Spotify',
      frequency: 'monthly',
      startDate: '2026-12-15',
    });
    for (const [date, amount] of [
      ['2026-08-15', '189'],
      ['2026-09-15', '189'],
      ['2026-10-15', '189'],
    ] as const)
      await svc.transactions.create({
        householdId: hid,
        accountId: mono.id,
        type: 'expense',
        amount,
        merchant: 'Spotify',
        categoryId: subs.id,
        localDate: date,
      });
    await h.bot.notifier.drain();
    // нова ціна (як із web або з AI-розбору, де merchant заповнено)
    await svc.transactions.create({
      householdId: hid,
      accountId: mono.id,
      type: 'expense',
      amount: '219',
      merchant: 'Spotify',
      categoryId: subs.id,
      localDate: '2026-11-15',
    });
    await h.bot.notifier.drain();
    h.note('👤 (у web записано Spotify — 219 грн, 15.11)\n⏰ (бот розбирає чергу)');
    const push = h.tg.messages.find((x) => x.text.includes('подорожчала'));
    expect(plain(push?.text ?? '')).toBe(
      '💳 «Spotify» подорожчала: 189 грн → 219 грн (щомісяця, +16%).\nОновити суму регулярного платежу?',
    );
    m = await h.click('🔄 Оновити суму');
    expect(m?.text).toContain('✅ Суму «Spotify» оновлено: 219 грн.');
    expect((await svc.recurring.list(hid)).find((p) => p.name === 'Spotify')?.amount.amount).toBe(
      21_900n,
    );
    // повторна перевірка не дублює push
    const pushes = h.tg.messages.filter((x) => x.text.includes('подорожчала')).length;
    await svc.transactions.create({
      householdId: hid,
      accountId: mono.id,
      type: 'expense',
      amount: '50',
      merchant: 'Кавʼярня',
      localDate: '2026-11-15',
    });
    await h.bot.notifier.drain();
    expect(h.tg.messages.filter((x) => x.text.includes('подорожчала')).length).toBe(pushes);

    // ---------- щотижневий дайджест (неділя, 19:30)
    now = '2026-11-29T17:30:00Z';
    h.mem.enqueueDigest(hid, parseLocalDate('2026-11-23'));
    await h.bot.notifier.drain();
    h.note('⏰ (неділя, 19:30 — дайджест)');
    const digest = plain(h.tg.messages.at(-1)?.text ?? '');
    expect(digest).toContain('📅 Тиждень 23.11–29.11');
    expect(digest).toContain('Витрати: 549 грн\nНайбільше: 📺 Підписки — 549 грн');
    expect(digest).toContain('Платежі наступного тижня:\n• 01.12 Спортзал — 700 грн');
    expect(digest).toContain('🎯 Подушка безпеки: 12 000 грн з 90 000 грн (13%)');
    expect(digest).not.toMatch(/AI|порад/i);

    // дайджест вимкнено → не приходить
    await svc.households.setNotificationPrefs(hid, { digest: false });
    const count = h.tg.messages.length;
    h.mem.enqueueDigest(hid, parseLocalDate('2026-11-30'));
    await h.bot.notifier.drain();
    expect(h.tg.messages.length).toBe(count);

    const file = process.env.BOT_TRANSCRIPT_FILE_P7;
    if (file) writeFileSync(file, `${h.transcript.join('\n\n')}\n`);
  });
});
