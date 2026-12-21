import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { AdThumbnail } from '@/components/ideas/AdCard';
import { BUTTON } from '@/components/ideas/PaidImageAction';
import { useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import { useIdeasQc } from '@/hooks/ideas/useIdeasQc';
import { useLadderQuote } from '@/hooks/tests/useTestQuote';
import { problemParams, useLadderStart } from '@/hooks/tests/useTestStart';
import env from '@/lib/env';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import { passedIds } from '@/lib/ideas/qc';
import {
  emptyLadderForm,
  ladderFormProblems,
  ladderQuoteQuery,
  type LadderForm,
  type LadderQuote,
} from '@/lib/tests/ladder-start';
import { type FieldProblem, type FormProblems } from '@/lib/tests/take-to-test';
import { useStartProblem, type LeftOutPlace } from './LadderLeftOut';
import { LadderQuotePanel } from './LadderQuote';
import { LadderRounds } from './LadderRounds';
import {
  DaysQuestion,
  Defaults,
  type CommonForm,
  LandingQuestion,
  MoneyInput,
  Question,
  SECTION,
  StartNotice,
} from './TakeFormParts';

/** Refusals that mean the page showed something older than the server has. */
const LADDER_CHANGED = {
  codes: new Set(['ladder_quote_changed', 'stale_marketing_revision']),
  copy: 'ladder-changed',
};

/**
 * What keeps each passed ad from being used, or nothing, as one string.
 * Confirming a pass or a photo changes this alone, neither the ideas'
 * revision nor which ads passed (#383).
 */
function standing(detail: IdeasDetail | undefined, passed: string[]): string {
  const ids = new Set(passed);
  return JSON.stringify(
    (detail?.ads ?? [])
      .filter((item) => ids.has(item.asset_version_id))
      .map((item) => [
        item.asset_version_id,
        item.status,
        ...(item.reasons ?? []).map((reason) => reason.code),
      ])
  );
}

/**
 * The ladder's "take to test" (test ladder design §5.3, §5.9, §5.11, #323):
 * the ads that passed review become round 1, which compares claims. Four
 * questions (and the landing page when the product has no link), the three
 * rounds' plan and the whole test's cap, the quote on the right and one
 * button "Start the test · at most $X". Before any quote the page already
 * says what is missing: no ad has passed, or only one claim has.
 */
export function LadderStart({
  projectId,
  ideasHref,
  onStarted,
}: {
  projectId: string;
  ideasHref: string;
  onStarted: (testId: string) => void;
}) {
  const { t } = useTranslation('tests');
  const ideas = useIdeasProject(projectId, env.passIsCheckEnabled);
  const { detail } = ideas;
  const qc = useIdeasQc(projectId, detail, true);
  const [form, setForm] = useState<LadderForm>(() => emptyLadderForm());
  const [touched, setTouched] = useState<Set<keyof LadderForm>>(
    () => new Set()
  );
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  // A second click before the first has been answered starts nothing more.
  const busy = useRef(false);
  // Learned from the quotes: whether the product has a link of its own.
  const [landingAsked, setLandingAsked] = useState(false);
  const [productLinked, setProductLinked] = useState(false);

  const passed = useMemo(
    () => (detail ? Array.from(passedIds(detail, qc.states)).sort() : []),
    [detail, qc.states]
  );
  // Nothing is asked of the server until there is something to compare.
  const missing = qc.counts.passed === 0 || qc.counts.claims < 2;
  const blocked = !detail || qc.isLoading || qc.failed || missing;
  const query = useMemo(() => ladderQuoteQuery(form), [form]);
  // While passing is checking, one return to the page is one change for the
  // quote, though the ideas and the marks are two readings (#383).
  const [rereading, setRereading] = useState(false);
  const live =
    `${detail?.revision ?? '-'}:${passed.join(',')}` +
    (env.passIsCheckEnabled ? `:${standing(detail, passed)}` : '');
  const signature = useRef(live);
  if (!rereading) signature.current = live;
  const quote = useLadderQuote(
    projectId,
    blocked ? null : query,
    signature.current
  );
  const { start } = useLadderStart(projectId);

  // Workspace pages turn SWR's focus revalidation off, so this page reads
  // the ideas and the review marks again itself when the user comes back
  // (the review is often changed in another tab). The quote follows because
  // its signature changes; when the passed set is the same nothing else is
  // asked.
  const refreshers = useRef({ ideas: ideas.refresh, qc: qc.refresh });
  refreshers.current = { ideas: ideas.refresh, qc: qc.refresh };
  const reading = useRef(false);
  const reread = useCallback(() => {
    if (reading.current || document.visibilityState === 'hidden') return;
    reading.current = true;
    setRereading(env.passIsCheckEnabled);
    void Promise.all([refreshers.current.ideas(), refreshers.current.qc()])
      .catch(() => undefined)
      .finally(() => {
        reading.current = false;
        setRereading(false);
      });
  }, []);
  useEffect(() => {
    window.addEventListener('focus', reread);
    document.addEventListener('visibilitychange', reread);
    return () => {
      window.removeEventListener('focus', reread);
      document.removeEventListener('visibilitychange', reread);
    };
  }, [reread]);
  const data = quote.kind === 'ok' ? quote.data : null;
  const [startProblem, setStartProblem] = useStartProblem(data);
  const current = quote.kind === 'ok' && quote.current;
  // Once quoted, the title counts what round 1 carries: each way of telling's
  // original, not a version made to compare elements (#334).
  const tested =
    data && current && data.subjects.length > 0
      ? data.subjects.reduce(
          (sum, subject) => sum + subject.asset_version_ids.length,
          0
        )
      : qc.counts.passed;

  useEffect(() => {
    if (!data) return;
    if (data.unavailable_reason === 'landing_page_required')
      setLandingAsked(true);
    if (data.landing_page_source === 'product_link') setProductLinked(true);
  }, [data]);

  const landingQuestion = landingAsked && !productLinked;
  const problems = ladderFormProblems(form, landingQuestion);
  const ready =
    Object.keys(problems).length === 0 && query !== null && !blocked;
  const checkHref = `${ideasHref}?check=1`;

  if (ideas.isLoading || (detail && qc.isLoading))
    return (
      <div className="flex items-center gap-3 py-8" role="status">
        <span className="loading loading-spinner" aria-hidden="true" />
        <span className="text-sm">{t('take-loading')}</span>
      </div>
    );
  // While passing is checking, a reading that fails later leaves the last good
  // one and what is typed where they are (#383).
  if (!detail || (ideas.failed && !env.passIsCheckEnabled))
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
  if (qc.failed)
    return (
      <div className="space-y-3" data-testid="ladder-qc-failed">
        <p className="text-sm" role="alert">
          {t('ladder-qc-failed')}
        </p>
        <button
          type="button"
          className={BUTTON}
          onClick={() => void qc.refresh()}
        >
          {t('take-retry')}
        </button>
      </div>
    );

  const change = (changes: Partial<LadderForm>) => {
    setForm((previous) => ({ ...previous, ...changes }));
    setStartProblem(undefined);
  };
  const set = <K extends keyof CommonForm>(field: K, value: CommonForm[K]) =>
    change({ [field]: value });
  const touch = (field: keyof LadderForm) =>
    setTouched((previous) => new Set(previous).add(field));
  const shown = (field: keyof LadderForm): FieldProblem | undefined =>
    touched.has(field)
      ? (problems as FormProblems)[field as keyof FormProblems]
      : undefined;
  const currency = data?.currency ?? (form.currency || 'USD');
  const leftOut: LeftOutPlace | undefined = env.passIsCheckEnabled
    ? {
        projectId,
        productId: detail.product_id,
        ideasHref,
        canReject: true,
      }
    : undefined;

  async function onStart() {
    if (
      busy.current ||
      quote.kind !== 'ok' ||
      !quote.current ||
      !quote.data.available ||
      !query
    )
      return;
    busy.current = true;
    setStarting(true);
    setStartProblem(undefined);
    try {
      const outcome = await start({ quote: quote.data, query });
      if (outcome.kind === 'done') onStarted(outcome.data.id);
      else if (outcome.kind === 'uncertain') setStartProblem(null);
      else {
        const running = problemParams<{ test_id?: string }>(outcome.problem);
        if (outcome.problem.code === 'test_in_progress' && running?.test_id)
          onStarted(running.test_id);
        else {
          setStartProblem(outcome.problem);
          // The ideas that let it start are older than this refusal; the
          // quote follows them.
          if (leftOut && outcome.problem.code === 'ads_not_exportable')
            reread();
        }
      }
    } finally {
      busy.current = false;
      setStarting(false);
    }
  }

  /** Ideas, then the review marks, then the quote: each reads what the one before changed. */
  async function refreshAll() {
    setStartProblem(undefined);
    await ideas.refresh();
    await qc.refresh();
    await quote.refresh();
  }

  return (
    <div className="space-y-6" data-testid="ladder-start">
      <div className="space-y-1">
        <h2 className="text-xl font-bold sm:text-2xl">
          {qc.counts.passed === 0
            ? t('ladder-title-none')
            : t('ladder-title', { count: tested })}
        </h2>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t('ladder-intro')}
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <Claims
            quote={data}
            detail={detail}
            passed={passed}
            passedCount={qc.counts.passed}
            claimCount={qc.counts.claims}
            ideasHref={ideasHref}
          />
          <Question
            label={t('take-target-label')}
            help={t('ladder-target-help')}
            problem={shown('targetCost')}
          >
            {(id, described) => (
              <MoneyInput
                id={id}
                described={described}
                currency={currency}
                value={form.targetCost}
                invalid={Boolean(shown('targetCost'))}
                onChange={(value) => set('targetCost', value)}
                onBlur={() => touch('targetCost')}
              />
            )}
          </Question>
          <Question
            label={t('ladder-budget-label')}
            help={t('ladder-budget-help')}
            problem={shown('roundBudget')}
          >
            {(id, described) => (
              <MoneyInput
                id={id}
                described={described}
                currency={currency}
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
          <AddsQuestion
            tracked={form.addsToCartTracked}
            onChange={(value) => change({ addsToCartTracked: value })}
          />
          {landingQuestion && (
            <LandingQuestion
              value={form.landingPage}
              problem={problems.landingPage}
              onChange={(value) => set('landingPage', value)}
            />
          )}
          <LadderRounds
            quote={data}
            current={current}
            form={form}
            problems={problems}
            set={set}
          />
          <Defaults
            open={defaultsOpen}
            onOpenChange={setDefaultsOpen}
            form={form}
            problems={problems}
            quote={data}
            detail={detail}
            landingInside={!landingQuestion}
            set={set}
            ladder
          />
        </div>
        <LadderQuotePanel
          quote={quote}
          ready={ready}
          starting={starting}
          onStart={() => void onStart()}
          checkHref={checkHref}
          leftOut={leftOut}
          ideasHref={ideasHref}
          idle={
            missing
              ? t(
                  qc.counts.passed === 0
                    ? 'ladder-none-passed'
                    : 'ladder-one-claim'
                )
              : undefined
          }
          notice={
            startProblem !== undefined && (
              <StartNotice
                problem={startProblem}
                checkHref={checkHref}
                leftOut={leftOut}
                onRefresh={() => void refreshAll()}
                changed={LADDER_CHANGED}
              />
            )
          }
        />
      </div>
    </div>
  );
}

/**
 * What round 1 compares: the passed ads, a group per claim. Until a quote is
 * there the groups are the page's own (the ads that passed, by their claim);
 * the quote's groups replace them. When nothing, or only one claim, has
 * passed, it says so and where to put it right.
 */
function Claims({
  quote,
  detail,
  passed,
  passedCount,
  claimCount,
  ideasHref,
}: {
  quote: LadderQuote | null;
  detail: IdeasDetail;
  passed: string[];
  passedCount: number;
  claimCount: number;
  ideasHref: string;
}) {
  const { t } = useTranslation('tests');
  const groups = useMemo(() => {
    if (quote && quote.subjects.length > 0)
      return quote.subjects.map((subject) => ({
        key: `${subject.angle_id}:${subject.asset_version_ids.join(',')}`,
        title: subject.title,
        ids: subject.asset_version_ids,
      }));
    const chosen = new Set(passed);
    const byClaim = new Map<string, string[]>();
    for (const item of detail.ads) {
      if (!chosen.has(item.asset_version_id)) continue;
      const ids = byClaim.get(item.angle_id ?? '') ?? [];
      ids.push(item.asset_version_id);
      byClaim.set(item.angle_id ?? '', ids);
    }
    return Array.from(byClaim, ([angleId, ids]) => ({
      key: angleId,
      title:
        detail.ideas?.angles.find((angle) => angle.id === angleId)
          ?.proposition ?? '',
      ids,
    }));
  }, [quote, detail, passed]);
  const headline = (id: string) =>
    detail.ideas?.combinations.find(
      (c) =>
        c.id ===
        detail.ads.find((a) => a.asset_version_id === id)?.combination_id
    )?.headline ?? '';
  const back = (
    <GuardedLink href={ideasHref} className={BUTTON}>
      {t('take-back-to-ideas')}
    </GuardedLink>
  );
  return (
    <section className={SECTION} aria-labelledby="ladder-claims-label">
      <h3
        id="ladder-claims-label"
        className="text-sm font-semibold text-gray-600 dark:text-gray-400"
      >
        {t('take-question-label')}
      </h3>
      <p className="text-base font-semibold" data-testid="ladder-claims-note">
        {t('ladder-claims-note')}
      </p>
      {quote?.question && quote.subjects.length > 0 && (
        <p className="text-lg font-bold leading-snug">{quote.question}</p>
      )}
      {passedCount === 0 && (
        <div className="space-y-2" data-testid="ladder-none-passed">
          <p className="text-sm">{t('ladder-none-passed')}</p>
          {back}
        </div>
      )}
      {passedCount > 0 && claimCount < 2 && (
        <div className="space-y-2" data-testid="ladder-one-claim">
          <p className="text-sm">{t('ladder-one-claim')}</p>
          {back}
        </div>
      )}
      {groups.length > 0 && (
        <ul role="list" className="grid gap-3 sm:grid-cols-2">
          {groups.map((group) => (
            <li
              key={group.key}
              data-testid="ladder-group"
              className="space-y-2 rounded-lg border border-gray-200 p-3 dark:border-gray-700"
            >
              <p className="text-sm font-semibold">{group.title}</p>
              <p className="text-xs text-gray-600 dark:text-gray-400">
                {t('ladder-group-count', { count: group.ids.length })}
              </p>
              <ul role="list" className="flex flex-wrap gap-2">
                {group.ids.map((id) => (
                  <li key={id}>
                    <AdThumbnail versionId={id} alt={headline(id)} size="xs" />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** "Does your store record adds to cart?": picks what rounds 1 and 2 are judged by; fixed once the test starts. */
function AddsQuestion({
  tracked,
  onChange,
}: {
  tracked: boolean;
  onChange: (tracked: boolean) => void;
}) {
  const { t } = useTranslation('tests');
  const id = useId();
  const option = (value: boolean, label: string) => (
    <label
      className={classNames(
        'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-base',
        tracked === value
          ? 'border-gray-900 dark:border-gray-100'
          : 'border-gray-200 dark:border-gray-700'
      )}
    >
      <input
        type="radio"
        name={`${id}-adds`}
        className="radio"
        checked={tracked === value}
        onChange={() => onChange(value)}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <section className={SECTION}>
      <fieldset
        className="space-y-3"
        data-testid="ladder-adds-question"
        aria-describedby={`${id}-help`}
      >
        <legend className="text-base font-semibold">
          {t('ladder-adds-label')}
        </legend>
        <div className="flex flex-wrap gap-2">
          {option(true, t('ladder-adds-yes'))}
          {option(false, t('ladder-adds-no'))}
        </div>
        <p
          id={`${id}-help`}
          aria-live="polite"
          className="text-sm text-gray-600 dark:text-gray-400"
        >
          {tracked ? t('ladder-adds-help') : t('ladder-adds-no-note')}
        </p>
      </fieldset>
    </section>
  );
}
