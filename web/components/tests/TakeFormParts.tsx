import { useId, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { PRESSED, BUTTON } from '@/components/ideas/PaidImageAction';
import { problemParams } from '@/hooks/tests/useTestStart';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { errorMessage } from '@/lib/i18n/domain-errors';
import { refusedAds } from '@/lib/ideas/check-sheet';
import { ideasProblem } from '@/lib/ideas/ideas-problems';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import {
  ATTRIBUTION_WINDOWS,
  DURATION_CHOICES,
  MAX_DAYS,
  MIN_DAYS,
  TEST_CURRENCIES,
  type FieldProblem,
  type FormProblems,
  type TakeToTestForm,
  type TestQuote,
} from '@/lib/tests/take-to-test';
import { LadderLeftOut, type LeftOutPlace } from './LadderLeftOut';

/**
 * The parts of the "take to test" form that step 2's page and the ladder's
 * start page have in common: a question, a money input, how long, the landing
 * page, the folded "everything else" and what the start command said.
 */

/** Refusals that mean the page showed something older than the server has. */
export const CHANGED = new Set([
  'test_quote_changed',
  'stale_marketing_revision',
]);

export const SECTION =
  'space-y-3 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900 sm:p-5';
export const INPUT =
  'input input-bordered min-h-12 w-full text-base dark:bg-gray-900';

/** The fields both forms have: step 2's without the attribution window. */
export type CommonForm = Omit<TakeToTestForm, 'attributionWindow'>;

/** What the start command said: a change to look at, a refusal, or no answer. */
export function StartNotice({
  problem,
  checkHref,
  leftOut,
  onRefresh,
  changed = { codes: CHANGED, copy: 'take-changed' },
}: {
  problem: ProblemDetails | null;
  checkHref: string;
  /** Only while passing is checking: the ads that cannot be used are named, and there is no check before downloading. */
  leftOut?: LeftOutPlace;
  onRefresh: () => void;
  /** The refusals that ask the user to look again, and the key of what that says (also its test id). */
  changed?: { codes: ReadonlySet<string>; copy: string };
}) {
  const { t } = useTranslation('tests');
  const notExportable = problem?.code === 'ads_not_exportable';
  const ads = useMemo(
    () => (notExportable ? refusedAds(problemParams(problem)) : []),
    [notExportable, problem]
  );
  if (problem === null)
    return (
      <p className="text-sm text-gray-700 dark:text-gray-300" role="status">
        {t('take-start-uncertain')}
      </p>
    );
  if (changed.codes.has(problem.code))
    return (
      <div
        className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
        role="alert"
        data-testid={changed.copy}
      >
        <p>{t(changed.copy)}</p>
        <button
          type="button"
          className="btn btn-sm min-h-11 bg-white text-gray-900 hover:bg-gray-100"
          onClick={onRefresh}
        >
          {t('take-refresh')}
        </button>
      </div>
    );
  if (leftOut && ads.length > 0)
    return <LadderLeftOut ads={ads} role="alert" {...leftOut} />;
  return (
    <div className="space-y-2" role="alert">
      <p className="text-sm text-red-700 dark:text-red-300">
        {notExportable || problem.code === 'checks_unavailable'
          ? ideasProblem(t, problem)
          : errorMessage(t, problem)}
      </p>
      {notExportable && (
        <GuardedLink
          href={leftOut ? leftOut.ideasHref : checkHref}
          className="btn btn-sm min-h-11"
        >
          {t(leftOut ? 'ladder-left-out-go' : 'take-go-check')}
        </GuardedLink>
      )}
    </div>
  );
}

export function Question({
  label,
  help,
  problem,
  children,
}: {
  label: string;
  help?: string;
  problem?: FieldProblem;
  children: (id: string, described: string) => ReactNode;
}) {
  const { t } = useTranslation('tests');
  const id = useId();
  return (
    <section className={SECTION}>
      <label htmlFor={`${id}-input`} className="block text-base font-semibold">
        {label}
      </label>
      {children(`${id}-input`, `${id}-help ${id}-problem`)}
      {help && (
        <p
          id={`${id}-help`}
          className="text-sm text-gray-600 dark:text-gray-400"
        >
          {help}
        </p>
      )}
      {problem && (
        <p
          id={`${id}-problem`}
          className="text-sm text-red-700 dark:text-red-300"
          role="alert"
        >
          {t(`take-problem-${problem}`)}
        </p>
      )}
    </section>
  );
}

export function MoneyInput({
  id,
  described,
  currency,
  value,
  invalid,
  onChange,
  onBlur,
}: {
  id: string;
  described: string;
  currency: string;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  return (
    <div className="flex max-w-xs items-center gap-2">
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className={INPUT}
        aria-describedby={described}
        aria-invalid={invalid || undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
      <span className="text-sm font-semibold text-gray-600 dark:text-gray-400">
        {currency}
      </span>
    </div>
  );
}

export function DaysQuestion({
  value,
  problem,
  onChange,
}: {
  value: string;
  problem?: FieldProblem;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('tests');
  const id = useId();
  const preset = DURATION_CHOICES.map(String).includes(value);
  const [other, setOther] = useState(!preset);
  return (
    <section className={SECTION} aria-labelledby={`${id}-label`}>
      <h3 id={`${id}-label`} className="text-base font-semibold">
        {t('take-days-label')}
      </h3>
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-labelledby={`${id}-label`}
      >
        {DURATION_CHOICES.map((days) => {
          const on = !other && value === String(days);
          return (
            <button
              key={days}
              type="button"
              aria-pressed={on}
              className={classNames(
                on ? PRESSED : BUTTON,
                'min-h-12 px-5 text-base'
              )}
              onClick={() => {
                setOther(false);
                onChange(String(days));
              }}
            >
              {t('take-days-option', { count: days })}
            </button>
          );
        })}
        <button
          type="button"
          aria-pressed={other}
          className={classNames(
            other ? PRESSED : BUTTON,
            'min-h-12 px-5 text-base'
          )}
          onClick={() => setOther(true)}
        >
          {t('take-days-other')}
        </button>
      </div>
      {other && (
        <label className="block max-w-[10rem] space-y-1 text-sm">
          <span>{t('take-days-other-label')}</span>
          <input
            type="number"
            inputMode="numeric"
            min={MIN_DAYS}
            max={MAX_DAYS}
            className={INPUT}
            aria-invalid={Boolean(problem) || undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
      )}
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {t('take-days-help')}
      </p>
      {problem && (
        <p className="text-sm text-red-700 dark:text-red-300" role="alert">
          {t(`take-problem-${problem}`)}
        </p>
      )}
    </section>
  );
}

/**
 * "Everything else follows the defaults" (design §5.2): folded, each one
 * changeable -- audience, landing page, offer, placements, what counts as an
 * order, the ad account's time zone, the start day, the currency and the
 * whole test's limits. Left empty, the server's default stands; what it is
 * shows beside the field, as the quote or the ideas say it.
 */
export function Defaults({
  open,
  onOpenChange,
  form,
  problems,
  quote,
  detail,
  landingInside,
  set,
  attribution,
  ladder = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  form: CommonForm;
  problems: FormProblems;
  quote:
    | (Pick<TestQuote, 'landing_page' | 'landing_page_source'> & {
        min_purchases?: number;
      })
    | null;
  detail: IdeasDetail;
  landingInside: boolean;
  set: <K extends keyof CommonForm>(field: K, value: CommonForm[K]) => void;
  /** What counts as an order (step 2 asks it; the ladder's rounds each set their own). */
  attribution?: {
    value: TakeToTestForm['attributionWindow'];
    onChange: (value: TakeToTestForm['attributionWindow']) => void;
  };
  /**
   * The ladder's page: no attribution select (a read-only line instead), no
   * limits (the three-rounds section has them) and no order threshold.
   */
  ladder?: boolean;
}) {
  const { t } = useTranslation('tests');
  const audience = detail.understanding?.audience;
  const row = (
    label: string,
    field: keyof TakeToTestForm,
    control: (id: string) => ReactNode,
    help?: string
  ) => {
    const id = `take-default-${field}`;
    const problem = problems[field];
    return (
      <div className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-4">
        <label
          htmlFor={id}
          className="pt-2 text-sm font-semibold sm:font-normal sm:text-gray-600 dark:sm:text-gray-400"
        >
          {label}
        </label>
        <div className="min-w-0 space-y-1">
          {control(id)}
          {help && (
            <p className="text-xs text-gray-600 dark:text-gray-400">{help}</p>
          )}
          {problem && (
            <p className="text-xs text-red-700 dark:text-red-300" role="alert">
              {t(`take-problem-${problem}`)}
            </p>
          )}
        </div>
      </div>
    );
  };
  const text = (
    field: 'audience' | 'offer' | 'placement' | 'landingPage',
    placeholder: string,
    multiline = false
  ) =>
    function control(id: string) {
      return multiline ? (
        <textarea
          id={id}
          className="textarea textarea-bordered min-h-20 w-full text-base"
          placeholder={placeholder}
          value={form[field]}
          onChange={(event) => set(field, event.target.value)}
        />
      ) : (
        <input
          id={id}
          type={field === 'landingPage' ? 'url' : 'text'}
          className={INPUT}
          placeholder={placeholder}
          value={form[field]}
          onChange={(event) => set(field, event.target.value)}
        />
      );
    };
  return (
    <details
      className="rounded-xl border border-gray-200 bg-white px-4 dark:border-gray-700 dark:bg-gray-900 sm:px-5"
      open={open}
      onToggle={(event) =>
        onOpenChange((event.target as HTMLDetailsElement).open)
      }
      data-testid="take-defaults"
    >
      <summary className="flex min-h-12 cursor-pointer items-center text-sm font-semibold">
        {t('take-defaults-summary')}
      </summary>
      <div className="space-y-4 pb-5 pt-1">
        {landingInside &&
          row(
            t('take-default-landing'),
            'landingPage',
            text(
              'landingPage',
              quote?.landing_page_source === 'product_link' &&
                quote.landing_page
                ? quote.landing_page
                : t('take-default-landing-placeholder')
            )
          )}
        {row(
          t('take-default-audience'),
          'audience',
          text('audience', audience ?? '', true),
          audience
            ? t('take-default-audience-help', { audience })
            : t('take-default-audience-help-none')
        )}
        {row(
          t('take-default-offer'),
          'offer',
          text('offer', t('take-default-offer-placeholder'))
        )}
        {row(
          t('take-default-placement'),
          'placement',
          text('placement', t('take-default-placement-placeholder'))
        )}
        {attribution &&
          row(t('take-default-attribution'), 'attributionWindow', (id) => (
            <select
              id={id}
              className="select select-bordered min-h-12 w-full text-base"
              value={attribution.value}
              onChange={(event) =>
                attribution.onChange(
                  event.target.value as TakeToTestForm['attributionWindow']
                )
              }
            >
              <option value="">
                {t('take-default-choice', {
                  value: t(`take-attribution-${ATTRIBUTION_WINDOWS[0]}`),
                })}
              </option>
              {ATTRIBUTION_WINDOWS.slice(1).map((window) => (
                <option key={window} value={window}>
                  {t(`take-attribution-${window}`)}
                </option>
              ))}
            </select>
          ))}
        {ladder && (
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {t('ladder-attribution-note')}
          </p>
        )}
        {row(
          t('take-default-timezone'),
          'accountTimezone',
          (id) => (
            <input
              id={id}
              type="text"
              className={INPUT}
              value={form.accountTimezone}
              placeholder="UTC"
              onChange={(event) => set('accountTimezone', event.target.value)}
            />
          ),
          t('take-default-timezone-help')
        )}
        {row(
          t('take-default-start'),
          'startDate',
          (id) => (
            <input
              id={id}
              type="date"
              className={INPUT}
              value={form.startDate}
              onChange={(event) => set('startDate', event.target.value)}
            />
          ),
          t('take-default-start-help')
        )}
        {row(
          t('take-default-currency'),
          'currency',
          (id) => (
            <select
              id={id}
              className="select select-bordered min-h-12 w-full text-base"
              value={form.currency}
              onChange={(event) =>
                set(
                  'currency',
                  event.target.value as TakeToTestForm['currency']
                )
              }
            >
              <option value="">
                {t('take-default-choice', { value: 'USD' })}
              </option>
              {TEST_CURRENCIES.filter((code) => code !== 'USD').map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          ),
          t('take-default-currency-help')
        )}
        {!ladder &&
          row(t('take-default-rounds'), 'maxSmallRounds', (id) => (
            <input
              id={id}
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              className={INPUT}
              placeholder="3"
              value={form.maxSmallRounds}
              onChange={(event) => set('maxSmallRounds', event.target.value)}
            />
          ))}
        {!ladder &&
          row(t('take-default-total'), 'mediaBudget', (id) => (
            <input
              id={id}
              type="text"
              inputMode="decimal"
              className={INPUT}
              placeholder={t('take-default-total-placeholder')}
              value={form.mediaBudget}
              onChange={(event) => set('mediaBudget', event.target.value)}
            />
          ))}
        <dl className="grid gap-1 text-sm sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-x-4 sm:gap-y-2">
          <dt className="text-gray-600 dark:text-gray-400">
            {t('take-default-split')}
          </dt>
          <dd>{t('take-default-split-value')}</dd>
          {quote && !ladder && (
            <>
              <dt className="text-gray-600 dark:text-gray-400">
                {t('take-default-threshold')}
              </dt>
              <dd>
                {t('take-default-threshold-value', {
                  count: quote.min_purchases ?? 0,
                })}
              </dd>
            </>
          )}
        </dl>
      </div>
    </details>
  );
}

/** "Where do the ads go?", asked when the product has no link of its own. */
export function LandingQuestion({
  value,
  problem,
  onChange,
}: {
  value: string;
  problem?: FieldProblem;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('tests');
  return (
    <Question
      label={t('take-landing-label')}
      help={t('take-landing-help')}
      problem={problem}
    >
      {(id, described) => (
        <input
          id={id}
          type="url"
          inputMode="url"
          className={INPUT}
          aria-describedby={described}
          aria-invalid={Boolean(problem) || undefined}
          placeholder="https://"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Question>
  );
}
