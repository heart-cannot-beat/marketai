import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/router';
import { useTranslation } from 'next-i18next';
import { useSWRConfig } from 'swr';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import {
  SpendLimitLink,
  isSpendLimit,
} from '@/components/ideas/SpendLimitLink';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { ladderKey, type MarketingLadder } from '@/hooks/tests/useLadder';
import { useLadderRoundStart } from '@/hooks/tests/useLadderNext';
import { useStartProblem } from '@/hooks/tests/useStartProblem';
import type { TestInProgress } from '@/hooks/tests/useTestInProgress';
import { useLadderRoundQuote } from '@/hooks/tests/useTestQuote';
import env from '@/lib/env';
import { errorCodeMessage } from '@/lib/i18n/domain-errors';
import { quoteReason } from '@/lib/ideas/ideas-problems';
import { LADDER_WINDOWS } from '@/lib/tests/ladder-start';
import {
  carriedOver,
  ROUND_DEFAULT_DAYS,
  roundAnswersOf,
  roundFormProblems,
  type LadderElement,
  type NextKind,
  type RoundQuote,
} from '@/lib/tests/ladder-next';
import { dayLabel, moneyLabel } from '@/lib/tests/take-to-test';
import { LadderCap } from './LadderCap';
import { AdsNotExportable, type LeftOutPlace } from './LadderLeftOut';
import {
  DaysQuestion,
  MoneyInput,
  Question,
  StartNotice,
} from './TakeFormParts';
import { QuotePanelShell, TierBar, UnavailableNote } from './TestQuotePanel';

/** A line that starts with the metric starts with a capital. */
const sentenceCase = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** Refusals that mean the page showed something older than the server has. */
const CHANGED = {
  codes: new Set(['ladder_round_quote_changed', 'stale_marketing_revision']),
  copy: 'ladder-changed',
};
/** Refusals that give the ads to review again, and where. */
const TO_IDEAS = new Set([
  'ads_not_passed',
  'no_new_claims',
  'ideas_not_ready',
  'ladder_groups_too_few',
]);

/** What a quote that cannot start asks for: more money or more rounds. */
export function needsCap(quote: RoundQuote): boolean {
  if (quote.available) return false;
  return (
    quote.unavailable_reason === 'ladder_budget_short' ||
    quote.unavailable_reason === 'ladder_rounds_used_up' ||
    (quote.unavailable_reason === 'plan_invalid' &&
      quote.plan_error === 'small_round_budget_exceeds_media_budget')
  );
}

/**
 * "Start round N" (test ladder design §5.9-§5.11, F4.4): how much this round
 * spends and how long it runs, the quote beside it and one button "Start
 * round N . at most $X". The round's kind, the element and the claims added
 * back are the page's (`LadderNextRound`); when the money or the rounds run
 * short, "raise the cap" opens under it. Every number is the quote's.
 */
export function LadderRoundStart({
  ladder,
  kind,
  element,
  claimIds = [],
  run,
  takeHref,
  ideasHref,
}: {
  ladder: MarketingLadder;
  kind: NextKind;
  element: LadderElement | null;
  /** New claims only: the claims of the last round added back. */
  claimIds?: string[];
  run: TestInProgress;
  /** Where the started round's progress is. */
  takeHref: string;
  ideasHref: string;
}) {
  const { t } = useTranslation('tests');
  const router = useRouter();
  const { current } = useWorkspace();
  const { mutate } = useSWRConfig();
  const [budget, setBudget] = useState('');
  const [days, setDays] = useState(ROUND_DEFAULT_DAYS);
  const [touched, setTouched] = useState(false);
  const [starting, setStarting] = useState(false);
  const busy = useRef(false);
  // The cap card stays once it has been opened and raised, so its sentence
  // outlives the problem that opened it.
  const [capQuote, setCapQuote] = useState<RoundQuote | null>(null);
  const [raised, setRaised] = useState(false);

  // Workspace pages turn SWR's focus revalidation off, so coming back to the
  // page (after reviewing ads elsewhere) changes the quote's signature and it
  // is asked again, as `LadderStart` does for round 1. So does an ad the quote
  // names once the ideas say something else of it (`LeftOutPlace`, #383).
  const [back, setBack] = useState(0);
  const askAgain = useCallback(() => setBack((count) => count + 1), []);
  useEffect(() => {
    const bump = () => {
      if (document.visibilityState === 'hidden') return;
      askAgain();
    };
    window.addEventListener('focus', bump);
    document.addEventListener('visibilitychange', bump);
    return () => {
      window.removeEventListener('focus', bump);
      document.removeEventListener('visibilitychange', bump);
    };
  }, [askAgain]);

  const form = useMemo(
    () => ({ budget, days, claimIds }),
    [budget, days, claimIds]
  );
  const answers = roundAnswersOf(kind, form, element);
  const quote = useLadderRoundQuote(
    ladder.test_id,
    answers,
    `${ladder.revision}:${back}`
  );
  const { start } = useLadderRoundStart(ladder.test_id);
  const data = quote.kind === 'ok' ? quote.data : null;
  const [notice, setNotice] = useStartProblem(data);
  const problems = roundFormProblems(form);
  const checkHref = `${ideasHref}?check=1`;
  const leftOut: LeftOutPlace | undefined = env.passIsCheckEnabled
    ? {
        projectId: ladder.source_project_id,
        productId: ladder.product_id,
        ideasHref,
        carried: carriedOver(kind, data),
        onChanged: 'current' in quote && quote.current ? askAgain : undefined,
      }
    : undefined;

  const capOpen = data !== null && needsCap(data);
  useEffect(() => {
    if (data && needsCap(data) && !raised) setCapQuote(data);
  }, [data, raised]);

  const edited = (change: () => void) => {
    change();
    setNotice(undefined);
  };

  async function reread() {
    await Promise.all([
      mutate(ladderKey(current.workspaceId, ladder.test_id)),
      quote.refresh(),
    ]).catch(() => undefined);
  }

  async function onStart() {
    if (
      busy.current ||
      quote.kind !== 'ok' ||
      !quote.current ||
      !quote.data.available ||
      !answers
    )
      return;
    busy.current = true;
    setStarting(true);
    setNotice(undefined);
    try {
      const outcome = await start({ quote: quote.data, answers });
      if (outcome.kind === 'done') {
        await run.refresh();
        void router.push(takeHref);
      } else if (outcome.kind === 'uncertain') {
        setNotice(null);
        // The round may have started all the same: read the ladder and the
        // run again, so a started round replaces these cards.
        await Promise.all([
          mutate(ladderKey(current.workspaceId, ladder.test_id)),
          run.refresh(),
        ]).catch(() => undefined);
      } else {
        setNotice(outcome.problem);
        // A quote that let it start is older than either of these refusals.
        if (
          CHANGED.codes.has(outcome.problem.code ?? '') ||
          (leftOut && outcome.problem.code === 'ads_not_exportable')
        )
          await reread();
      }
    } finally {
      busy.current = false;
      setStarting(false);
    }
  }

  const ordinal = ladder.rounds.length + 1;
  const idle =
    kind === 'elements' && !element
      ? t('ladder-round-start-element-needed')
      : t('ladder-round-start-idle');
  const budgetProblem =
    touched && problems.budget
      ? problems.budget === 'invalid'
        ? 'money'
        : 'required'
      : undefined;

  return (
    <div className="min-w-0 space-y-6" data-testid="ladder-round-start">
      <h3 className="text-xl font-bold">
        {t('ladder-round-start-title', { ordinal })}
      </h3>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <Question
            label={t('ladder-round-start-budget')}
            problem={budgetProblem}
          >
            {(id, described) => (
              <MoneyInput
                id={id}
                described={described}
                currency={ladder.currency}
                value={budget}
                invalid={Boolean(budgetProblem)}
                onChange={(value) => edited(() => setBudget(value))}
                onBlur={() => setTouched(true)}
              />
            )}
          </Question>
          <DaysQuestion
            value={days}
            problem={
              problems.days
                ? problems.days === 'invalid'
                  ? 'days'
                  : 'required'
                : undefined
            }
            onChange={(value) => edited(() => setDays(value))}
          />
        </div>
        <QuotePanelShell
          quote={quote}
          idle={idle}
          ready={answers !== null}
          starting={starting}
          onStart={() => void onStart()}
          ideasHref={ideasHref}
          startLabel={(cost) =>
            t('ladder-round-start-button', {
              ordinal: data?.ordinal ?? ordinal,
              cost,
            })
          }
          startFreeLabel={t('ladder-round-start-button-free', {
            ordinal: data?.ordinal ?? ordinal,
          })}
          notice={
            notice === null ? (
              <p
                className="text-sm text-gray-700 dark:text-gray-300"
                role="status"
              >
                {t('run-no-answer')}
              </p>
            ) : (
              notice && (
                <StartNotice
                  problem={notice}
                  checkHref={checkHref}
                  leftOut={leftOut}
                  onRefresh={() => void reread()}
                  changed={CHANGED}
                />
              )
            )
          }
        >
          {(quoteData) => (
            <LadderRoundQuote
              quote={quoteData}
              checkHref={checkHref}
              leftOut={leftOut}
              ideasHref={ideasHref}
            />
          )}
        </QuotePanelShell>
      </div>
      {(capOpen || (raised && capQuote)) && (
        <LadderCap
          ladder={ladder}
          // While it is needed the card reads the quote on screen now; the
          // remembered one only keeps the "raised" sentence after the quote
          // no longer needs it.
          quote={capOpen && data ? data : (capQuote as RoundQuote)}
          roundBudget={budget}
          onRaised={() => setRaised(true)}
        />
      )}
    </div>
  );
}

/** What a loaded round quote says; every number and sentence is the quote's. */
export function LadderRoundQuote({
  quote,
  checkHref,
  leftOut,
  ideasHref,
}: {
  quote: RoundQuote;
  checkHref: string;
  /** Only while passing is checking: the ads that cannot be used are named, and there is no check before downloading. */
  leftOut?: LeftOutPlace;
  ideasHref: string;
}) {
  const { t, i18n } = useTranslation('tests');
  const money = (value: string) =>
    moneyLabel(i18n.language, value, quote.currency);
  const day = (value: string) => dayLabel(i18n.language, value);
  const windowed = (LADDER_WINDOWS as string[]).includes(
    quote.attribution_window
  );
  // One line, the way the test page heads a round: the groups, how it is
  // judged and the attribution; the metric starts it when there is no group.
  const metric = t(`ladder-metric-${quote.metric}`);
  const line = [
    quote.subjects.length > 0
      ? `${t(`ladder-groups-${quote.compares}`, { count: quote.subjects.length })} · ${metric}`
      : sentenceCase(metric),
    ...(windowed ? [t(`ladder-window-${quote.attribution_window}`)] : []),
  ].join(' · ');
  return (
    <>
      <div className="space-y-1">
        <p className="font-semibold">
          {t(`ladder-round-${quote.compares}`, { ordinal: quote.ordinal })}
        </p>
        <p className="text-sm text-gray-700 dark:text-gray-300">{line}</p>
      </div>
      {quote.subjects.length > 0 && (
        <div className="space-y-2" data-testid="ladder-round-groups">
          <ul role="list" className="space-y-1 text-sm font-semibold">
            {quote.subjects.map((subject) => (
              <li
                key={`${subject.angle_id}:${subject.expression_id}:${subject.asset_version_ids.join(',')}`}
              >
                {t('ladder-round-start-group', {
                  title: subject.title,
                  count: subject.asset_version_ids.length,
                  budget: money(subject.budget),
                })}
              </li>
            ))}
          </ul>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {t('ladder-round-start-left-out')}
          </p>
        </div>
      )}
      <p className="text-sm text-gray-700 dark:text-gray-300">
        {t('ladder-round-start-dates', {
          start: day(quote.start_date),
          end: day(quote.end_date),
          result: day(quote.conclusion_date),
        })}
      </p>
      {quote.tier && quote.subjects.length > 0 && (
        <div className="space-y-3" data-testid="test-verdict">
          <TierBar tier={quote.tier} />
          <p className="text-sm">
            {t(`ladder-round-start-tier-${quote.tier}`, {
              needed: quote.needed_budget ? money(quote.needed_budget) : '',
              count: quote.suggested_subjects ?? 0,
            })}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {t(`ladder-round-start-estimate-${quote.estimate_source}`)}
          </p>
        </div>
      )}
      <p className="text-sm text-gray-700 dark:text-gray-300">
        {t('ladder-round-start-cap', {
          spent: money(quote.cap.spent),
          budget: money(quote.cap.media_budget),
          remaining: money(quote.cap.remaining_budget),
          count: quote.cap.remaining_rounds,
        })}
      </p>
      {quote.limitations.length > 0 && (
        <ul className="list-disc space-y-1 border-t border-gray-200 pl-5 pt-4 text-sm text-gray-600 dark:border-gray-700 dark:text-gray-400">
          {quote.limitations.map((sentence) => (
            <li key={sentence}>{sentence}</li>
          ))}
        </ul>
      )}
      <Unavailable
        quote={quote}
        checkHref={checkHref}
        leftOut={leftOut}
        ideasHref={ideasHref}
      />
    </>
  );
}

/** Why the round cannot start yet, and where that is sorted out. */
function Unavailable({
  quote,
  checkHref,
  leftOut,
  ideasHref,
}: {
  quote: RoundQuote;
  checkHref: string;
  leftOut?: LeftOutPlace;
  ideasHref: string;
}) {
  const { t } = useTranslation('tests');
  const reason = quote.unavailable_reason;
  if (quote.available || !reason) return null;
  const link = (href: string, label: string): ReactNode => (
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
    return (
      <UnavailableNote sentence={t('ladder-round-start-plan-cap-exceeded')} />
    );
  return (
    <UnavailableNote
      sentence={errorCodeMessage(t, reason)}
      action={TO_IDEAS.has(reason) && link(ideasHref, t('take-back-to-ideas'))}
    />
  );
}
