// Фаза 10 (рішення 70): глибока перевірка здоровʼя для uptime-моніторингу.
// `GET …/healthz` — живий процес (200 «ok»); `GET …/healthz?deep=1` — БД, черга задач, свіжість
// бекапу, cron. HTTP 503 лише для справжньої біди (БД недоступна, черга стоїть, бекап протух),
// попередження (немає бекапу ще жодного разу, AI вимкнено) — 200 зі статусом «degraded».
import type { OpsHealth } from './backend.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface HealthCheck {
  readonly status: CheckStatus;
  readonly detail: string;
}

export interface HealthReport {
  readonly status: 'ok' | 'degraded' | 'fail';
  readonly checks: Readonly<Record<string, HealthCheck>>;
  readonly at: string;
  readonly release?: string;
}

/** Cron-задачі, без яких сповіщення, дайджести й прибирання тихо зупиняться. */
export const REQUIRED_CRON = [
  'kick-notifier',
  'weekly-digests',
  'monthly-digests',
  'purge-jobs',
  'purge-ops',
] as const;

export interface HealthOptions {
  /** Бекап старший — fail (нічний запуск + запас). */
  readonly backupMaxAgeHours?: number;
  /** Задача чекає довше — fail (кожну хвилину її мав забрати kick-notifier). */
  readonly queueStuckSec?: number;
  readonly aiConfigured?: boolean;
  readonly release?: string;
  readonly now?: () => Date;
}

export function evaluateHealth(
  facts: OpsHealth | Error,
  options: HealthOptions = {},
): HealthReport {
  const at = (options.now ?? (() => new Date()))().toISOString();
  const extra = options.release ? { release: options.release } : {};
  if (facts instanceof Error) {
    return {
      status: 'fail',
      checks: { db: { status: 'fail', detail: 'БД недоступна' } },
      at,
      ...extra,
    };
  }
  const checks: Record<string, HealthCheck> = { db: { status: 'ok', detail: 'відповідає' } };
  const j = facts.jobs;
  const stuck = options.queueStuckSec ?? 1800;
  checks.queue =
    j.stale_running > 0 || (j.overdue > 0 && j.oldest_overdue_sec > stuck)
      ? {
          status: 'fail',
          detail: `черга стоїть: прострочено ${String(j.overdue)}, зависло ${String(j.stale_running)}`,
        }
      : j.overdue > 0 || j.failed_24h > 0
        ? {
            status: 'warn',
            detail: `прострочено ${String(j.overdue)}, невдалих за добу ${String(j.failed_24h)}`,
          }
        : { status: 'ok', detail: `у черзі ${String(j.pending)}` };
  const maxAge = options.backupMaxAgeHours ?? 36;
  const b = facts.last_backup;
  checks.backup = !b
    ? { status: 'warn', detail: 'ще не було жодного бекапу' }
    : b.age_hours > maxAge
      ? { status: 'fail', detail: `останній бекап ${String(b.age_hours)} год тому` }
      : { status: 'ok', detail: `останній бекап ${String(b.age_hours)} год тому` };
  if (facts.cron === null) checks.cron = { status: 'warn', detail: 'pg_cron недоступний' };
  else {
    const missing = REQUIRED_CRON.filter(
      (name) => !facts.cron?.some((c) => c.name === name && c.active),
    );
    checks.cron =
      missing.length > 0
        ? { status: 'warn', detail: `немає або вимкнено: ${missing.join(', ')}` }
        : { status: 'ok', detail: `${String(facts.cron.length)} задач` };
  }
  if (options.aiConfigured !== undefined)
    checks.ai = options.aiConfigured
      ? { status: 'ok', detail: 'ключ OpenRouter задано' }
      : { status: 'warn', detail: 'OPENROUTER_API_KEY не задано — AI вимкнено' };
  const statuses = Object.values(checks).map((c) => c.status);
  return {
    status: statuses.includes('fail') ? 'fail' : statuses.includes('warn') ? 'degraded' : 'ok',
    checks,
    at,
    ...extra,
  };
}

export function healthResponse(
  report: HealthReport,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(report), {
    status: report.status === 'fail' ? 503 : 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}
