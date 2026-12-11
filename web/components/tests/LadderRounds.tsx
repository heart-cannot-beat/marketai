import { useId } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import {
  LADDER_WINDOWS,
  type LadderForm,
  type LadderQuote,
} from '@/lib/tests/ladder-start';
import { moneyLabel, type FormProblems } from '@/lib/tests/take-to-test';
import { INPUT, SECTION, type CommonForm } from './TakeFormParts';

/**
 * The three rounds and the whole test's cap (design §5.9). The cap and the
 * number of rounds are asked here, empty meaning the default; the rows and
 * the sentences are the quote's, faded while it is being worked out again.
 */
export function LadderRounds({
  quote,
  current,
  form,
  problems,
  set,
}: {
  quote: LadderQuote | null;
  current: boolean;
  form: LadderForm;
  problems: FormProblems;
  set: <K extends keyof CommonForm>(field: K, value: CommonForm[K]) => void;
}) {
  const { t, i18n } = useTranslation('tests');
  const id = useId();
  const money = (value: string) =>
    moneyLabel(i18n.language, value, quote?.currency ?? 'USD');
  const problem = (field: 'mediaBudget' | 'maxSmallRounds') =>
    problems[field] && (
      <p
        id={`${id}-${field}-problem`}
        className="text-xs text-red-700 dark:text-red-300"
        role="alert"
      >
        {t(`take-problem-${problems[field]}`)}
      </p>
    );
  const described = (field: 'mediaBudget' | 'maxSmallRounds') =>
    problems[field] ? `${id}-${field}-problem` : undefined;
  return (
    <section
      className={SECTION}
      aria-labelledby={`${id}-heading`}
      data-testid="ladder-rounds"
    >
      <h3 id={`${id}-heading`} className="text-base font-semibold">
        {t('ladder-rounds-heading')}
      </h3>
      {quote && (
        <div
          className={classNames('space-y-3', !current && 'opacity-60')}
          aria-busy={!current}
        >
          <ol
            role="list"
            className="divide-y divide-gray-200 dark:divide-gray-700"
          >
            {quote.rounds.map((round) => (
              <li
                key={round.ordinal}
                data-testid={`ladder-round-${round.ordinal}`}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-sm"
              >
                <span className="font-semibold">
                  {t(`ladder-round-${round.compares}`, {
                    ordinal: round.ordinal,
                  })}
                </span>
                <span>
                  {t(`ladder-groups-${round.compares}`, {
                    count: round.groups,
                  })}
                </span>
                <span>
                  {t('ladder-round-line', {
                    budget: money(round.budget),
                    count: round.days_to_result,
                  })}
                </span>
                <span>{t(`ladder-metric-${round.metric}`)}</span>
                {LADDER_WINDOWS.includes(round.attribution_window) && (
                  <span>{t(`ladder-window-${round.attribution_window}`)}</span>
                )}
              </li>
            ))}
          </ol>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {t('ladder-estimate-note', {
              cost: money(quote.estimated_cost_per_add_to_cart),
            })}
          </p>
          <p className="text-sm font-semibold">
            {t('ladder-cap-sentence', {
              cap: money(quote.media_budget),
              count: quote.max_small_rounds,
              estimate: money(quote.default_media_budget),
            })}
          </p>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 text-sm">
          <label htmlFor={`${id}-cap`} className="block font-semibold">
            {t('ladder-cap-label')}
          </label>
          <input
            id={`${id}-cap`}
            type="text"
            inputMode="decimal"
            className={INPUT}
            placeholder={quote ? money(quote.default_media_budget) : ''}
            value={form.mediaBudget}
            aria-invalid={problems.mediaBudget ? true : undefined}
            aria-describedby={described('mediaBudget')}
            onChange={(event) => set('mediaBudget', event.target.value)}
          />
          {problem('mediaBudget')}
        </div>
        <div className="space-y-1 text-sm">
          <label htmlFor={`${id}-rounds`} className="block font-semibold">
            {t('ladder-rounds-label')}
          </label>
          <input
            id={`${id}-rounds`}
            type="number"
            inputMode="numeric"
            min={1}
            max={20}
            className={INPUT}
            placeholder={quote ? String(quote.max_small_rounds) : ''}
            value={form.maxSmallRounds}
            aria-invalid={problems.maxSmallRounds ? true : undefined}
            aria-describedby={described('maxSmallRounds')}
            onChange={(event) => set('maxSmallRounds', event.target.value)}
          />
          {problem('maxSmallRounds')}
        </div>
      </div>
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {t('ladder-raise-later')}
      </p>
    </section>
  );
}
