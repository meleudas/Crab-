import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../i18n';

interface ToastItem {
  id: number;
  message: string;
  action?: { label: string; run: () => Promise<unknown> };
}

interface ToastApi {
  show: (message: string, action?: ToastItem['action']) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
/** Скільки тоаст із «Скасувати» лишається на екрані (сервер дозволяє undo 15 хв). */
export const TOAST_MS = 10_000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => {
    setItems((list) => list.filter((i) => i.id !== id));
  }, []);
  const api = useMemo<ToastApi>(
    () => ({
      show(message, action) {
        const id = ++seq.current;
        // Нова дія замінює попередній тоаст: undo завжди про останню дію.
        setItems([{ id, message, ...(action ? { action } : {}) }]);
      },
    }),
    [],
  );
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((item) => (
          <Toast key={item.id} item={item} onDone={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function Toast({ item, onDone }: { item: ToastItem; onDone: (id: number) => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(item.message);
  useEffect(() => {
    const timer = setTimeout(() => {
      onDone(item.id);
    }, TOAST_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [item.id, onDone]);
  return (
    <div className="toast">
      <span>{message}</span>
      {item.action && !busy && (
        <button
          type="button"
          className="link"
          onClick={() => {
            setBusy(true);
            item.action
              ?.run()
              .then(() => {
                setMessage(t('toast.undone'));
              })
              .catch((error: unknown) => {
                setMessage(error instanceof Error ? error.message : t('error.generic'));
              });
          }}
        >
          {item.action.label}
        </button>
      )}
      <button
        type="button"
        className="icon"
        aria-label={t('common.close')}
        onClick={() => {
          onDone(item.id);
        }}
      >
        ×
      </button>
    </div>
  );
}

export function useToast(): ToastApi {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast outside ToastProvider');
  return value;
}
