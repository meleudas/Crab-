import type { InjectionLog } from '@crab/ai';

/** Пише спрацювання евристики injection у лог бота (sample уже з маскою PII). */
export function onAiInjection(log: {
  error(message: string, error: unknown): void;
}): (event: InjectionLog) => void {
  return (event) => {
    log.error(`ai_injection ${event.surface} ${event.tags.join(',')}: ${event.sample}`, null);
  };
}
