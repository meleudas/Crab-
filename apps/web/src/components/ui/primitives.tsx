import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';

/** Заголовок сторінки: назва, підзаголовок і дії праворуч (на мобільному — під назвою). */
export function PageHeader({
  title,
  subtitle,
  actions,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        <h1>{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
        {children}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

/** Порожній стан замість крихітної пустої плашки: іконка, пояснення, дія. */
export function EmptyState({
  icon,
  title,
  text,
  action,
  compact,
}: {
  icon?: ReactNode;
  title: string;
  text?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'empty-state compact' : 'empty-state'}>
      {icon && (
        <div className="empty-icon" aria-hidden>
          {icon}
        </div>
      )}
      <p className="empty-title">{title}</p>
      {text && <p className="empty-text">{text}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/** Клавіша у підказках: <Kbd>Ctrl</Kbd>+<Kbd>K</Kbd>. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/** Послідовність клавіш: ['G', 'T'] → G потім T; ['Mod', 'K'] → Ctrl/⌘ + K. */
export function Keys({ keys }: { keys: readonly string[] }) {
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <span className="keys" aria-hidden>
      {keys.map((k, i) => (
        <Kbd key={`${k}-${String(i)}`}>{k === 'Mod' ? (isMac ? '⌘' : 'Ctrl') : k}</Kbd>
      ))}
    </span>
  );
}

/** Модальне вікно (Radix Dialog): фокус усередині, Esc і клік поза — закривають. */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  size = 'md',
  hideTitle,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  hideTitle?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className={`dialog dialog-${size}`}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className={hideTitle ? 'sr-only' : 'dialog-head'}>
            <Dialog.Title>{title}</Dialog.Title>
            {!hideTitle && (
              <Dialog.Close asChild>
                <button type="button" className="icon-btn" aria-label={t('common.close')}>
                  <X size={18} aria-hidden />
                </button>
              </Dialog.Close>
            )}
          </div>
          {description && (
            <Dialog.Description className="muted small">{description}</Dialog.Description>
          )}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Аватар з ініціалами й стабільним кольором. */
export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const text = (parts.length > 1 ? [parts[0], parts[1]] : [parts[0] ?? '?'])
    .map((p) => Array.from(p ?? '')[0] ?? '')
    .join('')
    .toUpperCase();
  return (
    <span
      className="avatar"
      aria-hidden
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.38),
        background: `hsl(${String(h)} 70% 92%)`,
        color: `hsl(${String(h)} 45% 32%)`,
      }}
    >
      {text}
    </span>
  );
}
