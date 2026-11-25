// Фаза 10 (рішення 69): маскування персональних даних у логах AI, журналі llm_calls і подіях Sentry.
// Суми й назви (люди, магазини, категорії) не повинні потрапляти в логи. Чиста функція — без I/O,
// тож однаково працює в Node, Deno (Edge Functions) і браузері.

export const MASK_AMOUNT = '‹сума›';
export const MASK_NAME = '‹назва›';
export const MASK_SECRET = '‹секрет›';
export const MASK_HIDDEN = '‹приховано›';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Поля з вільним текстом користувача або сумами — значення ховаємо повністю. */
const PERSONAL_KEY =
  /^(text|question|answer|content|merchant|merchants|name|display_?name|note|notes|email|username|first_?name|last_?name|phone|title|transcript|caption|body|payload|summary|items|amount|amounts|spent|limit|balance|total)$|_minor$|_usd$|^amount/i;
/** Секрети — ніколи. */
const SECRET_KEY =
  /authorization|api[_-]?key|apikey|token|secret|password|passphrase|cookie|dsn|jwt/i;
/** Службові поля, які лишаємо як є (ідентифікатори, коди, метрики). */
const SAFE_KEY =
  /^(correlation_id|request_id|update_id|job_id|household_id|user_id|kind|purpose|status|code|attempt|attempts|latency_ms|duration_ms|level|event|model|provider|bucket|route|method|path|component|release|environment|retry_after_sec|error_kind|http_status)$/i;

/**
 * Маскує в довільному тексті: токени й ключі, email, телефони, назви в лапках, слова з великої
 * літери кирилицею (імена, магазини), суми й інші числа. UUID лишаються (потрібні для розслідування).
 */
export function scrubText(input: string): string {
  const keep: string[] = [];
  const hold = (s: string) => {
    keep.push(s);
    // індекс літерами (a–j), щоб маска чисел не зачепила заглушку
    const tag = String(keep.length - 1).replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)));
    return `\uE000${tag}\uE001`;
  };
  let s = input.replace(UUID, hold);
  s = s
    .replace(/eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g, MASK_SECRET)
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, `$1 ${MASK_SECRET}`)
    .replace(/\bsk-[\w-]{8,}/g, MASK_SECRET)
    .replace(/\b\d{6,12}:[\w-]{30,}\b/g, MASK_SECRET)
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/g, (m) => m.replace(/\/\/[^@]+@/, `//${MASK_SECRET}@`))
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '‹email›')
    .replace(/\+?\d[\d ()-]{8,}\d/g, (m) => (m.replace(/\D/g, '').length >= 10 ? '‹телефон›' : m))
    .replace(/«[^»]{1,200}»/g, `«${MASK_NAME}»`)
    .replace(/"[^"\n]{1,200}"/g, `"${MASK_NAME}"`)
    .replace(/(^|[^\p{L}])\p{Lu}[\p{Ll}\p{Lu}ʼ'’-]+/gu, (m, pre: string) =>
      /[А-ЯҐЄІЇ]/.test(m) ? `${pre}${MASK_NAME}` : m,
    )
    .replace(
      /[-+−]?\d(?:\d|[ \u00a0\u202f](?=\d))*(?:[.,]\d+)?(?:\s?(?:(?:грн|uah|usd|eur|pln|к|тис)(?!\p{L})\.?|₴|\$|€|%))?/giu,
      MASK_AMOUNT,
    );
  return s.replace(/\uE000([a-j]+)\uE001/g, (_, tag: string) => {
    const i = Number(tag.replace(/[a-j]/g, (c) => String(c.charCodeAt(0) - 97)));
    return keep[i] ?? '';
  });
}

/**
 * Глибоке маскування структури (поля логу, extra в Sentry): секрети й персональні поля — повністю,
 * службові — як є, решта рядків — через `scrubText`. Помилки → { name, message } без стеку з даними.
 */
export function scrubValue(value: unknown, key = '', depth = 0): unknown {
  if (key && SECRET_KEY.test(key)) return MASK_SECRET;
  if (key && SAFE_KEY.test(key)) return typeof value === 'string' ? value.slice(0, 200) : value;
  if (key && PERSONAL_KEY.test(key) && value !== null && value !== undefined) return MASK_HIDDEN;
  if (depth > 5) return '…';
  if (typeof value === 'string') return scrubText(value.slice(0, 2000));
  if (typeof value === 'number' || typeof value === 'bigint') return MASK_AMOUNT;
  if (value instanceof Error)
    return { name: value.name, message: scrubText(value.message.slice(0, 2000)) };
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrubValue(v, '', depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 50))
      out[k] = scrubValue(v, k, depth + 1);
    return out;
  }
  return value;
}
