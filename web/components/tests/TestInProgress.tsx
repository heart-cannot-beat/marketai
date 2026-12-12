import { useTranslation } from 'next-i18next';
import { BUTTON } from '@/components/ideas/PaidImageAction';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import {
  useTestInProgress,
  type TestInProgress as Run,
} from '@/hooks/tests/useTestInProgress';
import { useLadder } from '@/hooks/tests/useLadder';
import {
  productViewHref,
  takeToTestHref,
} from '@/lib/products/workspace-products';
import { moneyLabel } from '@/lib/tests/take-to-test';
import { packageReady } from '@/lib/tests/test-in-progress';
import { LadderRun } from './LadderRun';
import { NoPackage, RoundSections, SECTION } from './RunSections';
import { TestResult } from './TestResult';

/**
 * "Test in progress" (design §5.7–§5.9, §5.11, #257): a test once its ad
 * package is made. Three steps -- put the package in Meta, send the report
 * back and match the ads, read the result once it is due --, the report
 * upload, the numbers so far (not a conclusion), the round's schedule with
 * moving the start and ending early, what ran differently from the plan,
 * and the ads the ideas changed after the start. Every number is the
 * server's.
 */
export function TestInProgress({
  productId,
  testId,
}: {
  productId: string;
  testId: string;
}) {
  const { t } = useTranslation('tests');
  const { current } = useWorkspace();
  const run = useTestInProgress(testId);
  // Off (switch off) it asks for nothing: today's page, as it was.
  const ladder = useLadder(testId);
  const takeHref = takeToTestHref(current.slug, productId);

  if (run.loading || ladder.isLoading || ladder.failed) {
    // A ladder that cannot be read is a read problem too, never today's page.
    if ((run.loading && run.readProblem) || ladder.failed)
      return (
        <div className="space-y-3">
          <p className="text-sm" role="alert">
            {run.loading && run.readProblem?.code === 'marketing_test_not_found'
              ? t('run-not-found')
              : t('take-progress-problem')}
          </p>
          <button
            type="button"
            className={BUTTON}
            // The run's own re-read covers the ladder too (switch on).
            onClick={() => void run.refresh()}
          >
            {t('take-retry')}
          </button>
        </div>
      );
    return (
      <div className="flex items-center gap-3 py-8" role="status">
        <span className="loading loading-spinner" aria-hidden="true" />
        <span className="text-sm">{t('take-loading')}</span>
      </div>
    );
  }

  if (ladder.ladder)
    return (
      <LadderRun
        run={run}
        ladder={ladder.ladder}
        end={ladder.end}
        takeHref={takeHref}
        ideasHref={productViewHref(current.slug, productId, 'ideas')}
      />
    );

  const round = run.round!;
  if (!packageReady(round))
    return <NoPackage round={round} takeHref={takeHref} />;

  return <Running run={run} />;
}

function Running({ run }: { run: Run }) {
  const { t, i18n } = useTranslation('tests');
  const test = run.test!;
  const round = run.round!;
  const plan = test.plan_summary;
  const money = (value: string) =>
    moneyLabel(i18n.language, value, plan.currency);
  const closed = round.state === 'closed';

  const resultSection = (
    <div className={SECTION}>
      <TestResult run={run} />
    </div>
  );

  return (
    <div className="space-y-6" data-testid="test-in-progress">
      <div className="space-y-1">
        <h2 className="text-xl font-bold sm:text-2xl">
          {closed ? t('run-title-closed') : t('run-title')}
        </h2>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t('run-summary', {
            count: round.handoff?.entries.length ?? 0,
            target: money(plan.target_cost),
            budget: money(plan.round_budget),
            days: plan.duration_days,
          })}
        </p>
      </div>

      <RoundSections run={run} resultSection={resultSection} />
    </div>
  );
}
