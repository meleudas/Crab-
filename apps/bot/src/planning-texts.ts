import {
  type BudgetLine,
  type MonthlyDigest,
  type MoneyDelta,
  type GoalStatus,
  type GoalView,
  type LocalDate,
  type PendingOccurrence,
  type PriceChange,
  type RecurringFrequency,
  type RecurringPayment,
  type UpcomingPayment,
  type WeeklyDigest,
  addDays,
} from '@crab/core';
import type { RecurringReminder } from './backend.js';
import * as T from './texts.js';

const FREQ: Record<RecurringFrequency, [string, string]> = {
  weekly: ['щотижня', 'тижні'],
  monthly: ['щомісяця', 'місяці'],
  yearly: ['щороку', 'роки'],
};

export function frequencyText(p: Pick<RecurringPayment, 'frequency' | 'intervalCount'>): string {
  const [every, unit] = FREQ[p.frequency];
  return p.intervalCount === 1 ? every : `раз на ${String(p.intervalCount)} ${unit}`;
}

/** «березень 2027». */
export function monthOf(date: LocalDate): string {
  return T.monthName(date.slice(0, 7)).toLowerCase();
}

const STATUS: Record<GoalStatus, string> = {
  achieved: '🎉 зібрано',
  on_track: '✅ встигаємо',
  behind: '⚠️ не встигаємо',
  overdue: '⌛ дедлайн минув',
  no_savings: '➖ заощаджень немає — прогноз неможливий',
};

export function goalLine(v: GoalView): string {
  const pct = String(Math.floor(v.progress * 100));
  const lines = [
    `🎯 ${v.goal.name}: ${T.money(v.goal.saved)} з ${T.money(v.goal.target)} (${pct}%)`,
  ];
  const parts: string[] = [STATUS[v.status]];
  if (v.forecastDate && v.status !== 'achieved') parts.push(`прогноз: ${monthOf(v.forecastDate)}`);
  if (v.goal.deadline) parts.push(`дедлайн: ${T.dateText(v.goal.deadline, '' as LocalDate)}`);
  if (v.requiredMonthly && v.status !== 'achieved' && v.status !== 'overdue')
    parts.push(`треба ${T.money(v.requiredMonthly)}/міс`);
  lines.push(`   ${parts.join(' · ')}`);
  return lines.join('\n');
}

export function reminderText(r: RecurringReminder, today: LocalDate): string {
  const what = r.type === 'income' ? 'Надходження' : 'Платіж';
  return [
    `🔔 ${what} «${r.name}» — ${T.money(r.amount)}, ${T.dateText(r.dueDate, today)}.`,
    r.type === 'income' ? 'Записати дохід?' : 'Записати витрату?',
  ].join('\n');
}

export function priceChangeText(c: PriceChange, withPayment: boolean): string {
  const up = c.current.amount > c.previous.amount;
  const pct = Math.round(
    Number(((c.current.amount - c.previous.amount) * 1000n) / c.previous.amount) / 10,
  );
  const sign = pct > 0 ? '+' : '';
  const lines = [
    `💳 «${c.merchant}» ${up ? 'подорожчала' : 'подешевшала'}: ${T.money(c.previous)} → ${T.money(c.current)} (${frequencyText({ frequency: c.period, intervalCount: 1 })}, ${sign}${String(pct)}%).`,
  ];
  lines.push(
    withPayment
      ? 'Оновити суму регулярного платежу?'
      : 'Порада: додайте її як регулярний платіж у Crab → Платежі — нагадаю в день оплати.',
  );
  return lines.join('\n');
}

export function upcomingLine(u: UpcomingPayment): string {
  return `• ${T.shortDate(u.dueDate)} ${u.payment.name} — ${T.money(u.amount)}`;
}

export function pendingLine(p: PendingOccurrence, today: LocalDate): string {
  return `• ${p.payment.name} — ${T.money(p.occurrence.amount)} (${T.dateText(p.occurrence.dueDate, today)})`;
}

function budgetLine(l: BudgetLine): string {
  const icon = l.status === 'exceeded' ? '🚨' : l.status === 'warning' ? '⚠️' : '✅';
  const committed = l.committed.amount > 0n ? ` · заплановано ще ${T.money(l.committed)}` : '';
  return `${icon} ${l.category?.name ?? 'Загальний'}: ${T.money(l.spent)} з ${T.money(l.limit)} (${String(Math.round(l.usedPct))}%)${committed}`;
}

/** Щотижневий дайджест — лише цифри (рішення фази 7, п. 5). */
export function digestText(d: WeeklyDigest, multiHousehold: boolean): string {
  const sunday = T.shortDate(addDays(d.to, -1));
  const lines = [
    `📅 Тиждень ${T.shortDate(d.from)}–${sunday}${multiHousehold ? ` (${d.household.name})` : ''}`,
  ];
  const change =
    d.expenseChangePct === null
      ? ''
      : ` (${d.expenseChangePct > 0 ? '+' : ''}${String(d.expenseChangePct)}% до минулого тижня: ${T.money(d.previousExpense)})`;
  lines.push(`Витрати: ${T.money(d.expense)}${change}`);
  if (d.income.amount > 0n) lines.push(`Доходи: ${T.money(d.income)}`);
  if (d.topCategories.length > 0)
    lines.push(
      `Найбільше: ${d.topCategories
        .map(
          (c) => `${c.icon ? `${c.icon} ` : ''}${c.name ?? 'Без категорії'} — ${T.money(c.total)}`,
        )
        .join(' · ')}`,
    );
  if (d.insight) {
    const i = d.insight;
    const name = `${i.icon ? `${i.icon} ` : ''}${i.name ?? 'Без категорії'}`;
    const pct = i.pct === null ? '' : `${i.pct > 0 ? '+' : ''}${String(i.pct)}%, `;
    lines.push(
      `${i.kind === 'category_up' ? '📈' : '📉'} ${name}: ${pct}${T.money(i.current)} проти ${T.money(i.previous)}`,
    );
  }
  if (d.budgets.length > 0) {
    lines.push('', 'Бюджети місяця:');
    for (const l of d.budgets) lines.push(budgetLine(l));
  }
  if (d.upcoming.length > 0) {
    lines.push('', 'Платежі наступного тижня:');
    for (const u of d.upcoming) lines.push(upcomingLine(u));
  }
  if (d.goals.length > 0) {
    lines.push('', 'Цілі:');
    for (const g of d.goals) lines.push(goalLine(g));
  }
  if (d.priceChanges.length > 0) {
    lines.push('', 'Зміни цін:');
    for (const c of d.priceChanges)
      lines.push(`• ${c.merchant}: ${T.money(c.previous)} → ${T.money(c.current)}`);
  }
  return lines.join('\n');
}

function deltaText(d: MoneyDelta, label: string): string | null {
  if (d.previous.amount === 0n && d.current.amount === 0n) return null;
  if (d.deltaPct === null) return `${label}: було ${T.money(d.previous)}`;
  const pct = Math.round(d.deltaPct);
  return `${label}: ${pct > 0 ? '+' : ''}${String(pct)}% (було ${T.money(d.previous)})`;
}

/** Фаза 9: підсумок щойно завершеного бюджетного місяця (цифри; AI-коментар — окремо, зверху). */
export function monthlyDigestText(d: MonthlyDigest, multiHousehold: boolean): string {
  const last = addDays(d.month.end, -1);
  const lines = [
    `🗓 Підсумок місяця: ${T.monthName(d.month.key).toLowerCase()} (${T.shortDate(d.month.start)}–${T.shortDate(last)})${multiHousehold ? ` · ${d.household.name}` : ''}`,
    `Доходи: ${T.money(d.income)}`,
    `Витрати: ${T.money(d.expense)}`,
    `Різниця: ${T.money(d.net)}`,
  ];
  const cmp = [
    deltaText(d.vsPrevious.expense, 'Витрати до попереднього місяця'),
    deltaText(d.vsYearAgo.expense, 'Витрати до того ж місяця торік'),
  ].filter((x): x is string => x !== null);
  lines.push(...cmp);
  if (d.topCategories.length > 0) {
    lines.push('', 'Найбільше:');
    d.topCategories.forEach((c, i) => {
      lines.push(
        `${String(i + 1)}. ${c.icon ? `${c.icon} ` : ''}${c.name ?? 'Без категорії'}: ${T.money(c.total)} (${String(Math.round(c.share * 100))}%)`,
      );
    });
  }
  if (d.merchants.length > 0)
    lines.push(
      `Продавці: ${d.merchants.map((m) => `${m.merchant} — ${T.money(m.total)}`).join(' · ')}`,
    );
  if (d.budgets.length > 0) {
    lines.push('', 'Бюджети:');
    for (const l of d.budgets) lines.push(budgetLine(l));
  }
  if (d.goals.length > 0) {
    lines.push('', 'Цілі:');
    for (const g of d.goals) lines.push(goalLine(g));
  }
  if (d.netWorth) lines.push('', `Капітал на кінець місяця: ${T.money(d.netWorth)}`);
  return lines.join('\n');
}

/** AI-коментар над цифрами (рішення фази 9, п. 4); null — лише цифри. */
export function withComment(text: string, comment: string | null): string {
  return comment ? `💬 ${comment}\n\n${text}` : text;
}
