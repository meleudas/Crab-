import type { CurrencyCode, LocalDate, TransactionType } from '@crab/core';

export type DraftKind = 'transaction' | 'transfer' | 'receipt' | 'goal';
export type DraftStatus = 'pending' | 'saved' | 'cancelled';
/** Що бот чекає наступним текстовим повідомленням. */
export type DraftAwaiting = 'amount' | 'date' | 'rate' | 'note';

/** Стан чернетки (JSON у bot_drafts.payload). Суми — десяткові рядки у валюті рахунку. */
export interface DraftPayload {
  type: TransactionType;
  amount: string | null;
  /** Неоднозначна сума «1,250» → два варіанти, поки користувач не вибере. */
  amountOptions: string[] | null;
  amountInput: string | null;
  /** Валюта, явно вказана в тексті (перевіряємо проти валюти рахунку). */
  currency: CurrencyCode | null;
  accountId: string | null;
  categoryId: string | null;
  fromAccountId: string | null;
  toAccountId: string | null;
  /** Явна дата; null — момент повідомлення (occurredAt). */
  localDate: LocalDate | null;
  occurredAt: string;
  note: string | null;
  raw: string;
  /** Ручний курс після запиту бота: транзакція — база за 1 валюти рахунку; переказ — to за 1 from. */
  fxRate: string | null;
  /** Як розпізнано запис (фаза 5). Чернетки фази 4 цього поля не мають. */
  ai?: DraftAi;
  /** Чек (фаза 6): стан картки поверх рядка receipts. */
  receipt?: DraftReceipt;
  /** Внесок у ціль (фаза 7): бот чекає суму. */
  goal?: DraftGoal;
}

export interface DraftGoal {
  readonly goalId: string;
  readonly name: string;
}

/**
 * Картка чека: позиції й категорії живуть у receipt_items, тут — лише правки користувача
 * до «Зберегти» (категорії позицій, сума, дата) і попередження.
 */
export interface DraftReceipt {
  readonly receiptId: string;
  /** Позиція (position) → вибрана категорія (null — без категорії). */
  readonly edits: Readonly<Record<string, string | null>>;
  /** Виправлена сума чека в мінімальних одиницях (рядок bigint) або null. */
  readonly total: string | null;
  /** Виправлена дата або null. */
  readonly date: LocalDate | null;
  readonly callIds: readonly string[];
  /** Схожі збережені чеки (попередження, не блок). */
  readonly similar: readonly {
    readonly merchant: string | null;
    readonly total: string | null;
    readonly date: LocalDate | null;
    readonly match: 'image' | 'details';
  }[];
}

/** Метадані розпізнавання: для картки, навчання категорій і журналу llm_calls. */
export interface DraftAi {
  readonly parser: 'ai' | 'rules';
  /** 0..1; null — без AI. */
  readonly confidence: number | null;
  readonly merchant: string | null;
  /** Категорія, яку запропонував бот (правило / AI / словник), — щоб помітити виправлення. */
  readonly suggestedCategoryId: string | null;
  readonly categorySource: 'rule' | 'ai' | 'keywords' | null;
  readonly ruleId: string | null;
  /** Поля «перевірте» (сума словами, AI і текст розійшлись). */
  readonly review: readonly string[];
  /** Чому без AI (no_provider, provider_error…); null — AI спрацював. */
  readonly fallback: string | null;
  /** Голосове: розпізнаний текст. */
  readonly transcript: string | null;
  /** id рядків llm_calls (розбір і розпізнавання голосу). */
  readonly callIds: readonly string[];
  /** Користувач щось змінив у картці. */
  readonly edited: boolean;
}

export interface Draft {
  readonly id: string;
  readonly householdId: string;
  readonly chatId: number;
  readonly messageId: number | null;
  readonly kind: DraftKind;
  readonly payload: DraftPayload;
  readonly status: DraftStatus;
  readonly awaiting: DraftAwaiting | null;
  readonly resultId: string | null;
}

export interface NewDraft {
  householdId: string;
  chatId: number;
  kind: DraftKind;
  payload: DraftPayload;
}

export interface DraftPatch {
  messageId?: number;
  payload?: DraftPayload;
  status?: DraftStatus;
  awaiting?: DraftAwaiting | null;
  resultId?: string | null;
}

/** Сховище чернеток поточного користувача (у Supabase — bot_drafts під RLS). */
export interface DraftStore {
  create(input: NewDraft): Promise<Draft>;
  get(id: string): Promise<Draft | null>;
  update(id: string, patch: DraftPatch): Promise<Draft>;
  /** Остання незавершена чернетка в чаті, що чекає текстової відповіді. */
  findAwaiting(chatId: number): Promise<Draft | null>;
  /** Скасувати всі незавершені чернетки чату (/cancel). Повертає скасовані. */
  cancelPending(chatId: number): Promise<Draft[]>;
}

export function createMemoryDraftStore(): DraftStore & { readonly all: Draft[] } {
  const all: Draft[] = [];
  let seq = 0;
  const find = (id: string) => {
    const d = all.find((x) => x.id === id);
    if (!d) throw new Error(`draft ${id} not found`);
    return d;
  };
  return {
    all,
    create(input) {
      const d: Draft = {
        id: String(++seq),
        householdId: input.householdId,
        chatId: input.chatId,
        messageId: null,
        kind: input.kind,
        payload: structuredClone(input.payload),
        status: 'pending',
        awaiting: null,
        resultId: null,
      };
      all.push(d);
      return Promise.resolve(d);
    },
    get: (id) => Promise.resolve(all.find((x) => x.id === id) ?? null),
    update(id, patch) {
      const d = find(id);
      const next: Draft = {
        ...d,
        ...(patch.messageId !== undefined ? { messageId: patch.messageId } : {}),
        ...(patch.payload !== undefined ? { payload: structuredClone(patch.payload) } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.awaiting !== undefined ? { awaiting: patch.awaiting } : {}),
        ...(patch.resultId !== undefined ? { resultId: patch.resultId } : {}),
      };
      all[all.indexOf(d)] = next;
      return Promise.resolve(next);
    },
    findAwaiting: (chatId) =>
      Promise.resolve(
        all
          .filter((d) => d.chatId === chatId && d.status === 'pending' && d.awaiting !== null)
          .at(-1) ?? null,
      ),
    cancelPending(chatId) {
      const pending = all.filter((d) => d.chatId === chatId && d.status === 'pending');
      for (const d of pending) all[all.indexOf(d)] = { ...d, status: 'cancelled', awaiting: null };
      return Promise.resolve(pending);
    },
  };
}
