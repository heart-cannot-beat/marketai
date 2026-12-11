import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { AdThumbnail } from '@/components/ideas/AdCard';
import { BUTTON, PRIMARY } from '@/components/ideas/PaidImageAction';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import type { TestInProgress as Run } from '@/hooks/tests/useTestInProgress';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { errorMessage } from '@/lib/i18n/domain-errors';
import type { TestRound } from '@/lib/tests/take-to-test';
import { checklist } from '@/lib/tests/test-in-progress';

import { ReportUpload } from './ReportUpload';
import { TestNumbers } from './TestNumbers';
import { TestSchedule } from './TestSchedule';
import { Step } from './TestStartProgress';

type Metric = ComponentProps<typeof TestNumbers>['metric'];

export const SECTION =
  'space-y-4 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900 sm:p-5';

/**
 * The parts of a round that is running, shared by the step-2 test page and
 * the ladder's page (test ladder F3.4): the card for a round without its
 * package, the three steps, the ads changed after the start, and the
 * package.
 */

/** The round has no ad package yet (or is closed): where to make or redo it. */
export function NoPackage({
  round,
  takeHref,
  Heading = 'h2',
}: {
  round: TestRound;
  takeHref: string;
  /** Under a page title of its own (the ladder's), this is a sub-heading. */
  Heading?: 'h2' | 'h3';
}) {
  const { t } = useTranslation('tests');
  return (
    <div className="space-y-3" data-testid="test-not-running">
      <Heading className="text-xl font-bold sm:text-2xl">
        {round.state === 'closed'
          ? t('take-closed')
          : t('run-no-package-title')}
      </Heading>
      {round.state !== 'closed' && (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t('run-no-package-body')}
        </p>
      )}
      <GuardedLink href={takeHref} className={PRIMARY}>
        {round.state === 'closed'
          ? t('run-take-again')
          : t('run-open-take-to-test')}
      </GuardedLink>
    </div>
  );
}

/**
 * Put the package in Meta, send the report back, read the result. A ladder's
 * adds-to-cart and click-rate rounds word step 3 without orders.
 */
export function RunSteps({
  run,
  resultBody,
}: {
  run: Run;
  /** What step 3 says before the result is due; default is today's. */
  resultBody?: string;
}) {
  const { t } = useTranslation('tests');
  const round = run.round!;
  const result = run.result!;
  const steps = checklist(round, result);
  return (
    <ol className="grid gap-3 sm:grid-cols-3" aria-label={t('run-steps')}>
      <Step
        number={1}
        title={t('run-step-run')}
        done={steps.done.run}
        active={steps.active === 'run'}
      >
        {steps.done.run ? t('run-step-run-done') : t('run-step-run-body')}
      </Step>
      <Step
        number={2}
        title={t('run-step-report')}
        done={steps.done.report}
        active={steps.active === 'report'}
      >
        {steps.done.report
          ? t('run-step-report-done')
          : t('run-step-report-body')}
      </Step>
      <Step
        number={3}
        title={t('run-step-result')}
        done={steps.done.result}
        active={steps.active === 'result'}
      >
        {result.mature
          ? t('run-step-result-due')
          : (resultBody ?? t('run-step-result-body'))}
      </Step>
    </ol>
  );
}

/**
 * What the round that is running shows, top to bottom (design §5.7-§5.9):
 * the steps, the ads changed after the start, the package, the report
 * upload, the numbers so far and the schedule. The result (`resultSection`,
 * the caller's own) sits above the package once it is due, below the
 * numbers before.
 */
export function RoundSections({
  run,
  resultSection,
  stepResultBody,
  metric,
  ladder,
}: {
  run: Run;
  resultSection: ReactNode;
  /** Step 3 before the result is due (a ladder's non-order rounds). */
  stepResultBody?: string;
  /** What the numbers so far are judged by; absent is today's orders. */
  metric?: Metric;
  /** A ladder round: the report upload words itself for it. */
  ladder?: boolean;
}) {
  const { t } = useTranslation('tests');
  const due = run.result!.mature;
  return (
    <>
      <RunSteps run={run} resultBody={stepResultBody} />

      <ChangedAds run={run} />

      {due && resultSection}

      <div className={SECTION}>
        <Package run={run} />
      </div>

      <div className={SECTION}>
        <h3 className="text-lg font-semibold">{t('run-report-title')}</h3>
        <ReportUpload run={run} ladder={ladder} />
      </div>

      <div className={SECTION}>
        <TestNumbers run={run} metric={metric} />
      </div>

      {!due && resultSection}

      <div className={SECTION}>
        <TestSchedule run={run} metric={metric} />
      </div>
    </>
  );
}

/**
 * The ads the ideas changed after the test started (design §5.8): the
 * running test keeps what it started on, but the Meta ad still shows the
 * old content, so the page suggests stopping it or making it again.
 */
export function ChangedAds({ run }: { run: Run }) {
  const { t } = useTranslation('tests');
  const id = useId();
  const changed = run.progress?.changed_ads ?? [];
  if (!changed.length) return null;
  const headlines = new Map(
    (run.round?.handoff?.entries ?? []).map((entry) => [
      entry.asset_version_id,
      entry.headline,
    ])
  );
  return (
    <section
      className="space-y-3 rounded-xl border border-amber-400 bg-amber-50 p-4 text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100 sm:p-5"
      aria-labelledby={`${id}-title`}
      role="alert"
      data-testid="changed-ads"
    >
      <h3 id={`${id}-title`} className="font-semibold">
        {t('run-changed-title', { count: changed.length })}
      </h3>
      <ul role="list" className="space-y-3">
        {changed.map((ad) => (
          <li key={ad.asset_version_id} className="flex items-start gap-3">
            <AdThumbnail
              versionId={ad.asset_version_id}
              alt={headlines.get(ad.asset_version_id) ?? ''}
              size="xs"
            />
            <div className="min-w-0 space-y-1 text-sm">
              <p className="break-words font-semibold">
                {headlines.get(ad.asset_version_id)}
              </p>
              {ad.changes.map((change) => (
                <p key={change}>{t(`run-changed-${change}`)}</p>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <p className="text-sm">{t('run-changed-advice')}</p>
    </section>
  );
}

/** Step 1: the ad package, still downloadable as the test started (design §5.8). */
export function Package({ run }: { run: Run }) {
  const { t } = useTranslation('tests');
  const id = useId();
  const entries = run.round?.handoff?.entries ?? [];
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [uncertain, setUncertain] = useState(false);

  async function download() {
    const outcome = await run.download();
    setUncertain(outcome.kind === 'uncertain');
    setProblem(outcome.kind === 'refused' ? outcome.problem : null);
    if (outcome.kind === 'done' && outcome.data.download_grant?.url)
      setUrl(outcome.data.download_grant.url);
  }

  return (
    <section className="space-y-3" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="text-lg font-semibold">
        {t('take-download-title', { count: entries.length })}
      </h3>
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {t('take-ready-next')}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={classNames(BUTTON, 'w-full sm:w-auto')}
          disabled={run.busy}
          onClick={() => void download()}
          data-testid="package-download"
        >
          {t('take-download')}
        </button>
        {url && (
          <a
            className="text-sm font-semibold underline"
            href={url}
            target="_blank"
            rel="noreferrer"
          >
            {t('take-download-open')}
          </a>
        )}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">
          {t('run-package-names')}
        </summary>
        <ul
          role="list"
          className="mt-2 divide-y divide-gray-200 border-y border-gray-200 dark:divide-gray-700 dark:border-gray-700"
        >
          {entries.map((entry) => (
            <Entry
              key={entry.entry_id}
              versionId={entry.asset_version_id}
              headline={entry.headline}
            >
              {t('take-ad-name', { name: entry.ad_name })}
            </Entry>
          ))}
        </ul>
      </details>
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
    </section>
  );
}

function Entry({
  versionId,
  headline,
  children,
}: {
  versionId: string;
  headline: string;
  children: ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 py-2">
      <AdThumbnail versionId={versionId} alt={headline} size="xs" />
      <div className="min-w-0 text-sm">
        <p className="truncate font-medium">{headline}</p>
        <p className="break-words text-xs text-gray-600 dark:text-gray-400">
          {children}
        </p>
      </div>
    </li>
  );
}
