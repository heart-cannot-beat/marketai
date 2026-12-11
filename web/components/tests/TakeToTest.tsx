import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'next-i18next';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { AdThumbnail } from '@/components/ideas/AdCard';
import { BUTTON } from '@/components/ideas/PaidImageAction';
import { useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import { useTestQuote } from '@/hooks/tests/useTestQuote';
import {
  problemParams,
  useProductTestInProgress,
  useTestStart,
} from '@/hooks/tests/useTestStart';
import env from '@/lib/env';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import {
  productViewHref,
  testHref,
  type WorkspaceProduct,
} from '@/lib/products/workspace-products';
import {
  emptyForm,
  formProblems,
  quoteQuery,
  type FieldProblem,
  type TakeToTestForm,
  type TestQuote,
} from '@/lib/tests/take-to-test';
import {
  type CommonForm,
  Defaults,
  DaysQuestion,
  LandingQuestion,
  MoneyInput,
  Question,
  SECTION,
  StartNotice,
} from './TakeFormParts';
import { LadderStart } from './LadderStart';
import { TestQuotePanel } from './TestQuotePanel';
import { TestStartProgress } from './TestStartProgress';

/**
 * "Take to test" (ADR 0019, design §5.11, #256): the kept ads of a product's
 * ideas become a test. Three questions (and the landing page when the
 * product has no link), the other defaults folded away, whether the money is
 * enough on the right, and one button "Start the test · at most $X". Once
 * started -- now, or earlier and the page opened again -- the screen follows
 * the checks to the ad package and its download.
 */
export function TakeToTest({ product }: { product: WorkspaceProduct }) {
  const { t } = useTranslation('tests');
  const { current } = useWorkspace();
  const projectId = product.ideas?.projectId;
  const inProgress = useProductTestInProgress(product.productId);
  const [testId, setTestId] = useState<string | null>(null);
  const [restarted, setRestarted] = useState<string | null>(null);
  const ideasHref = productViewHref(current.slug, product.productId, 'ideas');

  if (!projectId)
    return (
      <div className="space-y-3">
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t('take-no-ideas')}
        </p>
      </div>
    );

  const running =
    testId ?? (inProgress.testId !== restarted ? inProgress.testId : null);
  if (!testId && inProgress.loading)
    return (
      <div className="flex items-center gap-3 py-8" role="status">
        <span className="loading loading-spinner" aria-hidden="true" />
        <span className="text-sm">{t('take-loading')}</span>
      </div>
    );
  if (running)
    return (
      <TestStartProgress
        key={running}
        testId={running}
        ideasHref={ideasHref}
        runHref={testHref(current.slug, product.productId, running)}
        onRestart={() => {
          setRestarted(running);
          setTestId(null);
          void inProgress.refresh();
        }}
      />
    );
  const onStarted = (id: string) => {
    setTestId(id);
    void inProgress.refresh();
  };
  return env.testLadderEnabled ? (
    <LadderStart
      projectId={projectId}
      ideasHref={ideasHref}
      onStarted={onStarted}
    />
  ) : (
    <TakeToTestForm
      projectId={projectId}
      ideasHref={ideasHref}
      onStarted={onStarted}
    />
  );
}

function TakeToTestForm({
  projectId,
  ideasHref,
  onStarted,
}: {
  projectId: string;
  ideasHref: string;
  onStarted: (testId: string) => void;
}) {
  const { t } = useTranslation('tests');
  const ideas = useIdeasProject(projectId);
  const { detail } = ideas;
  const [form, setForm] = useState<TakeToTestForm>(() => emptyForm());
  const [touched, setTouched] = useState<Set<keyof TakeToTestForm>>(
    () => new Set()
  );
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startProblem, setStartProblem] = useState<
    ProblemDetails | null | undefined
  >(undefined);
  // Learned from the quotes: whether the product has a link of its own.
  const [landingAsked, setLandingAsked] = useState(false);
  const [productLinked, setProductLinked] = useState(false);

  const kept = useMemo(
    () => (detail?.ads ?? []).filter((item) => item.kept),
    [detail]
  );
  const keptIds = useMemo(
    () => kept.map((item) => item.asset_version_id),
    [kept]
  );
  const query = useMemo(() => quoteQuery(form), [form]);
  const quote = useTestQuote(
    projectId,
    query,
    `${detail?.revision ?? '-'}:${keptIds.join(',')}`
  );
  const { start } = useTestStart(projectId);
  const data = quote.kind === 'ok' ? quote.data : null;

  useEffect(() => {
    if (!data) return;
    if (data.unavailable_reason === 'landing_page_required')
      setLandingAsked(true);
    if (data.landing_page_source === 'product_link') setProductLinked(true);
  }, [data]);

  const landingQuestion = landingAsked && !productLinked;
  const problems = formProblems(form, landingQuestion);
  const ready = Object.keys(problems).length === 0 && query !== null;
  const checkHref = `${ideasHref}?check=1`;

  if (ideas.isLoading)
    return (
      <div className="flex items-center gap-3 py-8" role="status">
        <span className="loading loading-spinner" aria-hidden="true" />
        <span className="text-sm">{t('take-loading')}</span>
      </div>
    );
  if (ideas.failed || !detail)
    return (
      <div className="space-y-3">
        <p className="text-sm" role="alert">
          {t('take-problem')}
        </p>
        <button
          type="button"
          className={BUTTON}
          onClick={() => void ideas.refresh()}
        >
          {t('take-retry')}
        </button>
      </div>
    );
  if (kept.length === 0)
    return (
      <div className="space-y-3" data-testid="take-no-kept">
        <p className="text-sm">{t('take-no-kept')}</p>
        <GuardedLink href={ideasHref} className={BUTTON}>
          {t('take-back-to-ideas')}
        </GuardedLink>
      </div>
    );

  const change = (changes: Partial<TakeToTestForm>) => {
    setForm((previous) => ({ ...previous, ...changes }));
    setStartProblem(undefined);
  };
  const set = <K extends keyof CommonForm>(field: K, value: CommonForm[K]) =>
    change({ [field]: value });
  const touch = (field: keyof TakeToTestForm) =>
    setTouched((previous) => new Set(previous).add(field));
  const shown = (field: keyof TakeToTestForm): FieldProblem | undefined =>
    touched.has(field) ? problems[field] : undefined;

  async function onStart() {
    if (
      quote.kind !== 'ok' ||
      !quote.current ||
      !quote.data.available ||
      !query
    )
      return;
    setStarting(true);
    setStartProblem(undefined);
    try {
      const outcome = await start({
        quote: quote.data,
        query,
        assetVersionIds: keptIds,
      });
      if (outcome.kind === 'done') onStarted(outcome.data.id);
      else if (outcome.kind === 'uncertain') setStartProblem(null);
      else {
        const running = problemParams<{ test_id?: string }>(outcome.problem);
        if (outcome.problem.code === 'test_in_progress' && running?.test_id)
          onStarted(running.test_id);
        else setStartProblem(outcome.problem);
      }
    } finally {
      setStarting(false);
    }
  }

  async function refreshAll() {
    setStartProblem(undefined);
    await ideas.refresh();
    await quote.refresh();
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-xl font-bold sm:text-2xl">
          {t('take-title', { count: kept.length })}
        </h2>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t('take-intro')}
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <RoundQuestion quote={data} detail={detail} keptIds={keptIds} />
          <Question
            label={t('take-target-label')}
            help={t('take-target-help')}
            problem={shown('targetCost')}
          >
            {(id, described) => (
              <MoneyInput
                id={id}
                described={described}
                currency={data?.currency ?? (form.currency || 'USD')}
                value={form.targetCost}
                invalid={Boolean(shown('targetCost'))}
                onChange={(value) => set('targetCost', value)}
                onBlur={() => touch('targetCost')}
              />
            )}
          </Question>
          <Question
            label={t('take-budget-label')}
            help={t('take-budget-help')}
            problem={shown('roundBudget')}
          >
            {(id, described) => (
              <MoneyInput
                id={id}
                described={described}
                currency={data?.currency ?? (form.currency || 'USD')}
                value={form.roundBudget}
                invalid={Boolean(shown('roundBudget'))}
                onChange={(value) => set('roundBudget', value)}
                onBlur={() => touch('roundBudget')}
              />
            )}
          </Question>
          <DaysQuestion
            value={form.durationDays}
            problem={shown('durationDays')}
            onChange={(value) => {
              set('durationDays', value);
              touch('durationDays');
            }}
          />
          {landingQuestion && (
            <LandingQuestion
              value={form.landingPage}
              problem={problems.landingPage}
              onChange={(value) => set('landingPage', value)}
            />
          )}
          <Defaults
            open={defaultsOpen}
            onOpenChange={setDefaultsOpen}
            form={form}
            problems={problems}
            quote={data}
            detail={detail}
            landingInside={!landingQuestion}
            set={set}
            attribution={{
              value: form.attributionWindow,
              onChange: (value) => change({ attributionWindow: value }),
            }}
          />
        </div>
        <TestQuotePanel
          quote={quote}
          ready={ready}
          starting={starting}
          onStart={() => void onStart()}
          checkHref={checkHref}
          ideasHref={ideasHref}
          notice={
            startProblem !== undefined && (
              <StartNotice
                problem={startProblem}
                checkHref={checkHref}
                onRefresh={() => void refreshAll()}
              />
            )
          }
        />
      </div>
    </div>
  );
}

/** "What this round finds out": the quote's sentence and what it compares; the kept ads until then. */
function RoundQuestion({
  quote,
  detail,
  keptIds,
}: {
  quote: TestQuote | null;
  detail: IdeasDetail;
  keptIds: string[];
}) {
  const { t } = useTranslation('tests');
  const headline = (id: string) =>
    detail.ideas?.combinations.find(
      (c) =>
        c.id ===
        detail.ads.find((a) => a.asset_version_id === id)?.combination_id
    )?.headline ?? '';
  if (!quote?.question || quote.subjects.length === 0)
    return (
      <section className={SECTION} aria-labelledby="take-kept-label">
        <h3
          id="take-kept-label"
          className="text-sm font-semibold text-gray-600 dark:text-gray-400"
        >
          {t('take-kept-label')}
        </h3>
        <ul role="list" className="flex flex-wrap gap-2">
          {keptIds.map((id) => (
            <li key={id}>
              <AdThumbnail versionId={id} alt={headline(id)} />
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <section
      className={SECTION}
      aria-labelledby="take-question-label"
      data-testid="test-question"
    >
      <h3
        id="take-question-label"
        className="text-sm font-semibold text-gray-600 dark:text-gray-400"
      >
        {t('take-question-label')}
      </h3>
      <p className="text-lg font-bold leading-snug">{quote.question}</p>
      <ul role="list" className="grid gap-3 sm:grid-cols-2">
        {quote.subjects.map((subject) => (
          <li
            key={`${subject.angle_id}:${subject.expression_id ?? ''}:${subject.asset_version_ids.join(',')}`}
            className="space-y-2 rounded-lg border border-gray-200 p-3 dark:border-gray-700"
          >
            <p className="text-xs font-semibold text-gray-600 dark:text-gray-400">
              {t(`take-subject-${subject.kind}`)}
            </p>
            <p className="text-sm font-semibold">{subject.title}</p>
            <ul role="list" className="flex flex-wrap gap-2">
              {subject.asset_version_ids.map((id) => (
                <li key={id}>
                  <AdThumbnail versionId={id} alt={headline(id)} size="xs" />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
