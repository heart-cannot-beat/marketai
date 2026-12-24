import { useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { BUTTON } from '@/components/ideas/PaidImageAction';
import { LadderGroupCard } from '@/components/tests/LadderRoundResult';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useProductConclusion } from '@/hooks/tests/useProductConclusion';
import { errorMessage } from '@/lib/i18n/domain-errors';
import {
  productViewHref,
  testHref,
  type WorkspaceProduct,
} from '@/lib/products/workspace-products';
import { estimateText, LADDER_WHY } from '@/lib/tests/ladder-run';
import {
  findingStatusKey,
  localizationHref,
  waitingTestHref,
  type ConclusionFinding,
  type ConclusionHandoff,
  type ConclusionOpenRound,
  type ConclusionRound,
  type ConclusionTest,
  type ProductConclusion as Conclusion,
} from '@/lib/tests/product-conclusion';
import { dayLabel, moneyLabel } from '@/lib/tests/take-to-test';

const SECTION =
  'space-y-4 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900 sm:p-5';
const MUTED = 'text-gray-600 dark:text-gray-400';
const LINK =
  'inline-flex min-h-11 items-center font-semibold underline underline-offset-2';

const COMPARES_COPY: Record<ConclusionRound['compares'], string> = {
  claims: 'ladder-progress-claims',
  expressions: 'ladder-progress-expressions',
  elements: 'ladder-progress-elements',
  single: 'history-compare-single',
};

/** What a round still waiting says, and whether the test page has something to do. */
const OPEN_COPY: Record<ConclusionOpenRound['status'], string> = {
  ready: 'conclusion-round-ready',
  report_missing: 'conclusion-round-report-missing',
  waiting: 'conclusion-round-waiting',
};

/**
 * A product's Results view (step 3 design §5.2, #421): what the test shown
 * has found so far, each of its rounds with the groups it compared, what
 * can follow a pass, and every claim and way of telling the product's tests
 * have compared. Every number is the round's latest evaluation's; the page
 * computes none and reading it evaluates nothing. It holds links only: a
 * result is read and a handoff confirmed on the test page.
 */
export function ProductConclusion({ product }: { product: WorkspaceProduct }) {
  const { t, i18n } = useTranslation('tests');
  const { current } = useWorkspace();
  const slug = current.slug;
  const lang = i18n.language;
  const titleId = useId();
  const switchId = useId();
  const [testId, setTestId] = useState<string | undefined>(undefined);
  const { conclusion, loading, switching, failed, testMissing, refresh } =
    useProductConclusion(product.productId, testId);

  // The test chosen is gone (ended without a result, or another tab's list):
  // show the newest one that has a result instead.
  useEffect(() => {
    if (testMissing) setTestId(undefined);
  }, [testMissing]);

  let body: ReactNode;
  if (failed) {
    body = (
      <div className="space-y-3" role="alert">
        <p className="text-sm">{t('conclusion-problem')}</p>
        <button type="button" className={BUTTON} onClick={() => void refresh()}>
          {t('history-retry')}
        </button>
      </div>
    );
  } else if (loading || !conclusion) {
    body = (
      <div className="flex items-center gap-3 py-8" role="status">
        <span className="loading loading-spinner" aria-hidden="true" />
        <span className="text-sm">{t('conclusion-loading')}</span>
      </div>
    );
  } else if (!conclusion.test) {
    body = (
      <NothingYet
        conclusion={conclusion}
        slug={slug}
        productId={product.productId}
      />
    );
  } else {
    body = (
      <>
        <TestFound
          test={conclusion.test}
          href={testHref(slug, product.productId, conclusion.test.id)}
        />
        <AfterPass
          test={conclusion.test}
          slug={slug}
          href={testHref(slug, product.productId, conclusion.test.id)}
        />
        <Findings findings={conclusion.findings} />
      </>
    );
  }

  const tests = conclusion?.tests ?? [];
  const option = (item: Conclusion['tests'][number]) => {
    const text = t('conclusion-test-option', {
      day: dayLabel(lang, item.started_on),
      count: item.rounds,
    });
    return item.execution_mode === 'mock'
      ? t('conclusion-marked-mock', { text })
      : text;
  };

  return (
    <section
      className="space-y-6"
      aria-labelledby={titleId}
      data-testid="product-conclusion"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <h2 id={titleId} className="text-xl font-bold sm:text-2xl">
          {t('conclusion-title')}
        </h2>
        {conclusion?.test && tests.length > 1 && (
          <div className="min-w-0 space-y-1">
            <label htmlFor={switchId} className="sr-only">
              {t('conclusion-switch-label')}
            </label>
            <select
              id={switchId}
              className="select select-bordered min-h-11 w-full max-w-full sm:w-auto"
              // The one asked for, while it is still being read.
              value={testId ?? conclusion.test.id}
              onChange={(event) => setTestId(event.target.value)}
              data-testid="conclusion-switch"
            >
              {tests.map((item) => (
                <option key={item.id} value={item.id}>
                  {option(item)}
                </option>
              ))}
            </select>
            {switching && (
              <p
                className={classNames('text-sm', MUTED)}
                role="status"
                data-testid="conclusion-switching"
              >
                {t('conclusion-loading')}
              </p>
            )}
          </div>
        )}
        {conclusion?.test && tests.length === 1 && (
          <p
            className={classNames('text-sm', MUTED)}
            data-testid="conclusion-only-test"
          >
            {option(tests[0])}
          </p>
        )}
      </div>
      <div
        className={classNames('space-y-6', switching && 'opacity-60')}
        aria-busy={switching}
        data-testid="conclusion-body"
      >
        {body}
      </div>
    </section>
  );
}

/** The three ways a product has nothing to show yet (design §5.2). */
function NothingYet({
  conclusion,
  slug,
  productId,
}: {
  conclusion: Conclusion;
  slug: string;
  productId: string;
}) {
  const { t, i18n } = useTranslation('tests');
  const waiting = conclusion.waiting;
  let text: string;
  let href: string;
  let label: string;
  if (conclusion.empty === 'waiting' && waiting) {
    text = t(OPEN_COPY[waiting.status], {
      ordinal: waiting.ordinal,
      day: dayLabel(i18n.language, waiting.result_date),
    });
    href = waitingTestHref(slug, productId, waiting);
    label = t(
      waiting.status === 'ready'
        ? 'conclusion-see-result'
        : 'conclusion-open-running'
    );
  } else if (conclusion.empty === 'none_reported') {
    text = t('conclusion-empty-none-reported');
    href = productViewHref(slug, productId, 'tests');
    label = t('conclusion-open-history');
  } else {
    text = t('conclusion-empty-no-tests');
    href = productViewHref(slug, productId, 'ideas');
    label = t('history-open-ideas');
  }
  return (
    <div
      className={SECTION}
      data-testid="conclusion-empty"
      data-empty={conclusion.empty ?? 'no_tests'}
    >
      <p className="max-w-prose text-sm">{text}</p>
      <GuardedLink
        href={href}
        className={classNames(BUTTON, 'w-full sm:w-auto')}
      >
        {label}
      </GuardedLink>
    </div>
  );
}

/** The sentence for the whole test, then each of its rounds, newest first. */
function TestFound({ test, href }: { test: ConclusionTest; href: string }) {
  const { t, i18n } = useTranslation('tests');
  const { t: tc } = useTranslation('common');
  const lang = i18n.language;
  const id = useId();
  const { summary } = test;
  const cost = (value: string | null | undefined) =>
    estimateText('cpa', value, test.currency, lang);
  const target = moneyLabel(lang, test.target_cost, test.currency);
  const labels = summary.groups.map((g) => g.label).join(tc('list-comma'));
  const anyRead = test.rounds.some((round) => round.status === 'read');
  // The same group can pass in two rounds: then each line says which round.
  const severalRounds =
    new Set(summary.groups.map((group) => group.round_id)).size > 1;
  const inRound = (text: string, ordinal: number) =>
    severalRounds ? t('conclusion-in-round', { text, ordinal }) : text;

  let sentence: string;
  let passedList: ReactNode = null;
  if (summary.kind === 'passed_by_orders' && summary.groups.length === 1) {
    const [group] = summary.groups;
    sentence =
      group.interval_low != null && group.interval_high != null
        ? t('conclusion-summary-passed', {
            label: group.label,
            low: cost(group.interval_low),
            high: cost(group.interval_high),
            target,
          })
        : t('conclusion-summary-passed-no-range', {
            label: group.label,
            cost: cost(group.estimate),
            target,
          });
  } else if (summary.kind === 'passed_by_orders') {
    sentence = t('conclusion-summary-passed-many', {
      count: summary.groups.length,
      target,
    });
    // The server lists them from the lowest cost per order up.
    passedList = (
      <ul role="list" className="list-disc space-y-1 pl-5 text-sm">
        {summary.groups.map((group) => (
          <li key={`${group.round_id}:${group.id}`} className="break-words">
            {inRound(
              group.interval_low != null && group.interval_high != null
                ? t('conclusion-summary-passed-item', {
                    label: group.label,
                    low: cost(group.interval_low),
                    high: cost(group.interval_high),
                  })
                : t('conclusion-summary-passed-item-no-range', {
                    label: group.label,
                    cost: cost(group.estimate),
                  }),
              group.ordinal
            )}
          </li>
        ))}
      </ul>
    );
  } else if (summary.kind === 'leading') {
    sentence = t(
      summary.metric === 'ctr'
        ? 'conclusion-summary-leading-ctr'
        : 'conclusion-summary-leading-adds',
      { labels }
    );
  } else if (summary.kind === 'not_clear') {
    sentence =
      summary.remaining != null
        ? t('conclusion-summary-not-clear', { count: summary.remaining })
        : t('conclusion-summary-not-clear-plain');
  } else if (summary.kind === 'none_passed') {
    sentence = t('conclusion-summary-none-passed');
  } else if (test.ended && !test.open_round) {
    sentence = t('conclusion-summary-none-ended');
  } else {
    // An ended test whose last round can still be read has not said its last word.
    sentence = t(
      anyRead
        ? 'conclusion-summary-none-so-far'
        : 'conclusion-summary-none-running'
    );
  }

  const open = test.open_round;
  return (
    <>
      <section
        className={SECTION}
        aria-labelledby={`${id}-summary`}
        data-testid="conclusion-summary"
        data-kind={summary.kind}
      >
        {test.execution_mode === 'mock' && (
          <p
            className="rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900 dark:text-amber-100"
            role="status"
            data-testid="conclusion-mock"
          >
            {t('ladder-mock-note')}
          </p>
        )}
        <h3
          id={`${id}-summary`}
          className="break-words text-lg font-semibold"
          data-testid="conclusion-sentence"
        >
          {sentence}
        </h3>
        {passedList}
        {open && (
          <p className="text-sm" data-testid="conclusion-open-round">
            {t(OPEN_COPY[open.status], {
              ordinal: open.ordinal,
              day: dayLabel(lang, open.result_date),
            })}
          </p>
        )}
        <p className={classNames('text-sm', MUTED)}>{t('conclusion-scope')}</p>
        <GuardedLink
          href={href}
          className={LINK}
          data-testid="conclusion-open-test"
        >
          {t(
            test.ended ? 'conclusion-open-test-ended' : 'conclusion-open-test'
          )}
        </GuardedLink>
      </section>

      <section
        className="space-y-3"
        aria-labelledby={`${id}-rounds`}
        data-testid="conclusion-rounds"
      >
        <h3 id={`${id}-rounds`} className="text-lg font-semibold">
          {t('conclusion-rounds-title')}
        </h3>
        <ul role="list" className="space-y-3">
          {test.rounds.map((round) => (
            <RoundFound
              key={round.id}
              round={round}
              currency={test.currency}
              href={href}
            />
          ))}
        </ul>
      </section>
    </>
  );
}

/** One round: what it compared and how, its sentence, and one card per group. */
function RoundFound({
  round,
  currency,
  href,
}: {
  round: ConclusionRound;
  currency: string;
  href: string;
}) {
  const { t, i18n } = useTranslation('tests');
  const { t: tc } = useTranslation('common');
  const lang = i18n.language;
  const names = (groups: ConclusionRound['groups']) =>
    groups.map((group) => group.label).join(tc('list-comma'));

  let sentence: string;
  if (round.status !== 'read') {
    sentence =
      round.status === 'no_result'
        ? t('conclusion-round-no-result')
        : t(OPEN_COPY[round.status], {
            ordinal: round.ordinal,
            day: dayLabel(lang, round.result_date),
          });
  } else if (round.result === 'winner') {
    sentence = t('conclusion-round-winner', {
      labels: names(round.groups.filter((g) => g.outcome === 'won')),
    });
  } else if (round.result === 'passed') {
    sentence = t('conclusion-round-passed', {
      labels: names(round.groups.filter((g) => g.goal === 'meets_goal')),
    });
  } else if (round.result === 'none_passed') {
    sentence = t('conclusion-round-none-passed');
  } else {
    sentence = t('conclusion-round-no-conclusion');
  }
  const why =
    round.status === 'read' &&
    round.result === 'no_conclusion' &&
    round.why_not_separated &&
    LADDER_WHY.includes(round.why_not_separated)
      ? t(`ladder-why-${round.why_not_separated}`)
      : null;

  return (
    <li
      className={SECTION}
      data-testid="conclusion-round"
      data-status={round.status}
    >
      <div className="space-y-1">
        <h4 className="break-words font-semibold">
          {t('conclusion-round-heading', {
            ordinal: round.ordinal,
            compares: t(COMPARES_COPY[round.compares]),
            metric: t(`ladder-metric-${round.metric}`),
            window: t(`ladder-window-${round.attribution_window}`),
            start: dayLabel(lang, round.start_date),
            end: dayLabel(lang, round.end_date),
          })}
        </h4>
        <p
          className="break-words text-sm"
          data-testid="conclusion-round-sentence"
        >
          {sentence}
        </p>
        {why && <p className="text-sm">{why}</p>}
        {round.outdated && (
          <p
            className={classNames('text-sm', MUTED)}
            data-testid="conclusion-round-outdated"
          >
            {t('conclusion-round-outdated')}
          </p>
        )}
      </div>
      {round.status === 'ready' && (
        <GuardedLink href={href} className={LINK}>
          {t('conclusion-see-result')}
        </GuardedLink>
      )}
      {round.groups.length > 0 && (
        <ul role="list" className="grid grid-cols-1 gap-3">
          {round.groups.map((group) => (
            <LadderGroupCard
              key={group.id}
              group={group}
              metric={round.metric}
              currency={currency}
              showAds={false}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** What can follow a pass: Localization for each group that passed, and scaling, which cannot yet. */
function AfterPass({
  test,
  slug,
  href,
}: {
  test: ConclusionTest;
  slug: string;
  href: string;
}) {
  const { t } = useTranslation('tests');
  const { t: tc } = useTranslation('common');
  const id = useId();
  const leading = test.summary.kind === 'leading' ? test.summary : null;
  const mock = test.execution_mode === 'mock';
  const severalRounds =
    new Set(test.handoffs.map((handoff) => handoff.round_id)).size > 1;
  const reason = (handoff: ConclusionHandoff) =>
    errorMessage(tc, {
      code: handoff.reason,
      params: (handoff.params ?? undefined) as
        | Record<string, unknown>
        | undefined,
    });

  const row = (handoff: ConclusionHandoff) => {
    const label = handoff.label;
    switch (handoff.state) {
      case 'can_hand_off':
        return (
          <>
            <p className="break-words">
              {t('conclusion-handoff-can', { label })}
            </p>
            <GuardedLink href={href} className={LINK}>
              {t('conclusion-handoff-confirm')}
            </GuardedLink>
          </>
        );
      case 'handed_off':
        return (
          <>
            <p className="break-words">
              {t('conclusion-handoff-done', { label, count: handoff.handed })}
            </p>
            {handoff.available > 0 && (
              <p className="break-words">
                {t('conclusion-handoff-more', { count: handoff.available })}
              </p>
            )}
            <div className="flex flex-wrap gap-x-4">
              {handoff.decision_id && (
                <GuardedLink
                  href={localizationHref(slug, handoff.decision_id)}
                  className={LINK}
                >
                  {t('handoff-open-localization')}
                </GuardedLink>
              )}
              {handoff.available > 0 && (
                <GuardedLink href={href} className={LINK}>
                  {t('conclusion-handoff-confirm')}
                </GuardedLink>
              )}
            </div>
          </>
        );
      case 'needs_reconfirm':
        return (
          <>
            <p className="break-words">
              {t('conclusion-handoff-reconfirm', {
                label,
                reason: reason(handoff),
              })}
            </p>
            {handoff.handed > 0 && (
              <p className="break-words">
                {t('conclusion-handoff-still', { count: handoff.handed })}
              </p>
            )}
            <div className="flex flex-wrap gap-x-4">
              <GuardedLink href={href} className={LINK}>
                {t('conclusion-handoff-confirm')}
              </GuardedLink>
              {handoff.handed > 0 && handoff.decision_id && (
                <GuardedLink
                  href={localizationHref(slug, handoff.decision_id)}
                  className={LINK}
                >
                  {t('handoff-open-localization')}
                </GuardedLink>
              )}
            </div>
          </>
        );
      default:
        return (
          <p className="break-words">
            {t('conclusion-handoff-cannot', { label, reason: reason(handoff) })}
          </p>
        );
    }
  };

  return (
    <section
      className={SECTION}
      aria-labelledby={`${id}-title`}
      data-testid="conclusion-after-pass"
    >
      <h3 id={`${id}-title`} className="text-lg font-semibold">
        {t('conclusion-next-title')}
      </h3>
      <dl className="space-y-4 text-sm">
        <div className="space-y-2" data-testid="conclusion-localization">
          <dt className="font-semibold">{t('conclusion-next-localization')}</dt>
          {mock && (
            <dd className="break-words" data-testid="conclusion-handoff-mock">
              {t('conclusion-handoff-mock')}
            </dd>
          )}
          {!mock &&
            test.handoffs.map((handoff) => (
              <dd
                key={`${handoff.round_id}:${handoff.group_id}`}
                className="min-w-0 space-y-1"
                data-testid="conclusion-handoff"
                data-state={handoff.state}
              >
                {severalRounds && (
                  <p className={MUTED}>
                    {t('conclusion-handoff-round', {
                      ordinal: handoff.ordinal,
                    })}
                  </p>
                )}
                {row(handoff)}
              </dd>
            ))}
          {!mock && test.handoffs.length === 0 && (
            <dd className="break-words" data-testid="conclusion-no-handoff">
              {leading
                ? t(
                    leading.metric === 'ctr'
                      ? 'conclusion-handoff-leading-ctr'
                      : 'conclusion-handoff-leading-adds',
                    {
                      labels: leading.groups
                        .map((group) => group.label)
                        .join(tc('list-comma')),
                    }
                  )
                : t('conclusion-handoff-none')}
            </dd>
          )}
        </div>
        <div className="space-y-2" data-testid="conclusion-scale">
          <dt className="font-semibold">{t('conclusion-next-scale')}</dt>
          <dd className="space-y-1">
            <p>{t('conclusion-scale-not-yet')}</p>
            <ul role="list" className="list-disc space-y-1 pl-5">
              <li className="break-words">
                {t(
                  mock
                    ? 'conclusion-scale-reason-mock'
                    : test.summary.kind === 'passed_by_orders'
                      ? 'conclusion-scale-reason-once'
                      : 'conclusion-scale-reason-none'
                )}
              </li>
              <li className="break-words">
                {t('conclusion-scale-reason-meta')}
              </li>
            </ul>
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** Every claim and way of telling the product's tests have compared, newest first. */
function Findings({ findings }: { findings: ConclusionFinding[] }) {
  const { t, i18n } = useTranslation('tests');
  const id = useId();
  const source = (finding: ConclusionFinding) => {
    const text = t('conclusion-finding-source', {
      day: dayLabel(i18n.language, finding.started_on),
      ordinal: finding.ordinal,
    });
    // Example data is never left looking like a real result.
    return finding.execution_mode === 'mock'
      ? t('conclusion-marked-mock', { text })
      : text;
  };
  return (
    <section
      className={SECTION}
      aria-labelledby={`${id}-title`}
      data-testid="conclusion-findings"
    >
      <div className="space-y-1">
        <h3 id={`${id}-title`} className="text-lg font-semibold">
          {t('conclusion-findings-title')}
        </h3>
        <p className={classNames('max-w-prose text-sm', MUTED)}>
          {t(
            findings.length > 0
              ? 'conclusion-findings-intro'
              : 'conclusion-findings-empty'
          )}
        </p>
      </div>
      {findings.length > 0 && (
        <ul
          role="list"
          className="divide-y divide-gray-200 text-sm dark:divide-gray-700"
        >
          {findings.map((finding, index) => (
            <li
              // The same claim compared twice is two lines.
              key={`${finding.round_id}:${index}`}
              className="flex min-w-0 flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:gap-4"
              data-testid="conclusion-finding"
            >
              <span className={classNames('shrink-0 sm:w-24', MUTED)}>
                {t(`conclusion-finding-${finding.kind}`)}
              </span>
              <span className="min-w-0 flex-1 break-words font-semibold">
                {finding.label}
              </span>
              <span className="shrink-0 sm:w-28">
                {t(findingStatusKey(finding))}
              </span>
              <span
                className={classNames('sm:w-64 sm:text-right', MUTED)}
                data-testid="conclusion-finding-source"
              >
                {source(finding)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
