import { type ClipboardEvent, type KeyboardEvent, useEffect, useId, useRef } from 'react';

/**
 * Сегментоване поле коду (OTP): по клітинці на символ.
 * Автоперехід, Backspace назад, стрілки, вставка й автозаповнення (autocomplete=one-time-code)
 * розкладають код по клітинках; коли всі заповнені — onComplete.
 * Значення — рядок довжини ≤ length, порожні клітинки в середині — пробіли.
 */
export function OtpInput({
  length,
  value,
  onChange,
  onComplete,
  label,
  numeric = true,
  invalid = false,
  disabled = false,
  autoFocus = false,
  describedBy,
}: {
  length: number;
  value: string;
  onChange: (value: string) => void;
  onComplete?: (code: string) => void;
  label: string;
  numeric?: boolean;
  invalid?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  describedBy?: string | undefined;
}) {
  const id = useId();
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const chars = Array.from({ length }, (_, i) => {
    const c = value[i] ?? '';
    return c === ' ' ? '' : c;
  });
  const clean = (s: string) =>
    (numeric ? s.replace(/\D/g, '') : s.replace(/[^0-9a-z]/gi, '').toUpperCase()).split('');

  useEffect(() => {
    if (autoFocus) refs.current[0]?.focus();
  }, [autoFocus]);

  const focus = (i: number) => {
    const el = refs.current[Math.max(0, Math.min(length - 1, i))];
    el?.focus();
    el?.select();
  };

  const commit = (next: string[]) => {
    const joined = next
      .map((c) => c || ' ')
      .join('')
      .trimEnd();
    onChange(joined);
    if (next.every((c) => c !== '') && next.length === length) onComplete?.(next.join(''));
  };

  /** Записує кілька символів починаючи з клітинки `from` (вставка, автозаповнення). */
  const spread = (from: number, text: string) => {
    const incoming = clean(text);
    if (incoming.length === 0) return;
    // Повний код (SMS-автозаповнення чи вставка) — завжди з першої клітинки.
    const start = incoming.length >= length ? 0 : from;
    const next = [...chars];
    incoming.slice(0, length - start).forEach((c, k) => {
      next[start + k] = c;
    });
    commit(next);
    focus(Math.min(start + incoming.length, length - 1));
  };

  const onInput = (i: number, raw: string) => {
    const incoming = clean(raw);
    if (incoming.length > 1) {
      // Браузер дописав символ до наявного або вставив код цілком.
      const own = chars[i] ?? '';
      const fresh = raw.length === 2 && own ? clean(raw.replace(own, '')) : incoming;
      if (fresh.length === 1) {
        const next = [...chars];
        next[i] = fresh[0] ?? '';
        commit(next);
        if (i < length - 1) focus(i + 1);
        return;
      }
      spread(i, incoming.join(''));
      return;
    }
    const next = [...chars];
    next[i] = incoming[0] ?? '';
    commit(next);
    if (incoming.length === 1 && i < length - 1) focus(i + 1);
  };

  const onKeyDown = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'Backspace': {
        e.preventDefault();
        const next = [...chars];
        if (next[i]) {
          next[i] = '';
          commit(next);
        } else if (i > 0) {
          next[i - 1] = '';
          commit(next);
          focus(i - 1);
        }
        return;
      }
      case 'Delete': {
        e.preventDefault();
        const next = [...chars];
        next[i] = '';
        commit(next);
        return;
      }
      case 'ArrowLeft':
        e.preventDefault();
        focus(i - 1);
        return;
      case 'ArrowRight':
        e.preventDefault();
        focus(i + 1);
        return;
      case 'Home':
        e.preventDefault();
        focus(0);
        return;
      case 'End':
        e.preventDefault();
        focus(length - 1);
        return;
    }
  };

  const onPaste = (i: number, e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    spread(i, e.clipboardData.getData('text'));
  };

  return (
    <div
      className={invalid ? 'otp invalid' : 'otp'}
      role="group"
      aria-label={label}
      {...(describedBy ? { 'aria-describedby': describedBy } : {})}
      style={{ ['--otp-n' as string]: length }}
    >
      {chars.map((c, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          id={`${id}-${String(i)}`}
          className="otp-cell"
          value={c}
          inputMode={numeric ? 'numeric' : 'text'}
          pattern={numeric ? '[0-9]*' : undefined}
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          autoCapitalize="characters"
          spellCheck={false}
          // Перша клітинка приймає весь код від автозаповнення.
          maxLength={i === 0 ? length : 2}
          aria-label={`${label}: ${String(i + 1)} / ${String(length)}`}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          onChange={(e) => {
            onInput(i, e.target.value);
          }}
          onKeyDown={(e) => {
            onKeyDown(i, e);
          }}
          onPaste={(e) => {
            onPaste(i, e);
          }}
          onFocus={(e) => {
            e.target.select();
          }}
        />
      ))}
    </div>
  );
}
