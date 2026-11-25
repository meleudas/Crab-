import {
  type AnalyticsQuery,
  type CurrencyCode,
  type ExportQuery,
  buildCategoryTree,
  isCurrencyCode,
} from '@crab/core';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Suspense, lazy } from 'react';
import { ErrorBanner } from '../components/Field';
import { MonthNav, useMonthParams } from '../components/MonthNav';
import { useToast } from '../components/Toast';
import { FilterButton, FilterLayout } from '../components/ui/FilterPanel';
import { Select, categoryOptions } from '../components/ui/Select';
import { PageHeader } from '../components/ui/primitives';
import { Download } from 'lucide-react';
import { errorMessage, useI18n } from '../i18n';
import { useHousehold } from '../lib/household';
import { keys, useAccounts, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';
import { copyText } from '../lib/media';

const DashboardView = lazy(async () => {
  const m = await import('./AnalyticsDashboard');
  return { default: m.DashboardView };
});

function download(data: Uint8Array, filename: string, mimeType: string) {
  const blob = new Blob([data.slice().buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export function AnalyticsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const { month, params, setParam, startDay } = useMonthParams();
  const accounts = useAccounts(household.id);
  const categories = useCategories(household.id);
  const members = useQuery({
    queryKey: keys.members(household.id),
    queryFn: () => services.households.members(household.id),
  });

  const curParam = params.get('cur') ?? '';
  const currency: CurrencyCode | undefined = isCurrencyCode(curParam) ? curParam : undefined;
  // Ті самі ключі, що й у фільтрах операцій (acc/cat/who/vis); старі — для збережених посилань.
  const accountId = params.get('acc') ?? params.get('account') ?? '';
  const categoryId = params.get('cat') ?? params.get('category') ?? '';
  const userId = params.get('who') ?? params.get('member') ?? '';
  const visibilityRaw = params.get('vis') ?? params.get('visibility') ?? '';
  const visibility =
    visibilityRaw === 'shared' || visibilityRaw === 'personal' ? visibilityRaw : '';
  const setFilter = (key: 'acc' | 'cat' | 'who' | 'vis', value: string) => {
    setParam({ acc: 'account', cat: 'category', who: 'member', vis: 'visibility' }[key], '');
    setParam(key, value);
  };
  const activeCount = [accountId, categoryId, userId, visibility].filter(Boolean).length;
  const toast = useToast();

  const filters: Omit<AnalyticsQuery, 'householdId' | 'monthKey' | 'currency'> = {
    ...(accountId ? { accountId } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(userId ? { userId } : {}),
    ...(visibility ? { isShared: visibility === 'shared' } : {}),
  };
  const query: AnalyticsQuery = {
    householdId: household.id,
    monthKey: month.key,
    ...(currency ? { currency } : {}),
    ...filters,
  };
  const dashboard = useQuery({
    queryKey: [...keys.analytics(household.id), query],
    queryFn: () => services.analytics.dashboard(query),
    placeholderData: keepPreviousData,
  });
  const exportFile = useMutation({
    mutationFn: async (format: 'csv' | 'xlsx') => {
      const q: ExportQuery = { householdId: household.id, monthKey: month.key, ...filters };
      const file = await services.exports.file(q, format, locale);
      download(file.data, file.filename, file.mimeType);
      return file;
    },
  });

  const tree = buildCategoryTree(categories.data ?? []);
  const d = dashboard.data;
  const filtered = Object.keys(filters).length > 0;

  return (
    <div className="page analytics">
      <PageHeader
        title={t('nav.analytics')}
        subtitle={t('analytics.subtitle')}
        actions={
          <>
            <MonthNav
              month={month}
              startDay={startDay}
              onChange={(key) => {
                setParam('m', key);
              }}
            />
            <div className="export-buttons" role="group" aria-label={t('analytics.export')}>
              <button
                type="button"
                className="sm"
                disabled={exportFile.isPending}
                onClick={() => {
                  exportFile.mutate('csv');
                }}
              >
                <Download size={14} aria-hidden />
                CSV
              </button>
              <button
                type="button"
                className="sm"
                disabled={exportFile.isPending}
                onClick={() => {
                  exportFile.mutate('xlsx');
                }}
              >
                <Download size={14} aria-hidden />
                XLSX
              </button>
            </div>
          </>
        }
      />
      {exportFile.data ? (
        <p className="muted small" role="status">
          {t('analytics.exported', {
            file: exportFile.data.filename,
            rows: exportFile.data.rows,
          })}
        </p>
      ) : null}
      <ErrorBanner
        message={
          dashboard.error
            ? errorMessage(t, dashboard.error)
            : exportFile.error
              ? errorMessage(t, exportFile.error)
              : null
        }
      />
      <FilterLayout
        id="analytics"
        title={t('filters.title')}
        activeCount={activeCount}
        onReset={() => {
          for (const k of ['acc', 'cat', 'who', 'vis'] as const) setFilter(k, '');
        }}
        onCopyLink={() => {
          void copyText(window.location.href).then((ok) => {
            if (ok) toast.show(t('filters.linkCopied'));
            else window.prompt(t('filters.copyLink'), window.location.href);
          });
        }}
        panel={
          <div className="filter-fields">
            <div className="field">
              <span className="field-label">{t('filters.account')}</span>
              <Select
                aria-label={t('filters.account')}
                value={accountId}
                onChange={(v) => {
                  setFilter('acc', v);
                }}
                placeholder={t('filters.allAccounts')}
                clearable
                options={(accounts.data ?? []).map((a) => ({ value: a.id, label: a.name }))}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('filters.category')}</span>
              <Select
                aria-label={t('filters.category')}
                value={categoryId}
                onChange={(v) => {
                  setFilter('cat', v);
                }}
                placeholder={t('filters.allCategories')}
                clearable
                searchable
                options={categoryOptions(tree)}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('analytics.member')}</span>
              <Select
                aria-label={t('analytics.member')}
                value={userId}
                onChange={(v) => {
                  setFilter('who', v);
                }}
                placeholder={t('filters.allMembers')}
                clearable
                options={(members.data ?? []).map((m) => ({
                  value: m.userId,
                  label: m.displayName,
                }))}
              />
            </div>
            <div className="field">
              <span className="field-label">{t('filters.visibility')}</span>
              <Select
                aria-label={t('filters.visibility')}
                value={visibility}
                onChange={(v) => {
                  setFilter('vis', v);
                }}
                options={[
                  { value: '', label: t('common.all') },
                  { value: 'shared', label: t('filters.shared') },
                  { value: 'personal', label: t('filters.personal') },
                ]}
              />
            </div>
          </div>
        }
      >
        <div className="toolbar">
          <FilterButton id="analytics" count={activeCount} />
          <div className="toolbar-end">
            <span className="muted small">{t('analytics.currency')}</span>
            <Select
              aria-label={t('analytics.currency')}
              size="sm"
              value={currency ?? ''}
              onChange={(v) => {
                setParam('cur', v === household.settings.baseCurrency ? '' : v);
              }}
              options={(d?.currencies ?? [household.settings.baseCurrency]).map((c) => ({
                value: c === household.settings.baseCurrency ? '' : c,
                label: c,
                hint: c === household.settings.baseCurrency ? t('analytics.base') : undefined,
              }))}
            />
          </div>
        </div>

        {d && d.missingRates > 0 ? (
          <p className="warning-banner" role="alert">
            {t('analytics.missingRates', { n: d.missingRates, currency: d.currency })}
          </p>
        ) : null}
        {d && d.currency !== d.baseCurrency ? (
          <p className="muted small">{t('analytics.convertedHint', { currency: d.currency })}</p>
        ) : null}

        {d ? (
          <Suspense fallback={<p className="muted">{t('common.loading')}</p>}>
            <DashboardView d={d} filtered={filtered} />
          </Suspense>
        ) : (
          <p className="muted">{t('common.loading')}</p>
        )}
      </FilterLayout>
    </div>
  );
}
