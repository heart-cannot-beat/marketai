import { useId } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { costLabel } from '@/lib/ideas/first-batch-view';
import { previewCost } from '@/hooks/ideas/useIdeasCommands';
import { checksReason } from '@/lib/ideas/ideas-problems';
import { platformUnits } from '@/lib/ideas/platform-units';
import type { PaidImage } from '@/hooks/ideas/usePaidImage';
import { ProblemNote } from './ProblemNote';
import { SpendLimitLink, isSpendLimit } from './SpendLimitLink';

export const BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded-lg border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-900 hover:border-gray-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100';
/** A toggle that is on: a style of its own, never `BUTTON` plus overrides (they would clash). */
export const PRESSED =
  'inline-flex min-h-11 items-center justify-center rounded-lg border border-gray-900 bg-gray-900 px-4 text-sm font-semibold text-white dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900';
/** A button that keeps the focus but does nothing now (`aria-disabled`), and looks it. */
export const HELD =
  'inline-flex min-h-11 cursor-not-allowed items-center justify-center rounded-lg border border-gray-200 bg-gray-50 px-4 text-sm font-semibold text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400';
export const PRIMARY =
  'inline-flex min-h-11 items-center justify-center rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900';

/**
 * A paid image's buttons (#201): the first asks what it costs at most
 * (nothing is spent), the second carries that maximum and starts it. The
 * maximum is the server's preview, so the click is the confirmation.
 *
 * While passing is checking it is the image quote's maximum (#383): one number
 * for the image and its automatic check, which says so; or, when no check can
 * be made of it, the image's alone, and why under the button.
 */
export function PaidImageAction({
  paid,
  startLabel,
  confirmLabel,
  onStart,
  disabled,
  confirmDisabled,
  className,
  primary,
}: {
  paid: PaidImage;
  /** Before the quote, e.g. "Redo this one". */
  startLabel?: string;
  /** With the maximum, e.g. "Redo this one · up to $0.06" (`cost` interpolated). */
  confirmLabel: (cost: string) => string;
  /** Asks for the quote; without it another control starts it, and only the confirmation shows here. */
  onStart?: () => void;
  disabled?: boolean;
  /**
   * Holds the quoted confirmation back too (it ignores `disabled`, which only
   * guards the first click: other callers' `disabled` may turn on mid-quote).
   */
  confirmDisabled?: boolean;
  className?: string;
  primary?: boolean;
}) {
  const { t, i18n } = useTranslation('ideas');
  const note = useId();
  const { phase } = paid;
  const style = primary ? PRIMARY : BUTTON;
  if (phase.kind === 'started')
    return (
      <p className="text-sm text-gray-700 dark:text-gray-300" role="status">
        {t(phase.checked ? 'paid-started-checked' : 'paid-started')}
      </p>
    );
  if (phase.kind === 'quoted' || phase.kind === 'submitting') {
    const { preview, quote } = phase;
    const checked = quote?.check_included;
    // The server's number, whole: the page adds nothing up.
    const cost = costLabel(
      i18n.language,
      quote ? quote.maximum_cost : previewCost(preview)
    );
    // A platform that bills in its own unit shows it beside the dollar
    // ceiling; it makes the image only, the check is billed in dollars.
    const billed = platformUnits(
      preview.provider,
      quote ? quote.image_maximum_cost : previewCost(preview)
    );
    const units =
      billed && t(`paid-units-${billed.unit}`, { count: billed.amount });
    // The copy joins them, so each language keeps its own punctuation.
    const priced = checked
      ? units
        ? t('paid-cost-with-check-units', { cost, units })
        : t('paid-cost-with-check', { cost })
      : units
        ? t('paid-cost-with-units', { cost, units })
        : cost;
    // Who makes it (#377): the image settings may have changed since the ad
    // was made, and another supplier costs a different amount.
    const { provider, model } = preview;
    const maker =
      provider && provider !== 'mock'
        ? t('paid-maker', {
            supplier: [
              t([
                `image-provider-name-${provider}`,
                'image-provider-name-fallback',
              ]),
              model,
            ]
              .filter(Boolean)
              .join(' · '),
          })
        : null;
    const noCheck =
      quote && !checked ? (quote.check_unavailable_reason ?? '') : null;
    const changed = phase.kind === 'quoted' && phase.changed;
    return (
      <div className={classNames('space-y-2', className)}>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            // A card is half a phone wide: this label takes several lines there.
            className={classNames(PRIMARY, quote && 'py-2 text-center')}
            aria-describedby={note}
            disabled={phase.kind === 'submitting' || confirmDisabled}
            onClick={() => void paid.confirm()}
          >
            {confirmLabel(priced)}
          </button>
          <button
            type="button"
            className="min-h-11 px-2 text-sm font-medium underline"
            disabled={phase.kind === 'submitting'}
            onClick={paid.cancel}
          >
            {t('paid-cancel')}
          </button>
        </div>
        <div
          id={note}
          className="space-y-1 text-xs text-gray-600 dark:text-gray-400"
        >
          {maker && <p data-testid="paid-maker">{maker}</p>}
          {noCheck !== null && (
            <p className="text-sm text-gray-700 dark:text-gray-300">
              {/* The image alone is within the limit: the shared sentence
                  says that it is not. */}
              {noCheck === 'budget_exceeded'
                ? t('paid-no-check-budget_exceeded')
                : t('paid-no-check', { reason: checksReason(t, noCheck).text })}
            </p>
          )}
          {isSpendLimit(noCheck) && <SpendLimitLink />}
          {phase.kind === 'quoted' && phase.uncertain ? (
            <p>{t('paid-uncertain')}</p>
          ) : changed ? (
            <p role="alert">{t('paid-quote-changed')}</p>
          ) : (
            <p>{t(checked ? 'paid-note-with-check' : 'paid-note')}</p>
          )}
        </div>
      </div>
    );
  }
  if (!onStart && phase.kind === 'idle') return null;
  return (
    <div className={classNames('space-y-2', className)}>
      {onStart ? (
        <button
          type="button"
          className={style}
          disabled={disabled || paid.held || phase.kind === 'quoting'}
          onClick={onStart}
        >
          {phase.kind === 'quoting' ? t('paid-quoting') : startLabel}
        </button>
      ) : (
        phase.kind === 'quoting' && (
          <p className="text-sm" role="status">
            {t('paid-quoting')}
          </p>
        )
      )}
      {phase.kind === 'problem' && <ProblemNote problem={phase.problem} />}
    </div>
  );
}
