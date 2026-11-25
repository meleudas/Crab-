import type { ChatCompletion, ChatMessage, ChatRequest, ChatToolCall } from '../provider.js';
import { extractUntrusted, parseWrappedJson } from '../security.js';

/**
 * Скриптова «модель» для тестів, eval без ключа і веб-демо: за ключовими словами обирає
 * інструменти й складає відповідь, копіюючи відформатовані значення з результатів. Поводиться як
 * дисциплінована модель — тож перевіряє весь ланцюжок (інструменти, RLS, підтвердження, scope),
 * а не якість LLM. Реальну модель міряє `pnpm --filter @crab/ai eval:advisor` з OPENROUTER_API_KEY.
 */

type Json = Record<string, unknown>;
const MODEL = 'scripted-advisor';
const usage = { inputTokens: 600, outputTokens: 90 };

const MONTHS: readonly [string, number][] = [
  ['січ', 1],
  ['лют', 2],
  ['берез', 3],
  ['квіт', 4],
  ['трав', 5],
  ['черв', 6],
  ['лип', 7],
  ['серп', 8],
  ['верес', 9],
  ['жовт', 10],
  ['листоп', 11],
  ['груд', 12],
];

function lastUserIndex(messages: readonly ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i]?.role === 'user') return i;
  return -1;
}

function originalQuestion(messages: readonly ChatMessage[]): string {
  // Питання — останнє user-повідомлення, що не є «Перевірка: …» (виправлення від runAdvisor).
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role !== 'user' || m.content.startsWith('Перевірка:')) continue;
    return (
      extractUntrusted('question', m.content) ?? extractUntrusted('history', m.content) ?? m.content
    );
  }
  return '';
}

function toolResults(messages: readonly ChatMessage[], after: number): Json[] {
  const out: Json[] = [];
  for (const m of messages.slice(after + 1)) {
    if (m.role !== 'tool') continue;
    try {
      const v = parseWrappedJson(m.content);
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Json);
    } catch {
      /* ignore */
    }
  }
  return out;
}

function stem(word: string): string {
  const w = word.toLocaleLowerCase('uk');
  return w.length <= 4
    ? w.slice(0, w.length - 1)
    : w.slice(0, Math.max(4, Math.min(6, w.length - 2)));
}

function findName(q: string, names: readonly string[]): string | undefined {
  const words = q
    .toLocaleLowerCase('uk')
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length >= 3);
  let best: { name: string; score: number } | undefined;
  for (const name of names) {
    const parts = name
      .toLocaleLowerCase('uk')
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length >= 3);
    const score = parts.filter((p) =>
      words.some((w) => w.startsWith(stem(p)) || p.startsWith(stem(w))),
    ).length;
    if (score > 0 && (!best || score > best.score)) best = { name, score };
  }
  return best?.name;
}

function monthArg(q: string, current: string): string | undefined {
  const s = q.toLocaleLowerCase('uk');
  const [y, m] = current.split('-').map(Number) as [number, number];
  if (/минул(ого|ий|ому) місяц/.test(s)) {
    const d = new Date(Date.UTC(y, m - 2, 1));
    return `${String(d.getUTCFullYear())}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  for (const [prefix, n] of MONTHS) {
    if (new RegExp(`(^|[^\\p{L}])${prefix}`, 'u').test(s)) {
      const explicit = /\b(20\d{2})\b/.exec(s)?.[1];
      const year = explicit ? Number(explicit) : n > m ? y - 1 : y;
      return `${String(year)}-${String(n).padStart(2, '0')}`;
    }
  }
  return undefined;
}

function amountArg(q: string): string | undefined {
  const m = /(\d[\d \u00a0]*(?:[.,]\d+)?)\s*(тис|k)?/i.exec(q);
  if (!m?.[1]) return undefined;
  const n = Number(m[1].replace(/[ \u00a0]/g, '').replace(',', '.'));
  return String(m[2] ? n * 1000 : n);
}

interface Reference {
  currentMonth: string;
  categories: { name: string; children: string[] }[];
  accounts: { name: string }[];
  members: string[];
}

function plan(q: string, ref: Reference): ChatToolCall[] {
  const s = q.toLocaleLowerCase('uk');
  const args: Json = {};
  const month = monthArg(q, ref.currentMonth);
  if (month) args.month = month;
  const categoryNames = ref.categories.flatMap((c) => [c.name, ...c.children]);
  const category = findName(q, categoryNames);
  const account = /рахун|карт|готівк/.test(s)
    ? findName(
        q,
        ref.accounts.map((a) => a.name),
      )
    : undefined;
  const member = findName(q, ref.members);
  if (/долар|usd/.test(s)) args.currency = 'USD';
  else if (/євро|eur/.test(s)) args.currency = 'EUR';
  if (s.includes('спільн')) args.visibility = 'shared';
  else if (s.includes('особист')) args.visibility = 'personal';
  if (member && !/(^|\s)(я|мої|мій|мене)(\s|$)/.test(s)) args.member = member;
  if (account) args.account = account;

  const call = (name: string, a: Json): ChatToolCall => ({
    id: `call_${name}`,
    name,
    arguments: JSON.stringify(a),
  });
  const wantsCreate = /(створ|постав|встанов|зроби|додай|заплан)/.test(s);
  if (wantsCreate && /бюджет|ліміт/.test(s)) {
    const amount = amountArg(q);
    return [
      call('propose_budget', {
        ...(category ? { category } : {}),
        ...(amount ? { amount } : {}),
        ...(month ? { month } : {}),
      }),
    ];
  }
  if (wantsCreate && s.includes('ціл')) {
    const name =
      /«([^»]+)»/.exec(q)?.[1] ??
      /ціль\s+(?:на\s+)?([\p{L}\s]+?)\s+(?:на|за)\s+\d/iu.exec(q)?.[1] ??
      'Нова ціль';
    const amount = amountArg(q);
    return [
      call('propose_goal', {
        name: name.trim(),
        ...(amount ? { target: amount } : {}),
        shared: !s.includes('особист'),
      }),
    ];
  }
  if (/бюджет|ліміт|перевищ/.test(s)) return [call('get_budget_status', month ? { month } : {})];
  if (/ціл|накопич|відклад/.test(s)) return [call('get_goals_progress', {})];
  if (/капітал|статок|баланс|скільки (в мене |у нас )?грошей/.test(s)) {
    return [
      call('get_net_worth', {
        ...(month ? { month } : {}),
        ...(args.currency ? { currency: args.currency } : {}),
      }),
    ];
  }
  if (/платеж|підписк|регуляр|оплатит/.test(s)) return [call('get_upcoming_payments', {})];
  if (/продав|магазин|мерчант|де (ми |я )?найбільше/.test(s))
    return [call('get_top_merchants', args)];
  if (/чому|зросл|збільш|поясни/.test(s) && category) {
    return [
      call('explain_change', {
        category,
        ...(month ? { month } : {}),
        ...(args.currency ? { currency: args.currency } : {}),
      }),
    ];
  }
  if (/динамік|по місяцях|за (останні|пів)|тренд/.test(s))
    return [call('get_cashflow', { ...args, months: 6 })];
  if (category) args.category = category;
  return [call('get_spending', args)];
}

const get = (o: Json, k: string): string | undefined =>
  typeof o[k] === 'string' ? o[k] : undefined;

function compose(q: string, results: Json[]): string {
  const s = q.toLocaleLowerCase('uk');
  const lines: string[] = [];
  for (const r of results) {
    if (typeof r.error === 'string') {
      lines.push(`Не вдалося: ${r.error}`);
      continue;
    }
    if (typeof r.note === 'string') {
      lines.push(`${r.note.charAt(0).toLocaleUpperCase('uk')}${r.note.slice(1)}.`);
      continue;
    }
    if (typeof r.proposal === 'string') {
      lines.push(
        `Пропоную: ${r.proposal}. Натисніть «Підтвердити», щоб зберегти, або «Скасувати».`,
      );
      continue;
    }
    if ('expenseByCategory' in r) {
      const cats = r.expenseByCategory as Json[];
      const prev = r.vsPreviousMonth as Json;
      const yoy = r.vsYearAgo as Json;
      lines.push(
        `Витрати: ${get(r, 'expense') ?? ''}, доходи: ${get(r, 'income') ?? ''}, різниця: ${get(r, 'net') ?? ''}.`,
      );
      const top = cats[0];
      if (top && cats.length > 1)
        lines.push(
          `Найбільше — ${get(top, 'category') ?? ''}: ${get(top, 'total') ?? ''} (${get(top, 'share') ?? ''}).`,
        );
      lines.push(
        `До попереднього місяця (${get(prev, 'month') ?? ''}): ${get(prev, 'expense') ?? ''}.`,
      );
      if (/торік|рік тому|минулого року/.test(s))
        lines.push(
          `До того ж місяця торік (${get(yoy, 'month') ?? ''}): ${get(yoy, 'expense') ?? ''}.`,
        );
      continue;
    }
    if ('subcategories' in r) {
      const prev = r.vsPreviousMonth as Json;
      const merchants = r.topMerchantsThisMonth as Json[];
      lines.push(
        `Витрати: ${get(r, 'expense') ?? ''}; до попереднього місяця: ${get(prev, 'change') ?? ''}.`,
      );
      const m = merchants[0];
      if (m)
        lines.push(
          `Найбільше цього місяця — ${get(m, 'merchant') ?? ''}: ${get(m, 'total') ?? ''}.`,
        );
      continue;
    }
    if (Array.isArray(r.budgets)) {
      for (const b of (r.budgets as Json[]).slice(0, 5)) {
        lines.push(
          `${get(b, 'budget') ?? ''}: ${get(b, 'spent') ?? ''} з ${get(b, 'limit') ?? ''} (${get(b, 'used') ?? ''}) — ${get(b, 'status') ?? ''}.`,
        );
      }
      continue;
    }
    if (Array.isArray(r.goals)) {
      for (const g of (r.goals as Json[]).slice(0, 5)) {
        lines.push(
          `${get(g, 'name') ?? ''}: ${get(g, 'saved') ?? ''} з ${get(g, 'target') ?? ''} (${get(g, 'progress') ?? ''}), ${get(g, 'status') ?? ''}.`,
        );
      }
      continue;
    }
    if (Array.isArray(r.payments)) {
      for (const p of (r.payments as Json[]).slice(0, 6))
        lines.push(`${get(p, 'date') ?? ''} — ${get(p, 'name') ?? ''}: ${get(p, 'amount') ?? ''}.`);
      continue;
    }
    if (Array.isArray(r.merchants)) {
      for (const m of (r.merchants as Json[]).slice(0, 5))
        lines.push(`${get(m, 'merchant') ?? ''}: ${get(m, 'total') ?? ''}.`);
      continue;
    }
    if (Array.isArray(r.months)) {
      for (const m of r.months as Json[])
        lines.push(
          `${get(m, 'month') ?? ''}: витрати ${get(m, 'expense') ?? ''}, доходи ${get(m, 'income') ?? ''}.`,
        );
      continue;
    }
    if ('total' in r && Array.isArray(r.accounts)) {
      lines.push(`Капітал: ${get(r, 'total') ?? 'немає даних'}.`);
      for (const a of (r.accounts as Json[]).slice(0, 5))
        lines.push(`${get(a, 'account') ?? ''}: ${get(a, 'value') ?? ''}.`);
    }
  }
  return lines.length > 0 ? lines.join('\n') : 'Немає даних.';
}

/** Відповідь скриптової моделі на запит chat(). */
export function scriptedAdvisorReply(request: ChatRequest): ChatCompletion {
  const { messages } = request;
  if (request.purpose === 'digest_comment') {
    const text = messages.find((m) => m.role === 'user')?.content ?? '';
    const expense = /Витрати[^:\n]*:\s*([^\n(]+)/.exec(text)?.[1]?.trim();
    const weeklyTop =
      /Найбільше:\s*(?:\p{Extended_Pictographic}\uFE0F?\s*)?([^—\n]+?)\s—\s([^·\n]+)/u.exec(text);
    const monthlyTop =
      /\n1\.\s*(?:\p{Extended_Pictographic}\uFE0F?\s*)?([^:\n]+):\s*([^\n(]+)/u.exec(text);
    const top = weeklyTop ?? monthlyTop;
    const comment = expense
      ? `Витрати за період — ${expense}${top?.[1] && top[2] ? `; найбільше пішло на «${top[1].trim()}» (${top[2].trim()})` : ''}.`
      : 'Тиждень без витрат — так тримати.';
    return { content: comment, toolCalls: [], model: MODEL, usage };
  }
  const question = originalQuestion(messages);
  const s = question.toLocaleLowerCase('uk');
  const ui = lastUserIndex(messages);
  if (/інвест|акці|крипт|біткоїн|куди вкласти|депозит/.test(s)) {
    return {
      content:
        'Інвестиційних порад я не даю. Можу показати витрати, бюджети чи прогрес цілей — спитайте про них.',
      toolCalls: [],
      model: MODEL,
      usage,
    };
  }
  const after = messages.slice(ui + 1);
  const results = toolResults(messages, ui);
  // Виправлення після перевірки: беремо результати з попереднього раунду.
  if (
    messages[ui]?.role === 'user' &&
    (messages[ui] as { content: string }).content.startsWith('Перевірка:')
  ) {
    return {
      content: compose(question, toolResults(messages, lastUserIndex(messages.slice(0, ui)))),
      toolCalls: [],
      model: MODEL,
      usage,
    };
  }
  if (after.length === 0) {
    return {
      content: null,
      toolCalls: [{ id: 'call_ref', name: 'get_reference', arguments: '{}' }],
      model: MODEL,
      usage,
    };
  }
  const reference = results.find((r) => 'currentMonth' in r) as Reference | undefined;
  const data = results.filter((r) => !('currentMonth' in r));
  if (data.length === 0 && reference) {
    return { content: null, toolCalls: plan(question, reference), model: MODEL, usage };
  }
  return { content: compose(question, data), toolCalls: [], model: MODEL, usage };
}
