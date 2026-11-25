import { type CategoryKind, type CategoryNode, buildCategoryTree } from '@crab/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ErrorBanner } from '../components/Field';
import { errorMessage, useI18n } from '../i18n';
import { useHousehold } from '../lib/household';
import { keys, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';

export function CategoriesPage() {
  const { t } = useI18n();
  const household = useHousehold();
  const categories = useCategories(household.id);
  const [kind, setKind] = useState<CategoryKind>('expense');
  const tree = buildCategoryTree(categories.data ?? [], { kind });
  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('categories.title')}</h1>
        <div className="segmented">
          {(['expense', 'income'] as const).map((k) => (
            <button
              key={k}
              type="button"
              className={kind === k ? 'active' : ''}
              onClick={() => {
                setKind(k);
              }}
            >
              {t(k === 'expense' ? 'categories.expense' : 'categories.income')}
            </button>
          ))}
        </div>
      </div>
      <section className="card">
        <ul className="cat-tree">
          {tree.map((root) => (
            <CategoryRoot key={root.id} node={root} />
          ))}
        </ul>
        <AddCategory
          householdId={household.id}
          parentId={null}
          kind={kind}
          label={t('categories.newRoot')}
        />
      </section>
    </div>
  );
}

function CategoryRoot({ node }: { node: CategoryNode }) {
  const { t } = useI18n();
  const services = useServices();
  const queryClient = useQueryClient();
  const archive = useMutation({
    mutationFn: (id: string) => {
      const cat = node.id === id ? node : node.children.find((c) => c.id === id);
      if (!cat) throw new Error('not found');
      return services.categories.archive(cat);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.categories(node.householdId) }),
  });
  return (
    <li>
      <div className="cat-row root">
        <span>
          {node.icon ? `${node.icon} ` : ''}
          <strong>{node.name}</strong>{' '}
          {node.isSystem && <span className="badge">{t('categories.system')}</span>}
        </span>
        <button
          type="button"
          className="link"
          onClick={() => {
            archive.mutate(node.id);
          }}
        >
          {t('common.archive')}
        </button>
      </div>
      <ul>
        {node.children.map((c) => (
          <li key={c.id} className="cat-row">
            <span>{c.name}</span>
            <button
              type="button"
              className="link"
              onClick={() => {
                archive.mutate(c.id);
              }}
            >
              {t('common.archive')}
            </button>
          </li>
        ))}
        <li>
          <AddCategory
            householdId={node.householdId}
            parentId={node.id}
            kind={node.kind}
            label={t('categories.newSub')}
            compact
          />
        </li>
      </ul>
      <ErrorBanner message={archive.error ? errorMessage(t, archive.error) : null} />
    </li>
  );
}

function AddCategory(props: {
  householdId: string;
  parentId: string | null;
  kind: CategoryKind;
  label: string;
  compact?: boolean;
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
        aria-label={props.label}
        placeholder={props.label}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
        }}
      />
      <button type="submit" disabled={create.isPending || name.trim() === ''}>
        {t('common.add')}
      </button>
      {create.error && <span className="field-error">{errorMessage(t, create.error)}</span>}
    </form>
  );
}
