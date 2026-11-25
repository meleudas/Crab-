import { describe, expect, it } from 'vitest';
import {
  MASK_AMOUNT,
  MASK_HIDDEN,
  MASK_NAME,
  MASK_SECRET,
  scrubText,
  scrubValue,
} from './scrub.js';

describe('фаза 10: маскування персональних даних у логах', () => {
  it('суми, назви в лапках і кириличні імена/магазини', () => {
    expect(scrubText('ungrounded: 1 280 грн, 99 999,50')).toBe(
      `ungrounded: ${MASK_AMOUNT}, ${MASK_AMOUNT}`,
    );
    expect(scrubText('бюджет «Таксі» перевищено: 1\u00a0500\u00a0грн')).toBe(
      `бюджет «${MASK_NAME}» перевищено: ${MASK_AMOUNT}`,
    );
    expect(scrubText('вчора в АТБ лишив 430, Максим')).toBe(
      `вчора в ${MASK_NAME} лишив ${MASK_AMOUNT}, ${MASK_NAME}`,
    );
    expect(scrubText('OpenAI 400: "Сільпо продукти 1250"')).toBe(
      `OpenAI ${MASK_AMOUNT}: "${MASK_NAME}"`,
    );
    // пробіл після числа і слова на «к…» не зʼїдаються; «5к», «300 тис.» — так
    expect(scrubText('port 1 is blocked, 2 кави, 5к і 300 тис. грн')).toBe(
      `port ${MASK_AMOUNT} is blocked, ${MASK_AMOUNT} кави, ${MASK_AMOUNT} і ${MASK_AMOUNT} грн`,
    );
  });

  it('секрети, email, телефони; UUID і технічні слова лишаються', () => {
    const id = '0b6c3c2e-9a51-4c1e-8f0e-2f9b5f2d7a10';
    expect(
      scrubText(
        `household ${id} TypeError Bearer abc.def-ghi sk-proj-abcdefghij 123456789:AAAbbbcccdddeeefffggghhhiiijjjkkklll a@b.ua +380 67 123 45 67`,
      ),
    ).toBe(
      `household ${id} TypeError Bearer ${MASK_SECRET} ${MASK_SECRET} ${MASK_SECRET} ‹email› ‹телефон›`,
    );
    expect(scrubText('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abcdefghijk')).toBe(MASK_SECRET);
  });

  it('структура: секрети й особисті поля повністю, службові — як є', () => {
    const err = new Error('Бюджет «Кафе» 2 450 грн');
    expect(
      scrubValue({
        correlation_id: 'tg:42',
        update_id: 42,
        merchant: 'Сільпо',
        amount_minor: 125000,
        authorization: 'Bearer x',
        nested: { question: 'скільки на кафе?', note: 'x', count: 3, ok: true },
        error: err,
      }),
    ).toEqual({
      correlation_id: 'tg:42',
      update_id: 42,
      merchant: MASK_HIDDEN,
      amount_minor: MASK_HIDDEN,
      authorization: MASK_SECRET,
      nested: { question: MASK_HIDDEN, note: MASK_HIDDEN, count: MASK_AMOUNT, ok: true },
      error: { name: 'Error', message: `${MASK_NAME} «${MASK_NAME}» ${MASK_AMOUNT}` },
    });
  });
});
