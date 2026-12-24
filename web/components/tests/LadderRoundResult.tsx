import { useId, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { PRIMARY } from '@/components/ideas/PaidImageAction';
import {
  estimateText,
  LADDER_REASONS,
  LADDER_WHY,
  type LadderGroup,
  type LadderOutcome,
  type LadderRound,
  type LadderStep,
} from '@/lib/tests/ladder-run';
import { dayLabel, moneyLabel } from '@/lib/tests/take-to-test';

const OUTCOME_STYLE: Record<LadderOutcome, string> = {
  won: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100',
  // A loss is not an error: it is neutral, and the claim can be tried again.
  lost: 'bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100',
  retry_later:
    'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100',
  not_yet: 'bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100',
};
const GOAL_STYLE = {
  meets_goal:
    'bg-emerald-100 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100',
  misses_goal: 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100',
  not_clear: 'bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100',
} as const;

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The one-line result of a read round: who won, who met the goal, or why nothing was decided. */
export function roundSentence(
  round: LadderRound,
  t: Translate,
  tc: Translate
): string {
  const names = (groups: LadderGroup[]) =>
    groups.map((group) => group.label).join(tc('list-comma'));
  const ordinal = round.ordinal;
  switch (round.result) {
    case 'winner':
      return t('ladder-sentence-winner', {
        ordinal,
        labels: names(round.groups.filter((g) => g.outcome === 'won')),
      });
    case 'passed':
      return t('ladder-sentence-passed', {
        ordinal,
        labels: names(round.groups.filter((g) => g.goal === 'meets_goal')),
      });
    case 'none_passed':
      return t('ladder-sentence-none_passed', { ordinal });
    default:
      return t('ladder-sentence-no_conclusion', { ordinal });
  }
}

export interface LadderRoundResultProps {
  round: LadderRound;
  currency: string;
  /** asset_version_id -> ad name, for the per-ad rows; missing reads "Ad N". */
  adNames?: Record<string, string>;
  /** The round is past its result date. */
  due: boolean;
  /** The free "See the result" / "See the result again" button. */
  onSeeResult?: () => void;
  seeing?: boolean;
  /** Only for the latest round of a ladder that has not ended. */
  next?: { steps: LadderStep[]; recommended: LadderStep | null };
  /** What goes inside each next-step card (round 4's "Start round N"). */
  renderStep?: (step: LadderStep) => ReactNode;
  /** The one-line sentence heading; an earlier round's fold already shows it. */
  showSentence?: boolean;
  /** "Hand off to localization" for the groups that met the goal by orders, under the group cards. */
  handoff?: ReactNode;
}

/**
 * One round's result (design §5.5-§5.8): a sentence, one card per group, what
 * the round cannot tell, and what may follow. Adds-to-cart and click-rate
 * rounds never say "meets the goal"; only the order round reads `goal`.
 */
export function LadderRoundResult({
  round,
  currency,
  adNames,
  due,
  onSeeResult,
  seeing,
  next,
  renderStep,
  showSentence = true,
  handoff,
}: LadderRoundResultProps) {
  const { t, i18n } = useTranslation('tests');
  const { t: tc } = useTranslation('common');
  const id = useId();
  const lang = i18n.language;
  const read = Boolean(round.result);
  const byOrders = round.metric === 'cpa';

  const seeButton = (label: string) =>
    onSeeResult ? (
      <div className="space-y-1">
        <button
          type="button"
          className={classNames(PRIMARY, 'min-h-11 w-full sm:w-auto')}
          disabled={seeing}
          onClick={onSeeResult}
          data-testid="see-result"
        >
          {label}
        </button>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          {t('run-result-free')}
        </p>
      </div>
    ) : null;

  if (!read) {
    return (
      <section
        className="space-y-3"
        data-testid="ladder-round-result"
        aria-labelledby={`${id}-title`}
      >
        <h3 id={`${id}-title`} className="sr-only">
          {t('run-result-title')}
        </h3>
        {due ? (
          <>
            <p className="text-sm">{t('ladder-result-due')}</p>
            {seeButton(t('run-result-see'))}
          </>
        ) : (
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {t('ladder-result-not-yet', {
              ordinal: round.ordinal,
              day: dayLabel(lang, round.result_date),
            })}
          </p>
        )}
      </section>
    );
  }

  const sentence = () => roundSentence(round, t, tc);
  const why =
    round.result === 'no_conclusion' &&
    round.why_not_separated &&
    LADDER_WHY.includes(round.why_not_separated)
      ? t(`ladder-why-${round.why_not_separated}`)
      : null;

  const estimateLine = (value: string | null | undefined) => {
    const text = estimateText(round.metric, value, currency, lang);
    if (!text) return null;
    if (round.metric === 'ctr') return t('ladder-result-rate', { rate: text });
    return t(byOrders ? 'ladder-result-cost-order' : 'ladder-result-cost-add', {
      cost: text,
    });
  };
  const reasonLines = (group: LadderGroup) => {
    const known = group.reason_codes
      .filter((code) => (LADDER_REASONS as string[]).includes(code))
      .map((code) => t(`ladder-reason-${code}`));
    const lines = new Set(known);
    if (group.reason_codes.length > known.length || lines.size === 0)
      lines.add(t('ladder-reason-other'));
    return Array.from(lines);
  };

  const steps = (next?.steps ?? []).filter((step) => step !== 'end');
  const ordered = next?.recommended
    ? [
        ...steps.filter((step) => step === next.recommended),
        ...steps.filter((step) => step !== next.recommended),
      ]
    : steps;
  const stepKey = (step: LadderStep) =>
    step === 'elements' && round.compares === 'elements'
      ? 'ladder-next-elements-again'
      : `ladder-next-${step}`;

  return (
    <section
      className="space-y-4"
      data-testid="ladder-round-result"
      aria-labelledby={showSentence ? `${id}-title` : undefined}
    >
      {!round.current && (
        <div className="space-y-2">
          <p className="text-sm" role="status">
            {t('ladder-result-outdated')}
          </p>
          {seeButton(t('run-result-see-again'))}
        </div>
      )}
      {showSentence && (
        <h3 id={`${id}-title`} className="text-lg font-semibold">
          {sentence()}
        </h3>
      )}
      {why && <p className="text-sm">{why}</p>}
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {t('ladder-result-scope')}
      </p>

      <ul role="list" className="grid grid-cols-1 gap-3">
        {round.groups.map((group) => {
          const status = byOrders ? (group.goal ?? 'not_clear') : group.outcome;
          const short = group.remaining ?? 0;
          const estimate = estimateLine(group.estimate);
          return (
            <li
              key={group.id}
              className="min-w-0 space-y-2 rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700"
              data-testid="ladder-group"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 break-words font-semibold">
                  {group.label}
                </p>
                <span
                  className={classNames(
                    'rounded-full px-3 py-1 text-xs font-semibold',
                    byOrders
                      ? GOAL_STYLE[status as keyof typeof GOAL_STYLE]
                      : OUTCOME_STYLE[group.outcome]
                  )}
                >
                  {byOrders
                    ? t(`run-result-status-${status}`)
                    : t(`ladder-outcome-${group.outcome}`)}
                </span>
              </div>
              {byOrders && group.outcome === 'won' && (
                <p>{t('ladder-result-separated')}</p>
              )}
              <p className="break-words">
                {t('ladder-result-spend', {
                  spend: moneyLabel(lang, group.spend, currency),
                })}
                {round.metric === 'cost_per_add_to_cart' &&
                  group.adds_to_cart != null &&
                  ` · ${t('ladder-result-adds', { count: Number(group.adds_to_cart) })}`}
                {byOrders &&
                  group.purchases != null &&
                  ` · ${t('run-result-orders', {
                    count: Number(group.purchases),
                    orders: group.purchases,
                  })}`}
              </p>
              {estimate && <p className="break-words">{estimate}</p>}
              {group.interval_low != null && group.interval_high != null && (
                <p className="break-words text-gray-600 dark:text-gray-400">
                  {t('ladder-result-interval', {
                    low: estimateText(
                      round.metric,
                      group.interval_low,
                      currency,
                      lang
                    ),
                    high: estimateText(
                      round.metric,
                      group.interval_high,
                      currency,
                      lang
                    ),
                  })}
                </p>
              )}
              {short > 0 && (
                <p>
                  {byOrders
                    ? t('run-result-short', { count: short })
                    : t('ladder-result-adds-short', { count: short })}
                </p>
              )}
              {group.outcome === 'not_yet' && short === 0 && (
                <ul role="list" className="space-y-1">
                  {reasonLines(group).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              {group.ads.length > 0 && (
                <details className="text-xs">
                  <summary className="flex min-h-11 cursor-pointer items-center font-semibold">
                    {t('ladder-result-ads-heading')}
                  </summary>
                  <ul role="list" className="space-y-1 pb-2">
                    {group.ads.map((ad, index) => (
                      <li key={ad.asset_version_id} className="break-words">
                        {[
                          adNames?.[ad.asset_version_id] ??
                            t('ladder-result-ad-number', { number: index + 1 }),
                          moneyLabel(lang, ad.spend, currency),
                          round.metric === 'cost_per_add_to_cart' &&
                          ad.adds_to_cart != null
                            ? t('ladder-result-adds', {
                                count: Number(ad.adds_to_cart),
                              })
                            : null,
                          byOrders && ad.purchases != null
                            ? t('run-result-orders', {
                                count: Number(ad.purchases),
                                orders: ad.purchases,
                              })
                            : null,
                          estimateText(
                            round.metric,
                            ad.estimate,
                            currency,
                            lang
                          ),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          );
        })}
      </ul>

      {handoff}

      {round.limitations.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-sm font-semibold">
            {t('ladder-limitations-heading')}
          </h4>
          <ul role="list" className="list-disc space-y-1 pl-5 text-sm">
            {round.limitations.map((line) => (
              <li key={line} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        </div>
      )}

      {ordered.length > 0 && (
        <div className="space-y-3" data-testid="ladder-next-steps">
          <h4 className="text-sm font-semibold">{t('ladder-next-title')}</h4>
          {!next?.recommended && round.compares !== 'elements' && (
            <p className="text-sm">{t('ladder-next-no-conclusion')}</p>
          )}
          <ul role="list" className="space-y-3">
            {ordered.map((step) => (
              <li
                key={step}
                className="space-y-2 rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700"
                data-testid={`ladder-next-${step}`}
              >
                {step === next?.recommended && (
                  <span className="inline-block rounded-full bg-gray-900 px-3 py-1 text-xs font-semibold text-white dark:bg-gray-100 dark:text-gray-900">
                    {t('ladder-next-suggested')}
                  </span>
                )}
                <p className="break-words">{t(stepKey(step))}</p>
                {renderStep?.(step)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
