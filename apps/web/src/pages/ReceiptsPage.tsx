import type { Category, Receipt } from '@crab/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ErrorBanner } from '../components/Field';
import { errorMessage, useI18n } from '../i18n';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney } from '../lib/format';
import { useHousehold } from '../lib/household';
import { invalidateMoney, keys, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';
import { EmptyState, PageHeader } from '../components/ui/primitives';
import { ReceiptText } from 'lucide-react';

/** Можливі дублі серед збережених: те саме фото або той самий магазин + сума + дата. */
function duplicateIds(receipts: readonly Receipt[]): Set<string> {
  const saved = receipts.filter((r) => r.status === 'saved');
  const out = new Set<string>();
  for (const a of saved)
    for (const b of saved) {
      if (a.id === b.id) continue;
      const sameDetails =
        a.merchant !== null &&
        a.merchant.toLowerCase() === b.merchant?.toLowerCase() &&
        a.total?.amount === b.total?.amount &&
        a.purchasedOn === b.purchasedOn;
      if (a.imageHash === b.imageHash || sameDetails) out.add(a.id);
    }
  return out;
}

function categoryName(categories: readonly Category[], id: string | null): string | null {
  const c = categories.find((x) => x.id === id);
  if (!c) return null;
  const parent = categories.find((x) => x.id === c.parentId);
  return parent ? `${parent.name} › ${c.name}` : c.name;
}

function ReceiptPhoto({ path }: { path: string }) {
  const { t } = useI18n();
  const services = useServices();
  const url = useQuery({
    queryKey: ['receiptImage', path],
    queryFn: () => services.receipts.imageUrl(path),
    staleTime: 4 * 60_000, // підписане посилання живе 5 хв
  });
  if (!url.data) return <p className="muted small">{t('common.loading')}</p>;
  return (
    <a href={url.data} target="_blank" rel="noreferrer">
      <img className="receipt-photo" src={url.data} alt={t('receipts.photo')} />
    </a>
  );
}

export function ReceiptsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const categories = useCategories(household.id);
  const [open, setOpen] = useState<string | null>(null);
  const receipts = useQuery({
    queryKey: keys.receipts(household.id),
    queryFn: () => services.receipts.list(household.id),
  });
  const discard = useMutation({
    mutationFn: (id: string) => services.receipts.discard(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: keys.receipts(household.id) });
      await invalidateMoney(queryClient, household.id);
    },
  });
  const list = (receipts.data ?? []).filter((r) => r.status !== 'discarded');
  const dups = duplicateIds(list);

  return (
    <div className="page">
      <PageHeader title={t('receipts.title')} subtitle={t('receipts.subtitle')} />
      <p className="muted">{t('receipts.hint')}</p>
      <ErrorBanner message={discard.error ? errorMessage(t, discard.error) : null} />
      {receipts.isLoading && <p className="muted">{t('common.loading')}</p>}
      {!receipts.isLoading && list.length === 0 && (
        <EmptyState icon={<ReceiptText size={28} />} title={t('receipts.empty')} />
      )}
      <ul className="receipts">
        {list.map((r) => {
          const expanded = open === r.id;
          return (
            <li key={r.id} className="card receipt">
              <button
                type="button"
                className="receipt-head"
                aria-expanded={expanded}
                onClick={() => {
                  setOpen(expanded ? null : r.id);
                }}
              >
                <span className="tx-title">{r.merchant ?? t('receipts.noMerchant')}</span>
                <span className="muted small">
                  {[
                    r.purchasedOn ? fmtDate(r.purchasedOn, locale) : null,
                    t('receipts.items', { count: r.items.length }),
                    r.isShared ? null : t('tx.personal'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className={`badge ${r.status === 'saved' ? '' : 'warn'}`}>
                  {t(`receipts.status.${r.status}`)}
                </span>
                {dups.has(r.id) && <span className="badge warn">{t('receipts.duplicate')}</span>}
                <span className="tx-amount expense">
                  {r.total ? fmtMoney(r.total, locale) : '—'}
                </span>
              </button>
              {expanded && (
                <div className="receipt-body">
                  {r.storagePath && <ReceiptPhoto path={r.storagePath} />}
                  <table className="receipt-items">
                    <thead>
                      <tr>
                        <th>{t('receipts.item')}</th>
                        <th>{t('receipts.category')}</th>
                        <th className="num">{t('receipts.amount')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.items.map((i) => (
                        <tr key={i.id}>
                          <td>
                            {i.name}
                            {i.quantity && i.quantity !== '1'
                              ? ` ×${locale === 'uk' ? i.quantity.replace('.', ',') : i.quantity}`
                              : ''}
                            {i.needsReview && (
                              <span className="badge warn">{t('receipts.review')}</span>
                            )}
                          </td>
                          <td className="muted">
                            {categoryName(categories.data ?? [], i.categoryId) ??
                              t('receipts.noCategory')}
                          </td>
                          <td className="num">{fmtMoney(i.amount, locale)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {r.fiscalNumber && (
                    <p className="muted small">
                      {t('receipts.fiscal', { number: r.fiscalNumber })}
                    </p>
                  )}
                  {r.userId === user?.id && (
                    <button
                      type="button"
                      className="danger-btn"
                      onClick={() => {
                        if (window.confirm(t('receipts.deleteConfirm'))) discard.mutate(r.id);
                      }}
                    >
                      {t('receipts.delete')}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
