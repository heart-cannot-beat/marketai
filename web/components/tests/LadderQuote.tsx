import type { ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import {
  SpendLimitLink,
  isSpendLimit,
} from '@/components/ideas/SpendLimitLink';
import type { UseLadderQuote } from '@/hooks/tests/useTestQuote';
import { errorCodeMessage } from '@/lib/i18n/domain-errors';
import { quoteReason } from '@/lib/ideas/ideas-problems';
import { dayLabel, moneyLabel } from '@/lib/tests/take-to-test';
import type { LadderQuote } from '@/lib/tests/ladder-start';
import { AdsNotExportable, type LeftOutPlace } from './LadderLeftOut';
import {
  QuotePanelShell,
  StepList,
  TierBar,
  UnavailableNote,
} from './TestQuotePanel';

/**
 * The ladder's quote side (test ladder design §5.3, §5.9, §5.11): the shell of
 * step 2's quote panel with round 1's content, the round that compares claims.
 */
export function LadderQuotePanel({
  quote,
  checkHref,
  leftOut,
  ideasHref,
  idle,
  ...rest
}: {
  quote: UseLadderQuote;
  /** What to say before there is a quote; the default asks for the answers. */
  idle?: string;
  /** The answers on the page are complete and valid. */
  ready: boolean;
  starting: boolean;
  onStart: () => void;
  /** Where the check before download opens. */
  checkHref: string;
  /** Only while passing is checking: the ads that cannot be used are named, and there is no such check. */
  leftOut?: LeftOutPlace;
  ideasHref: string;
  notice?: ReactNode;
}) {
  const { t } = useTranslation('tests');
  return (
    <QuotePanelShell
      quote={quote}
      idle={idle ?? t('ladder-quote-idle')}
      ideasHref={ideasHref}
      {...rest}
    >
      {(data) => (
        <LadderQuoteContent
          quote={data}
          checkHref={checkHref}
          leftOut={leftOut}
          ideasHref={ideasHref}
        />
      )}
    </QuotePanelShell>
  );
}

/** What a loaded ladder quote says; every number and sentence is the quote's. */
export function LadderQuoteContent({
  quote,
  checkHref,
  leftOut,
  ideasHref,
}: {
  quote: LadderQuote;
  checkHref: string;
  leftOut?: LeftOutPlace;
  ideasHref: string;
}) {
  return (
    <>
      <Verdict quote={quote} />
      <Schedule quote={quote} />
      <Steps quote={quote} />
      <Limitations limitations={quote.limitations} />
      <Unavailable
        quote={quote}
        checkHref={checkHref}
        leftOut={leftOut}
        ideasHref={ideasHref}
      />
    </>
  );
}

function Verdict({ quote }: { quote: LadderQuote }) {
  const { t, i18n } = useTranslation('tests');
  if (!quote.tier || quote.subjects.length === 0) return null;
  const money = (value: string) =>
    moneyLabel(i18n.language, value, quote.currency);
  // Adds to cart are only counted when the round is judged by them.
  const counted = quote.metric === 'cost_per_add_to_cart';
  return (
    <div className="space-y-3" data-testid="test-verdict">
      <TierBar tier={quote.tier} />
      <p className="text-sm">
        {counted && (
          <>
            {t('ladder-adds-expected', {
              count: quote.subjects[0].expected_adds_to_cart,
            })}{' '}
          </>
        )}
        {t(`ladder-tier-${quote.tier}-body`)}
      </p>
      {counted && quote.min_adds_to_cart !== null && (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t('ladder-adds-min', { count: quote.min_adds_to_cart })}
        </p>
      )}
      {quote.tier !== 'enough' && quote.needed_budget && (
        <p className="text-sm font-semibold" data-testid="test-needed">
          {t('take-needed', { amount: money(quote.needed_budget) })}
        </p>
      )}
      {quote.tier !== 'enough' && quote.suggested_subjects && (
        <p className="text-sm">
          {t('take-suggest', { count: quote.suggested_subjects })}
        </p>
      )}
    </div>
  );
}

function Schedule({ quote }: { quote: LadderQuote }) {
  const { t, i18n } = useTranslation('tests');
  const day = (value: string) => dayLabel(i18n.language, value);
  return (
    <div className="space-y-1 text-sm text-gray-700 dark:text-gray-300">
      <p>
        {t('ladder-schedule', {
          count: quote.duration_days,
          start: day(quote.start_date),
          end: day(quote.end_date),
          lag: quote.attribution_lag_days,
        })}
      </p>
      <p className="font-semibold text-gray-900 dark:text-gray-100">
        {t('take-conclusion', { date: day(quote.conclusion_date) })}
      </p>
    </div>
  );
}

function Steps({ quote }: { quote: LadderQuote }) {
  const { t, i18n } = useTranslation('tests');
  return (
    <StepList
      steps={[
        ['take-step-download', t('take-step-download-body')],
        [
          'take-step-meta',
          t('ladder-step-meta-body', {
            amount: moneyLabel(
              i18n.language,
              quote.round_budget,
              quote.currency
            ),
          }),
          t('ladder-step-meta-attribution'),
        ],
        ['take-step-report', t('take-step-report-body')],
      ]}
    />
  );
}

/** What this round cannot tell: the plan's own sentences, as they came. */
function Limitations({ limitations }: { limitations: string[] }) {
  const { t } = useTranslation('tests');
  if (limitations.length === 0) return null;
  return (
    <div className="space-y-2 border-t border-gray-200 pt-4 dark:border-gray-700">
      <h4 className="text-sm font-semibold">
        {t('ladder-limitations-heading')}
      </h4>
      <ul className="list-disc space-y-1 pl-5 text-sm text-gray-600 dark:text-gray-400">
        {limitations.map((sentence) => (
          <li key={sentence}>{sentence}</li>
        ))}
      </ul>
    </div>
  );
}

/** Why the quote cannot start a round yet, and where that is sorted out. */
function Unavailable({
  quote,
  checkHref,
  leftOut,
  ideasHref,
}: {
  quote: LadderQuote;
  checkHref: string;
  leftOut?: LeftOutPlace;
  ideasHref: string;
}) {
  const { t } = useTranslation('tests');
  const reason = quote.unavailable_reason;
  if (quote.available || !reason) return null;
  // The landing page question itself says what is missing.
  if (reason === 'landing_page_required') return null;
  const link = (href: string, label: string) => (
    <GuardedLink
      href={href}
      className="btn btn-sm min-h-11 bg-white text-gray-900 hover:bg-gray-100"
    >
      {label}
    </GuardedLink>
  );
  if (reason === 'ads_not_exportable')
    return (
      <AdsNotExportable
        ads={quote.not_exportable}
        checkHref={checkHref}
        leftOut={leftOut}
      />
    );
  if (reason === 'checks_unavailable')
    return (
      <UnavailableNote
        sentence={quoteReason(t, quote.checks.unavailable_reason)}
        action={
          isSpendLimit(quote.checks.unavailable_reason) && <SpendLimitLink />
        }
      />
    );
  if (
    reason === 'plan_invalid' &&
    quote.plan_error === 'small_round_budget_exceeds_media_budget'
  )
    return <UnavailableNote sentence={t('ladder-plan-cap-exceeded')} />;
  const toIdeas =
    reason === 'no_passed_ads' ||
    reason === 'passed_claims_too_few' ||
    reason === 'ideas_not_ready';
  return (
    <UnavailableNote
      sentence={errorCodeMessage(t, reason)}
      action={toIdeas && link(ideasHref, t('take-back-to-ideas'))}
    />
  );
}
