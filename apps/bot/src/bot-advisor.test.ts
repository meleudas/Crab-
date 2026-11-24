import { writeFileSync } from 'node:fs';
import { createFakeAiProvider, scriptedAdvisorReply } from '@crab/ai';
import { parseLocalDate } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { isQuestion } from './bot.js';
import { createHarness, plain } from './harness.test-utils.js';

async function seeded(ai = createFakeAiProvider({ chatFallback: scriptedAdvisorReply })) {
  const h = await createHarness({ ai });
  const { svc, hid, mono, taxi, cafe, salary } = h;
  const tx = (
    type: 'expense' | 'income',
    amount: string,
    localDate: string,
    categoryId: string,
    merchant: string | null = null,
  ) =>
    svc.transactions.create({
      householdId: hid,
      accountId: mono.id,
      type,
      amount,
      localDate,
      categoryId,
      merchant,
    });
  await tx('income', '42000', '2026-10-05', salary.id);
  await tx('expense', '640', '2026-10-21', taxi.id, 'Uklon');
  await tx('expense', '980', '2026-10-18', cafe.id, 'Пузата Хата');
  await tx('income', '45000', '2026-11-05', salary.id);
  await tx('expense', '1280', '2026-11-18', taxi.id, 'Uklon');
  await tx('expense', '2450', '2026-11-14', cafe.id, 'Пузата Хата');
  await h.link();
  return { h, ai };
}

describe('фаза 9: порадник у Telegram', () => {
  it('питання з «?» → відповідь з періодом; /ask бюджет → підтвердження; ліміт', async () => {
    const { h, ai } = await seeded();
    const { svc, hid } = h;

    let m = await h.say('/ask');
    expect(m?.text).toContain('Запитайте порадника');

    m = await h.say('Скільки витратили на таксі цього місяця?');
    expect(m?.text).toBe(
      '📅 Період: листопад 2026 (01.11.2026–30.11.2026); фільтри: категорія «Таксі»; валюта: UAH\n\n' +
        'Витрати: 1 280 грн, доходи: 0 грн, різниця: -1 280 грн.\n' +
        'До попереднього місяця (жовтень 2026): +100% (+640 грн, було 640 грн).',
    );
    expect(h.mem.llmCalls.filter((c) => c.purpose === 'advisor')).toHaveLength(3);
    expect(ai.chats.at(-1)?.tools).toBeDefined();

    m = await h.say('/ask Чому зросли витрати на кафе й ресторани?');
    expect(m?.text).toContain('фільтри: категорія «Кафе й ресторани»');
    expect(m?.text).toContain('Найбільше цього місяця — Пузата Хата: 2 450 грн.');

    m = await h.say('/ask Куди вкласти гроші — в акції?');
    expect(m?.text).toContain('Інвестиційних порад я не даю');

    // дія — лише після «Підтвердити»
    m = await h.say('/ask постав бюджет на таксі 1500');
    expect(m?.text).toContain('Ліміт бюджету «Таксі» на листопад 2026: 1 500 грн');
    expect(h.buttons(m)).toEqual(['✅ Підтвердити', 'Скасувати']);
    expect(await svc.budgets.list(hid)).toHaveLength(0);
    m = await h.click('✅ Підтвердити');
    expect(m?.text).toContain('✅ Збережено: Ліміт бюджету «Таксі» на листопад 2026: 1 500 грн');
    expect(h.buttons(m)).toEqual([]);
    const line = (await svc.budgets.overview({ householdId: hid })).categories.find(
      (l) => l.category?.name === 'Таксі',
    );
    expect(line?.limit.amount).toBe(150_000n);

    await h.say('/ask створи ціль «Ноутбук» на 60000');
    await h.click('Скасувати');
    expect(plain(h.tg.messages.at(-1)?.text ?? '')).toContain('❌ Скасовано: Ціль «Ноутбук»');
    expect((await svc.goals.overview(hid)).goals).toHaveLength(0);

    // спільний денний ліміт household вичерпано → коротке повідомлення без виклику AI
    const chats = ai.chats.length;
    h.mem.repo.recordAiCost(hid, 5);
    m = await h.say('Скільки витратили в жовтні?');
    expect(m?.text).toContain('Денний ліміт AI для household вичерпано');
    expect(ai.chats.length).toBe(chats);

    // запис витрати текстом без «?» працює як раніше
    m = await h.say('кава 65');
    expect(m?.text).toContain('65 грн');

    const file = process.env.BOT_TRANSCRIPT_FILE_P9;
    if (file) writeFileSync(file, `${h.transcript.join('\n\n')}\n`);
  });

  it('дайджести: AI-коментар зверху, місячний підсумок, без AI — лише цифри', async () => {
    const { h, ai } = await seeded();
    const { hid } = h;
    h.mem.enqueueDigest(hid, parseLocalDate('2026-11-16'));
    h.mem.enqueueMonthlyDigest(hid, '2026-10');
    await h.bot.notifier.drain();
    const texts = h.tg.messages.slice(-2).map((x) => plain(x.text));
    const weekly = texts.find((t) => t.includes('📅 Тиждень')) ?? '';
    expect(weekly).toMatch(
      /^💬 Витрати за період — 1 280 грн; найбільше пішло на «Таксі» \(1 280 грн\)\.\n\n📅 Тиждень 16\.11–22\.11/,
    );
    const monthly = texts.find((t) => t.includes('🗓')) ?? '';
    expect(monthly).toContain('🗓 Підсумок місяця: жовтень 2026 (01.10–31.10)');
    expect(monthly).toContain('Доходи: 42 000 грн\nВитрати: 1 620 грн\nРізниця: 40 380 грн');
    expect(monthly).toContain('1. 🍽️ Їжа: 980 грн (60%)');
    expect(monthly).toMatch(/^💬 /);
    expect(h.mem.llmCalls.filter((c) => c.purpose === 'digest_comment')).toHaveLength(2);
    expect(ai.chats.every((c) => c.tools === undefined)).toBe(true);
    const digestFile = process.env.BOT_DIGEST_FILE_P9;
    if (digestFile) writeFileSync(digestFile, `${weekly}\n\n────────\n\n${monthly}\n`);

    // AI вигадав число → коментар відкинуто, цифри йдуть як є
    ai.pushChat('Ви заощадили 99 999 грн!');
    h.mem.enqueueMonthlyDigest(hid, '2026-09');
    await h.bot.notifier.drain();
    expect(plain(h.tg.messages.at(-1)?.text ?? '')).toMatch(/^🗓 Підсумок місяця: вересень 2026/);
  });

  it('isQuestion', () => {
    expect(isQuestion('скільки на кафе?')).toBe(true);
    expect(isQuestion('а бюджети? 🤔')).toBe(true);
    expect(isQuestion('кава 65')).toBe(false);
    expect(isQuestion('/ask?')).toBe(false);
  });
});
