import { Fragment, useId, useState } from 'react';
import { useRouter } from 'next/router';
import classNames from 'classnames';
import { useTranslation } from 'next-i18next';
import type { TestInProgress as Run } from '@/hooks/tests/useTestInProgress';
import type { UseLadder } from '@/hooks/tests/useLadder';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { errorMessage } from '@/lib/i18n/domain-errors';
import { LADDER_WINDOWS } from '@/lib/tests/ladder-start';
import {
  estimateText,
  type LadderRound,
  type LadderStep,
  type MarketingLadder,
} from '@/lib/tests/ladder-run';
import { BUTTON } from '@/components/ideas/PaidImageAction';
import { packageReady } from '@/lib/tests/test-in-progress';
import { GroupHandoff } from './GroupHandoff';
import { LadderEnd } from './LadderEnd';
import { LadderProgress } from './LadderProgress';
import { LadderNextRound } from './LadderNextRound';
import { LadderRoundResult, roundSentence } from './LadderRoundResult';
import { NoPackage, RoundSections, SECTION } from './RunSections';

/** The metric alone starts the line, so its first letter is a capital. */
const sentenceCase = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const OPEN_STEPS: readonly string[] = [
  'expressions',
  'elements',
  'rerun_top_two',
  'new_claims',
];
/** The step the address names, or none for a value that is not a step. */
function openStepOf(value: string | string[] | undefined): LadderStep | null {
  return typeof value === 'string' && OPEN_STEPS.includes(value)
    ? (value as LadderStep)
    : null;
}

/**
 * The ladder test's page (test ladder design §5.4-§5.11): the round that is
 * running (title, stage bar, the attribution to set in Meta, the round's own
 * sections and its result), what may follow, "Stop here", what the test
 * ended with, and the rounds before. Every number is the server's.
 */
export function LadderRun({
  run,
  ladder,
  end,
  takeHref,
  ideasHref,
}: {
  run: Run;
  ladder: MarketingLadder;
  end: UseLadder['end'];
  takeHref: string;
  /** The product's ad ideas page: new claims and the new ads' review are there. */
  ideasHref: string;
}) {
  const { t } = useTranslation('tests');
  const router = useRouter();
  const rounds = ladder.rounds;
  const latest = rounds[rounds.length - 1];
  const previous = rounds[rounds.length - 2];
  const round = run.round!;
  const ended = ladder.ended;
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [uncertain, setUncertain] = useState(false);

  async function see() {
    const outcome = await run.seeResult();
    setUncertain(outcome.kind === 'uncertain');
    setProblem(outcome.kind === 'refused' ? outcome.problem : null);
  }

  const windowLabel = (code: string) =>
    (LADDER_WINDOWS as string[]).includes(code)
      ? t(`ladder-window-${code}`)
      : code;
  const adNames = Object.fromEntries(
    (round.handoff?.entries ?? []).map((entry) => [
      entry.asset_version_id,
      entry.display_name ?? entry.ad_name,
    ])
  );
  const groups = run.progress?.comparisons.length ?? latest.groups.length;
  const latestHandoff = !ended && handoffOf(ladder, latest);
  const changedAfterStart = latest.qc_changed_after_start.length;

  // The next round opens inside its step card; which one is the address's
  // `next`, so a refresh or coming back from the ideas page keeps it open.
  // Only where the step cards are shown: not ended, a current result.
  const stepsShown = !ended && Boolean(latest.result) && latest.current;
  const openStep = stepsShown ? openStepOf(router.query.next) : null;
  const renderStep = stepsShown
    ? (step: LadderStep) => {
        if (step === 'end') return null;
        const open = openStep === step;
        const kind =
          step === 'elements' && latest.compares === 'elements'
            ? 'elements-again'
            : step;
        // Open or closed, the toggle is an outline button: the open card's
        // own paid button is the one black button there.
        return (
          <>
            <button
              type="button"
              className={classNames(BUTTON, 'min-h-11 w-full sm:w-auto')}
              aria-expanded={open}
              onClick={() => {
                const rest = { ...router.query };
                delete rest.next;
                delete rest.element;
                void router.replace(
                  {
                    pathname: router.pathname,
                    query: open ? rest : { ...rest, next: step },
                  },
                  undefined,
                  { shallow: true }
                );
              }}
            >
              {open ? t('ladder-step-close') : t(`ladder-step-open-${kind}`)}
            </button>
            {open && (
              <LadderNextRound
                ladder={ladder}
                step={step}
                run={run}
                takeHref={takeHref}
                ideasHref={ideasHref}
              />
            )}
          </>
        );
      }
    : undefined;

  const latestResult = (
    <div className={SECTION}>
      <LadderRoundResult
        round={latest}
        currency={ladder.currency}
        adNames={adNames}
        due={run.result!.mature}
        onSeeResult={() => void see()}
        seeing={run.busy}
        renderStep={renderStep}
        handoff={latestHandoff || undefined}
        next={
          ended
            ? undefined
            : {
                steps: ladder.next_steps,
                recommended: ladder.recommended_step ?? null,
              }
        }
      />
      {uncertain && (
        <p className="text-sm" role="status">
          {t('run-no-answer')}
        </p>
      )}
      {problem && (
        <p className="text-sm text-red-700 dark:text-red-300" role="alert">
          {errorMessage(t, problem)}
        </p>
      )}
    </div>
  );

  return (
    <div className="space-y-6" data-testid="ladder-run">
      <div className="space-y-1">
        <h2 className="text-xl font-bold sm:text-2xl">
          {ended
            ? t('ladder-progress-ended')
            : t(`ladder-round-${latest.compares}`, { ordinal: latest.ordinal })}
        </h2>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {groups > 0
            ? `${t(`ladder-groups-${latest.compares}`, { count: groups })} · ${t(`ladder-metric-${latest.metric}`)}`
            : sentenceCase(t(`ladder-metric-${latest.metric}`))}
        </p>
      </div>

      <LadderProgress ladder={ladder} />

      {ladder.execution_mode === 'mock' && (
        <p
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
          role="status"
          data-testid="ladder-mock"
        >
          {t('ladder-mock-note')}
        </p>
      )}

      {ended && <Standing ladder={ladder} />}

      {!ended && (
        <div
          className="space-y-1 rounded-xl border-2 border-sky-600 bg-sky-50 p-4 text-sky-950 dark:border-sky-400 dark:bg-sky-950 dark:text-sky-100"
          role="note"
          data-testid="ladder-attribution"
        >
          <p className="font-semibold">
            {t('ladder-run-attribution', {
              window: windowLabel(latest.attribution_window),
            })}
          </p>
          {previous &&
            previous.attribution_window !== latest.attribution_window && (
              <p className="font-semibold">
                {t('ladder-run-attribution-changed', {
                  previous: windowLabel(previous.attribution_window),
                })}
              </p>
            )}
        </div>
      )}

      {!ended && changedAfterStart > 0 && (
        <p
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
          role="status"
          data-testid="ladder-qc-changed"
        >
          {t('ladder-qc-changed', { count: changedAfterStart })}
        </p>
      )}

      {packageReady(round) ? (
        <RoundSections
          run={run}
          resultSection={latestResult}
          stepResultBody={
            latest.metric === 'cpa'
              ? undefined
              : t('ladder-run-step-result-body')
          }
          metric={latest.metric}
          ladder
        />
      ) : (
        <NoPackage round={round} takeHref={takeHref} Heading="h3" />
      )}

      {!ended && <LadderEnd onEnd={end} onEnded={() => void run.refresh()} />}

      <Earlier rounds={rounds.slice(0, -1).reverse()} ladder={ladder} />
    </div>
  );
}

/**
 * "Hand off to localization" for a round whose groups met the goal by orders
 * (step 3 design §5.4), or nothing. Which rounds those are is the standing's
 * to say. A group has one block on the page: under its round's result while
 * the test runs, under the standing once it has ended.
 */
function handoffOf(ladder: MarketingLadder, round: LadderRound) {
  const { standing } = ladder;
  if (
    standing.kind !== 'passed_by_orders' ||
    !standing.groups.some((group) => group.round_id === round.id)
  )
    return null;
  return (
    <GroupHandoff
      roundId={round.id}
      currency={ladder.currency}
      stamp={round.evaluation_id ?? ''}
    />
  );
}

/** What the test ended with, above the last round's result (design §5.11). */
function Standing({ ladder }: { ladder: MarketingLadder }) {
  const { t, i18n } = useTranslation('tests');
  const { t: tc } = useTranslation('common');
  const lang = i18n.language;
  const id = useId();
  const { standing } = ladder;
  const labels = standing.groups
    .map((group) => group.label)
    .join(tc('list-comma'));

  return (
    <section
      className={SECTION}
      aria-labelledby={`${id}-title`}
      data-testid="ladder-standing"
    >
      {standing.kind === 'passed_by_orders' && (
        <>
          <h3 id={`${id}-title`} className="text-lg font-semibold">
            {t('ladder-standing-passed')}
          </h3>
          <ul role="list" className="grid grid-cols-1 gap-3">
            {standing.groups.map((group) => (
              <li
                key={group.id}
                className="min-w-0 space-y-1 rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700"
              >
                <p className="break-words font-semibold">{group.label}</p>
                <p>
                  {t('ladder-result-cost-order', {
                    cost: estimateText(
                      'cpa',
                      group.estimate,
                      ladder.currency,
                      lang
                    ),
                  })}
                  {group.purchases != null &&
                    ` · ${t('run-result-orders', {
                      count: Number(group.purchases),
                      orders: group.purchases,
                    })}`}
                </p>
                {group.interval_low != null && group.interval_high != null && (
                  <p className="text-gray-600 dark:text-gray-400">
                    {t('ladder-result-interval', {
                      low: estimateText(
                        'cpa',
                        group.interval_low,
                        ladder.currency,
                        lang
                      ),
                      high: estimateText(
                        'cpa',
                        group.interval_high,
                        ladder.currency,
                        lang
                      ),
                    })}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {ladder.rounds.map((round) => (
            <Fragment key={round.id}>{handoffOf(ladder, round)}</Fragment>
          ))}
          <p className="text-sm">{t('ladder-standing-not-ready')}</p>
        </>
      )}
      {standing.kind === 'leading' && (
        <h3 id={`${id}-title`} className="text-lg font-semibold">
          {t(
            standing.metric === 'ctr'
              ? 'ladder-standing-leading-ctr'
              : 'ladder-standing-leading-adds',
            { labels }
          )}
        </h3>
      )}
      {standing.kind === 'none' && (
        <h3 id={`${id}-title`} className="text-lg font-semibold">
          {t('ladder-standing-none')}
        </h3>
      )}
    </section>
  );
}

/** The rounds before the latest, newest first: one fold each, its sentence on the summary, its group cards inside. */
function Earlier({
  rounds,
  ladder,
}: {
  rounds: LadderRound[];
  ladder: MarketingLadder;
}) {
  const { t } = useTranslation('tests');
  const { t: tc } = useTranslation('common');
  if (rounds.length === 0) return null;
  return (
    <section className="space-y-3" data-testid="ladder-earlier">
      <h3 className="text-lg font-semibold">{t('ladder-earlier-title')}</h3>
      <div className="space-y-3">
        {rounds.map((round) =>
          round.result ? (
            <details
              key={round.id}
              className="rounded-xl border border-gray-200 px-4 dark:border-gray-700"
              data-testid="ladder-earlier-round"
            >
              <summary className="flex min-h-11 cursor-pointer items-center font-semibold">
                {roundSentence(round, t, tc)}
              </summary>
              <div className="pb-4">
                <LadderRoundResult
                  round={round}
                  currency={ladder.currency}
                  due
                  showSentence={false}
                  handoff={ladder.ended ? undefined : handoffOf(ladder, round)}
                />
              </div>
            </details>
          ) : (
            <p
              key={round.id}
              className="rounded-xl border border-gray-200 px-4 py-3 text-sm font-semibold dark:border-gray-700"
              data-testid="ladder-earlier-round"
            >
              {t(`ladder-round-${round.compares}`, { ordinal: round.ordinal })}
            </p>
          )
        )}
      </div>
    </section>
  );
}
