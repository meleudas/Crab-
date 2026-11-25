import { type Category, type CategoryKind, type CategoryNode, buildCategoryTree } from '@crab/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderTree,
  Pencil,
  Plus,
  Search,
} from 'lucide-react';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBanner } from '../components/Field';
import { markCategoriesReviewed } from '../components/OnboardingChecklist';
import { EmptyState, PageHeader } from '../components/ui/primitives';
import { errorMessage, useI18n } from '../i18n';
import { useHousehold } from '../lib/household';
import { keys, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';

function norm(s: string): string {
  return s.toLocaleLowerCase('uk');
}

/**
 * Категорії деревом (ARIA tree): батько → підкатегорії, згортання/розгортання, пошук,
 * дії в рядку (додати підкатегорію, перейменувати, в архів). Клавіатура: ↑/↓ — рядки,
 * → — розгорнути / до першої підкатегорії, ← — згорнути / до батька, Home/End, F2 — перейменувати.
 */
export function CategoriesPage() {
  const { t } = useI18n();
  const household = useHousehold();
  const categories = useCategories(household.id);
  const [kind, setKind] = useState<CategoryKind>('expense');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null); // id батьківської категорії або 'root'
  const [renaming, setRenaming] = useState<string | null>(null);
  const treeRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    markCategoriesReviewed(household.id);
  }, [household.id]);

  const fullTree = useMemo(
    () => buildCategoryTree(categories.data ?? [], { kind }),
    [categories.data, kind],
  );
  const q = norm(query.trim());
  const tree = useMemo(
    () =>
      q
        ? fullTree
            .map((root) =>
              norm(root.name).includes(q)
                ? root
                : { ...root, children: root.children.filter((c) => norm(c.name).includes(q)) },
            )
            .filter((root) => norm(root.name).includes(q) || root.children.length > 0)
        : fullTree,
    [fullTree, q],
  );
  const isOpen = (id: string) => q !== '' || !collapsed.has(id);
  const toggle = (id: string, open?: boolean) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (open ?? next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const total = fullTree.reduce((n, r) => n + 1 + r.children.length, 0);
  const firstId = tree[0]?.id ?? null;
  const activeId = focusId ?? firstId;

  const onTreeKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const target = e.target as HTMLElement;
    if (target.getAttribute('role') !== 'treeitem') return;
    const items = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    ).filter((el) => !el.closest('[role="group"][hidden]'));
    const index = items.indexOf(target);
    const id = target.dataset.id ?? '';
    const parentId = target.dataset.parent;
    const focus = (el: HTMLElement | undefined) => {
      if (!el) return;
      setFocusId(el.dataset.id ?? null);
      el.focus();
    };
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focus(items[index + 1]);
        break;
      case 'ArrowUp':
        e.preventDefault();
        focus(items[index - 1]);
        break;
      case 'Home':
        e.preventDefault();
        focus(items[0]);
        break;
      case 'End':
        e.preventDefault();
        focus(items[items.length - 1]);
        break;
      case 'ArrowRight':
        e.preventDefault();
        if (!parentId && target.getAttribute('aria-expanded') === 'false') toggle(id, true);
        else if (!parentId)
          focus(items[index + 1]?.dataset.parent === id ? items[index + 1] : undefined);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (parentId) focus(items.find((el) => el.dataset.id === parentId));
        else if (target.getAttribute('aria-expanded') === 'true') toggle(id, false);
        break;
      case 'Enter':
      case ' ':
        if (!parentId) {
          e.preventDefault();
          toggle(id);
        }
        break;
      case 'F2':
        e.preventDefault();
        setRenaming(id);
        break;
    }
  };

  return (
    <div className="page">
      <PageHeader
        title={t('categories.title')}
        subtitle={t('categories.subtitle', { n: total })}
        actions={
          <button
            type="button"
            className="primary"
            onClick={() => {
              setAdding('root');
            }}
          >
            <Plus size={16} aria-hidden />
            {t('categories.newRoot')}
          </button>
        }
      />
      <div className="toolbar">
        <div className="segmented" role="radiogroup" aria-label={t('categories.kind')}>
          {(['expense', 'income'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              className={kind === k ? 'active' : ''}
              onClick={() => {
                setKind(k);
              }}
            >
              {t(k === 'expense' ? 'categories.expense' : 'categories.income')}
            </button>
          ))}
        </div>
        <label className="input-icon toolbar-search">
          <Search size={16} aria-hidden />
          <input
            type="search"
            aria-label={t('categories.search')}
            placeholder={t('categories.search')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
        </label>
        <div className="toolbar-end">
          <button
            type="button"
            className="ghost sm"
            onClick={() => {
              setCollapsed(new Set());
            }}
          >
            <ChevronsUpDown size={16} aria-hidden />
            {t('categories.expandAll')}
          </button>
          <button
            type="button"
            className="ghost sm"
            onClick={() => {
              setCollapsed(new Set(fullTree.map((r) => r.id)));
            }}
          >
            <ChevronsDownUp size={16} aria-hidden />
            {t('categories.collapseAll')}
          </button>
        </div>
      </div>
      <section className="card tree-card">
        {adding === 'root' && (
          <AddCategory
            householdId={household.id}
            parentId={null}
            kind={kind}
            label={t('categories.newRoot')}
            onDone={() => {
              setAdding(null);
            }}
          />
        )}
        {tree.length === 0 ? (
          <EmptyState
            icon={<FolderTree size={28} />}
            title={q ? t('ui.nothingFound') : t('categories.empty')}
            text={q ? undefined : t('categories.emptyHint')}
          />
        ) : (
          <ul
            className="tree"
            role="tree"
            aria-label={t('categories.title')}
            ref={treeRef}
            onKeyDown={onTreeKey}
          >
            {tree.map((root) => (
              <CategoryRoot
                key={root.id}
                node={root}
                open={isOpen(root.id)}
                onToggle={() => {
                  toggle(root.id);
                }}
                activeId={activeId}
                onFocusRow={setFocusId}
                adding={adding === root.id}
                setAdding={setAdding}
                renaming={renaming}
                setRenaming={setRenaming}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

interface RowProps {
  activeId: string | null;
  onFocusRow: (id: string) => void;
  renaming: string | null;
  setRenaming: (id: string | null) => void;
}

function CategoryRoot({
  node,
  open,
  onToggle,
  adding,
  setAdding,
  ...row
}: RowProps & {
  node: CategoryNode;
  open: boolean;
  onToggle: () => void;
  adding: boolean;
  setAdding: (id: string | null) => void;
}) {
  const { t } = useI18n();
  const hasChildren = node.children.length > 0;
  return (
    <li
      role="treeitem"
      aria-level={1}
      aria-expanded={open}
      aria-label={node.name}
      data-id={node.id}
      tabIndex={row.activeId === node.id ? 0 : -1}
      className="tree-item root"
      onFocus={(e) => {
        if (e.target === e.currentTarget) row.onFocusRow(node.id);
      }}
    >
      <CategoryRow
        category={node}
        {...row}
        lead={
          <button
            type="button"
            className="tree-toggle"
            tabIndex={-1}
            aria-label={open ? t('categories.collapse') : t('categories.expand')}
            onClick={onToggle}
          >
            {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
          </button>
        }
        meta={
          hasChildren ? (
            <span className="count-chip">
              {t('categories.subCount', { n: node.children.length })}
            </span>
          ) : null
        }
        extraAction={
          <button
            type="button"
            className="icon-btn sm"
            tabIndex={row.activeId === node.id ? 0 : -1}
            aria-label={`${t('categories.newSub')}: ${node.name}`}
            title={t('categories.newSub')}
            onClick={() => {
              if (!open) onToggle();
              setAdding(node.id);
            }}
          >
            <Plus size={16} aria-hidden />
          </button>
        }
      />
      <ul role="group" hidden={!open} className="tree-group">
        {node.children.map((c) => (
          <li
            key={c.id}
            role="treeitem"
            aria-level={2}
            aria-label={c.name}
            data-id={c.id}
            data-parent={node.id}
            tabIndex={row.activeId === c.id ? 0 : -1}
            className="tree-item child"
            onFocus={(e) => {
              if (e.target === e.currentTarget) row.onFocusRow(c.id);
            }}
          >
            <CategoryRow
              category={c}
              {...row}
              lead={<span className="tree-branch" aria-hidden />}
            />
          </li>
        ))}
        {adding && (
          <li className="tree-add">
            <AddCategory
              householdId={node.householdId}
              parentId={node.id}
              kind={node.kind}
              label={t('categories.newSub')}
              compact
              onDone={() => {
                setAdding(null);
              }}
            />
          </li>
        )}
      </ul>
    </li>
  );
}

function CategoryRow({
  category,
  lead,
  meta,
  extraAction,
  renaming,
  setRenaming,
  activeId,
}: RowProps & {
  category: Category;
  lead: React.ReactNode;
  meta?: React.ReactNode;
  extraAction?: React.ReactNode;
}) {
  const { t } = useI18n();
  const services = useServices();
  const queryClient = useQueryClient();
  const [name, setName] = useState(category.name);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: keys.categories(category.householdId) });
  const archive = useMutation({
    mutationFn: () => services.categories.archive(category),
    onSuccess: refresh,
  });
  const rename = useMutation({
    mutationFn: () => services.categories.rename(category, name),
    onSuccess: async () => {
      setRenaming(null);
      await refresh();
    },
  });
  const editing = renaming === category.id;
  const tab = activeId === category.id ? 0 : -1;
  return (
    <div className="tree-row">
      {lead}
      {category.icon && (
        <span className="tree-icon" aria-hidden>
          {category.icon}
        </span>
      )}
      {editing ? (
        <form
          className="inline-add compact"
          onSubmit={(e) => {
            e.preventDefault();
            rename.mutate();
          }}
        >
          <input
            autoFocus
            aria-label={t('categories.rename')}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setName(category.name);
                setRenaming(null);
              }
            }}
          />
          <button type="submit" className="primary sm" disabled={rename.isPending || !name.trim()}>
            {t('common.save')}
          </button>
          <button
            type="button"
            className="sm"
            onClick={() => {
              setName(category.name);
              setRenaming(null);
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : (
        <span className="tree-name">{category.name}</span>
      )}
      {category.isSystem && <span className="badge">{t('categories.system')}</span>}
      {meta}
      {!editing && (
        <span className="tree-actions">
          {extraAction}
          <button
            type="button"
            className="icon-btn sm"
            tabIndex={tab}
            aria-label={`${t('categories.rename')}: ${category.name}`}
            title={`${t('categories.rename')} — F2`}
            onClick={() => {
              setName(category.name);
              setRenaming(category.id);
            }}
          >
            <Pencil size={15} aria-hidden />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            tabIndex={tab}
            aria-label={`${t('common.archive')}: ${category.name}`}
            title={t('common.archive')}
            onClick={() => {
              archive.mutate();
            }}
          >
            <Archive size={15} aria-hidden />
          </button>
        </span>
      )}
      <ErrorBanner
        message={
          archive.error
            ? errorMessage(t, archive.error)
            : rename.error
              ? errorMessage(t, rename.error)
              : null
        }
      />
    </div>
  );
}

function AddCategory(props: {
  householdId: string;
  parentId: string | null;
  kind: CategoryKind;
  label: string;
  compact?: boolean;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const services = useServices();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () =>
      services.categories.create({
        householdId: props.householdId,
        name,
        parentId: props.parentId,
        kind: props.kind,
      }),
    onSuccess: async () => {
      setName('');
      await queryClient.invalidateQueries({ queryKey: keys.categories(props.householdId) });
    },
  });
  return (
    <form
      className={props.compact ? 'inline-add compact' : 'inline-add'}
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <input
        autoFocus
        aria-label={props.label}
        placeholder={props.label}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            props.onDone();
          }
        }}
      />
      <button
        type="submit"
        className="primary sm"
        disabled={create.isPending || name.trim() === ''}
      >
        {t('common.add')}
      </button>
      <button type="button" className="sm" onClick={props.onDone}>
        {t('common.cancel')}
      </button>
      {create.error && <span className="field-error">{errorMessage(t, create.error)}</span>}
    </form>
  );
}
