/**
 * How a generation Run (批次) is named on the Assets page rail (Issue #191):
 * never by its `gr_` id, but by product, origin and time --
 *
 *   「Acme Charge 充电桩」 / 高级工作台 · 10/12 14:05
 *
 * plus a status and done/total. The id is only a tooltip.
 */
import type { useTranslation } from 'next-i18next';
import { formatRunTime, runStatus } from './status-labels';

export interface RunListEntry {
  id: string;
  product_id?: string | null;
  status?: string | null;
  total?: number | null;
  done?: number | null;
  created_at?: string | null;
}

type Translate = ReturnType<typeof useTranslation>['t'];

export interface RunDisplay {
  title: string;
  /** 「高级工作台 · MM/DD HH:mm」. */
  subtitle: string;
  statusLabel: string;
  badgeClass: string;
  done: number;
  total: number;
  /** Accessible name: title, status and progress -- no id. */
  ariaLabel: string;
}

/**
 * @param productName the product's display name: `undefined` while the
 *   product list loads, `null` when unknown.
 * @param t translator over the `assets` namespace.
 * @param tc translator over the `common` namespace (status labels).
 */
export function describeRun(
  run: RunListEntry,
  productName: string | null | undefined,
  t: Translate,
  tc: Translate
): RunDisplay {
  const status = runStatus(run.status);
  const statusLabel = tc(status.labelKey);
  const done = run.done ?? 0;
  const total = run.total ?? 0;
  const time = formatRunTime(run.created_at);
  const title =
    productName === undefined
      ? t('run-product-loading')
      : productName || t('run-unnamed-product');
  const source = t('run-source-workbench');

  return {
    title,
    subtitle: time ? `${source} · ${time}` : source,
    statusLabel,
    badgeClass: status.badgeClass,
    done,
    total,
    ariaLabel: t('run-label', { title, status: statusLabel, done, total }),
  };
}
