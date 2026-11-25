import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../../i18n';
import { scrollIntoViewSafe } from '../../lib/media';

export interface SelectOption {
  value: string;
  label: string;
  /** Заголовок групи (опції з однаковим group ідуть під одним заголовком). */
  group?: string;
  /** Рівень вкладеності (дерево категорій): 0 — корінь, 1 — підкатегорія. */
  depth?: number;
  /** Значення батьківської опції (для пошуку в дереві: батько лишається видимим). */
  parent?: string;
  icon?: ReactNode | undefined;
  hint?: string | undefined;
  disabled?: boolean;
}

interface CommonProps {
  options: readonly SelectOption[];
  placeholder?: string;
  /** Пошук у списку; за замовчуванням — коли опцій більше 8. */
  searchable?: boolean;
  /** Кнопка «очистити» (значення ''/[]). */
  clearable?: boolean;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  'data-testid'?: string;
  className?: string;
  size?: 'sm' | 'md';
}

interface SingleProps extends CommonProps {
  value: string;
  onChange: (value: string) => void;
}

interface MultiProps extends CommonProps {
  value: readonly string[];
  onChange: (value: string[]) => void;
  /** Текст тригера, коли вибрано кілька: «Вибрано: {n}». */
  summary?: (selected: SelectOption[]) => string;
}

function norm(s: string): string {
  return s.toLocaleLowerCase('uk').normalize('NFKD');
}

/** Видимі опції з урахуванням пошуку; у дереві батько лишається, якщо збіглася дитина. */
function visibleOptions(options: readonly SelectOption[], query: string): SelectOption[] {
  const q = norm(query.trim());
  if (!q) return [...options];
  const hit = new Set(options.filter((o) => norm(o.label).includes(q)).map((o) => o.value));
  for (const o of options) if (hit.has(o.value) && o.parent) hit.add(o.parent);
  return options.filter((o) => hit.has(o.value));
}

interface ListProps {
  options: readonly SelectOption[];
  isSelected: (value: string) => boolean;
  onPick: (option: SelectOption) => void;
  multiple: boolean;
  searchable: boolean;
  label: string | undefined;
  close: () => void;
}

function OptionList({
  options,
  isSelected,
  onPick,
  multiple,
  searchable,
  label,
  close,
}: ListProps) {
  const { t } = useI18n();
  const baseId = useId();
  const [query, setQuery] = useState('');
  const shown = useMemo(() => visibleOptions(options, query), [options, query]);
  const enabled = shown.filter((o) => !o.disabled);
  const [active, setActive] = useState<string | null>(
    () => shown.find((o) => isSelected(o.value) && !o.disabled)?.value ?? enabled[0]?.value ?? null,
  );
  const listRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ text: '', at: 0 });

  useEffect(() => {
    if (active !== null && !enabled.some((o) => o.value === active)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- активна опція зникла після пошуку
      setActive(enabled[0]?.value ?? null);
    }
  }, [active, enabled]);

  useEffect(() => {
    if (active === null) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(active)}"]`);
    scrollIntoViewSafe(el, { block: 'nearest' });
  }, [active]);

  const move = (delta: number | 'first' | 'last') => {
    if (enabled.length === 0) return;
    const index = enabled.findIndex((o) => o.value === active);
    const next =
      delta === 'first'
        ? 0
        : delta === 'last'
          ? enabled.length - 1
          : Math.min(enabled.length - 1, Math.max(0, (index < 0 ? -1 : index) + delta));
    setActive(enabled[next]?.value ?? null);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        move(1);
        return;
      case 'ArrowUp':
        e.preventDefault();
        move(-1);
        return;
      case 'Home':
        if (searchable && e.target instanceof HTMLInputElement) return;
        e.preventDefault();
        move('first');
        return;
      case 'End':
        if (searchable && e.target instanceof HTMLInputElement) return;
        e.preventDefault();
        move('last');
        return;
      case 'PageDown':
        e.preventDefault();
        move(8);
        return;
      case 'PageUp':
        e.preventDefault();
        move(-8);
        return;
      case 'Enter':
      case ' ': {
        if (e.key === ' ' && searchable && e.target instanceof HTMLInputElement) return;
        e.preventDefault();
        const option = enabled.find((o) => o.value === active);
        if (option) onPick(option);
        return;
      }
      case 'Tab':
        close();
        return;
      default:
        if (!searchable && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const now = Date.now();
          const ta = typeahead.current;
          ta.text = now - ta.at > 700 ? e.key : ta.text + e.key;
          ta.at = now;
          const found = enabled.find((o) => norm(o.label).startsWith(norm(ta.text)));
          if (found) setActive(found.value);
        }
    }
  };

  // Групи: заголовок перед першою опцією нової групи.
  const rows: ReactNode[] = [];
  let lastGroup: string | undefined;
  for (const o of shown) {
    if (o.group !== undefined && o.group !== lastGroup) {
      rows.push(
        <div key={`g-${o.group}`} className="select-group" role="presentation">
          {o.group}
        </div>,
      );
    }
    lastGroup = o.group;
    const selected = isSelected(o.value);
    rows.push(
      <div
        key={o.value}
        id={`${baseId}-${o.value}`}
        role="option"
        aria-selected={selected}
        aria-disabled={o.disabled ? true : undefined}
        data-value={o.value}
        data-active={active === o.value || undefined}
        className={`select-option depth-${String(o.depth ?? 0)}`}
        onPointerMove={() => {
          if (!o.disabled && active !== o.value) setActive(o.value);
        }}
        onClick={() => {
          if (!o.disabled) onPick(o);
        }}
      >
        {multiple && (
          <span className={selected ? 'select-check on' : 'select-check'} aria-hidden>
            {selected && <Check size={12} strokeWidth={3} />}
          </span>
        )}
        {o.icon !== undefined && (
          <span className="select-icon" aria-hidden>
            {o.icon}
          </span>
        )}
        <span className="select-label">{o.label}</span>
        {o.hint && <span className="select-hint">{o.hint}</span>}
        {!multiple && selected && <Check className="select-tick" size={16} aria-hidden />}
      </div>,
    );
  }

  const activeId =
    active !== null && shown.some((o) => o.value === active) ? `${baseId}-${active}` : undefined;
  return (
    <div className="select-panel" onKeyDown={onKeyDown}>
      {searchable && (
        <div className="select-search">
          <Search size={16} aria-hidden />
          <input
            autoFocus
            role="searchbox"
            aria-label={t('ui.search')}
            aria-controls={`${baseId}-list`}
            aria-activedescendant={activeId}
            placeholder={t('ui.searchPlaceholder')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
        </div>
      )}
      <div
        ref={listRef}
        id={`${baseId}-list`}
        role="listbox"
        aria-label={label}
        aria-multiselectable={multiple || undefined}
        aria-activedescendant={activeId}
        tabIndex={searchable ? -1 : 0}
        autoFocus={!searchable}
        className="select-list"
      >
        {rows.length > 0 ? rows : <div className="select-empty">{t('ui.nothingFound')}</div>}
      </div>
    </div>
  );
}

function Shell(props: {
  common: CommonProps;
  display: ReactNode;
  hasValue: boolean;
  onClear: () => void;
  multiple: boolean;
  isSelected: (v: string) => boolean;
  onPick: (o: SelectOption, close: () => void) => void;
}) {
  const { t } = useI18n();
  const { common } = props;
  const [open, setOpen] = useState(false);
  const searchable = common.searchable ?? common.options.length > 8;
  const close = () => {
    setOpen(false);
  };
  return (
    <span className={`select ${common.size === 'sm' ? 'sm' : ''} ${common.className ?? ''}`.trim()}>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            id={common.id}
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-label={common['aria-label']}
            data-testid={common['data-testid']}
            disabled={common.disabled}
            className={`select-trigger ${props.hasValue ? '' : 'placeholder'}`}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setOpen(true);
              }
            }}
          >
            <span className="select-value">{props.display}</span>
            <ChevronDown className="select-chevron" size={16} aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="popover select-popover"
            align="start"
            sideOffset={6}
            collisionPadding={12}
            onCloseAutoFocus={(e) => {
              // Фокус повертається на тригер (Radix робить це сам); не скролимо сторінку.
              e.preventDefault();
              const trigger = common.id ? document.getElementById(common.id) : null;
              trigger?.focus({ preventScroll: true });
            }}
          >
            <OptionList
              options={common.options}
              isSelected={props.isSelected}
              multiple={props.multiple}
              searchable={searchable}
              label={common['aria-label']}
              close={close}
              onPick={(o) => {
                props.onPick(o, close);
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {common.clearable && props.hasValue && !common.disabled && (
        <button
          type="button"
          className="select-clear"
          aria-label={t('ui.clear')}
          onClick={props.onClear}
        >
          <X size={14} aria-hidden />
        </button>
      )}
    </span>
  );
}

/** Доступний селект: кнопка-combobox + listbox у поповері (пошук, клавіатура, групи, дерево). */
export function Select(props: SingleProps) {
  const autoId = useId();
  const selected = props.options.find((o) => o.value === props.value);
  return (
    <Shell
      common={{ ...props, id: props.id ?? autoId }}
      multiple={false}
      hasValue={props.value !== '' && selected !== undefined}
      display={
        selected ? (
          <>
            {selected.icon !== undefined && (
              <span className="select-icon" aria-hidden>
                {selected.icon}
              </span>
            )}
            {selected.label}
          </>
        ) : (
          (props.placeholder ?? '—')
        )
      }
      isSelected={(v) => v === props.value}
      onClear={() => {
        props.onChange('');
      }}
      onPick={(o, close) => {
        props.onChange(o.value);
        close();
      }}
    />
  );
}

/** Множинний вибір (фільтри): відмітки, пошук, «очистити». */
export function MultiSelect(props: MultiProps) {
  const { t } = useI18n();
  const autoId = useId();
  const chosen = props.options.filter((o) => props.value.includes(o.value));
  const display =
    chosen.length === 0
      ? (props.placeholder ?? t('common.all'))
      : chosen.length === 1
        ? (chosen[0]?.label ?? '')
        : (props.summary?.(chosen) ?? t('ui.selected', { n: chosen.length }));
  return (
    <Shell
      common={{ ...props, id: props.id ?? autoId }}
      multiple
      hasValue={chosen.length > 0}
      display={display}
      isSelected={(v) => props.value.includes(v)}
      onClear={() => {
        props.onChange([]);
      }}
      onPick={(o) => {
        props.onChange(
          props.value.includes(o.value)
            ? props.value.filter((v) => v !== o.value)
            : [...props.value, o.value],
        );
      }}
    />
  );
}

/** Опції дерева категорій: корінь (depth 0) + підкатегорії (depth 1). */
export function categoryOptions(
  tree: readonly {
    id: string;
    name: string;
    icon: string | null;
    children: readonly { id: string; name: string }[];
  }[],
): SelectOption[] {
  return tree.flatMap((root) => [
    { value: root.id, label: root.name, icon: root.icon ?? undefined, depth: 0 },
    ...root.children.map((c) => ({ value: c.id, label: c.name, depth: 1, parent: root.id })),
  ]);
}
