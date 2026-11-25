/** Класифікація деструктивних дій і сервіс підтвердження через пошту. */

/** Якщо в обʼєкта немає назви — користувач має ввести це слово (режим без пошти). */
export const DESTRUCTIVE_FALLBACK_PHRASE = 'видалити';

/** Фраза для підтвердження: trim(назва) або запасне слово. */
export function destructiveConfirmPhrase(name: string | null | undefined): string {
  const trimmed = name?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : DESTRUCTIVE_FALLBACK_PHRASE;
}

export const DESTRUCTIVE_ACTIONS = [
  'delete_household',
  'archive_account',
  'delete_transactions_bulk',
  'remove_member',
  'delete_goal',
  'delete_all_receipts',
] as const;

export type DestructiveAction = (typeof DESTRUCTIVE_ACTIONS)[number];

export function isDestructiveAction(value: string): value is DestructiveAction {
  return (DESTRUCTIVE_ACTIONS as readonly string[]).includes(value);
}

/** Одноразове підтвердження (код з листа або токен з посилання). */
export interface DestructiveCredentials {
  readonly id: string;
  readonly code?: string;
  readonly linkToken?: string;
}

export interface DestructiveCounts {
  readonly transactions: number;
  readonly transfers: number;
  readonly members: number;
  readonly contributions: number;
  readonly receipts: number;
}

export interface DestructivePreview {
  readonly action: DestructiveAction;
  readonly householdId: string;
  readonly householdName: string;
  readonly targetIds: readonly string[];
  readonly targetName: string | null;
  readonly emailMasked: string;
  readonly requiresEmail: boolean;
  /** Критична дія, пошта вимкнена: треба ввести confirmPhrase. */
  readonly requiresTypedConfirm: boolean;
  /** Точна фраза для введення (або null, якщо введення не потрібне). */
  readonly confirmPhrase: string | null;
  readonly lastMember: boolean;
  readonly counts: DestructiveCounts;
}

export interface DestructiveChallenge {
  readonly id: string;
  readonly expiresAt: string;
  readonly resendAfter: string;
  readonly preview: DestructivePreview;
}

export interface ConfirmMailboxEntry {
  readonly toMasked: string;
  readonly code: string;
  readonly linkToken: string;
  readonly confirmationId: string;
  readonly preview: DestructivePreview;
}

export interface DestructiveExecuteResult {
  readonly ok: boolean;
  readonly action: DestructiveAction;
  readonly deleted?: number;
  readonly householdDeleted?: boolean;
  readonly storagePaths?: readonly string[];
}

export function createDestructiveService(repo: {
  getDestructiveChallenge(confirmationId: string): Promise<{
    expiresAt: string;
    preview: DestructivePreview;
  }>;
  previewDestructive(input: {
    action: DestructiveAction;
    householdId: string;
    targets: readonly string[];
  }): Promise<DestructivePreview>;
  requestDestructive(input: {
    action: DestructiveAction;
    householdId: string;
    targets: readonly string[];
  }): Promise<DestructiveChallenge>;
  executeDestructive(
    confirmationId: string,
    creds: { code?: string; linkToken?: string },
  ): Promise<DestructiveExecuteResult>;
  executeDestructiveDirect(input: {
    action: DestructiveAction;
    householdId: string;
    targets: readonly string[];
    confirmText?: string;
  }): Promise<DestructiveExecuteResult>;
}) {
  return {
    getChallenge: (id: string) => Promise.resolve().then(() => repo.getDestructiveChallenge(id)),
    preview: (input: Parameters<typeof repo.previewDestructive>[0]) =>
      Promise.resolve().then(() => repo.previewDestructive(input)),
    request: (input: Parameters<typeof repo.requestDestructive>[0]) =>
      Promise.resolve().then(() => repo.requestDestructive(input)),
    execute: (id: string, creds: { code?: string; linkToken?: string }) =>
      Promise.resolve().then(() => repo.executeDestructive(id, creds)),
    /** Дії без листа: порожній обʼєкт, або введення confirmPhrase (режим без пошти). */
    executeDirect: (input: Parameters<typeof repo.executeDestructiveDirect>[0]) =>
      Promise.resolve().then(() => repo.executeDestructiveDirect(input)),
  };
}

export type DestructiveService = ReturnType<typeof createDestructiveService>;
