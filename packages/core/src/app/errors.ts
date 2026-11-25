import { DomainError } from '../errors.js';

/** Помилка валідації вводу: `field` — яке поле форми підсвітити, `reason` — ключ для i18n. */
export class ValidationError extends DomainError {
  constructor(
    readonly field: string,
    readonly reason: string,
    message?: string,
  ) {
    super('VALIDATION', message ?? `${field}: ${reason}`);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = 'Not found') {
    super('NOT_FOUND', message);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = 'Forbidden') {
    super('FORBIDDEN', message);
  }
}

export class ConflictError extends DomainError {
  constructor(message = 'Conflict') {
    super('CONFLICT', message);
  }
}

/** Немає курсу на дату для валюти рахунку ≠ базової: UI має запитати курс вручну. */
export class FxRateMissingError extends DomainError {
  constructor(message = 'Exchange rate is missing') {
    super('FX_RATE_MISSING', message);
  }
}

export class UndoExpiredError extends DomainError {
  constructor(message = 'Undo window has passed') {
    super('UNDO_EXPIRED', message);
  }
}

export class UndoConflictError extends DomainError {
  constructor(message = 'Changed by someone else after your action') {
    super('UNDO_CONFLICT', message);
  }
}

/** Підтвердження важливого видалення через пошту не пройшло або ще не зроблене. */
export class ConfirmationError extends DomainError {
  constructor(
    readonly reason:
      | 'required'
      | 'invalid'
      | 'expired'
      | 'used'
      | 'locked'
      | 'cooldown'
      | 'rate'
      | 'no_email'
      | 'mismatch',
    message?: string,
  ) {
    super('CONFIRMATION', message ?? reason);
  }
}
