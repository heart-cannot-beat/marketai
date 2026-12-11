import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSWRConfig } from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import { IDEAS_POLL_MS, ideasProjectKey } from '@/hooks/ideas/useIdeasProject';
import { useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import { useLadderGenerationQuote } from '@/hooks/tests/useLadderNext';
import { useRunner, type TestCommandOutcome } from '@/hooks/tests/useTestStart';
import type { QuoteState } from '@/hooks/tests/useTestQuote';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import {
  generationQueryOf,
  makeMode,
  picturesToMake,
  type GenerationQuote,
  type LadderElement,
  type MakeMode,
} from '@/lib/tests/ladder-next';

export type MakeStage =
  | 'idle'
  | 'drafting'
  | 'preparing'
  | 'making'
  | 'waiting'
  | 'checking'
  | 'done'
  | 'stopped';

export interface LadderMake {
  /** What exists already: the quote read with count 0. */
  zero: QuoteState<GenerationQuote>;
  /** The quote the button shows. */
  quote: QuoteState<GenerationQuote>;
  /** Null until `zero` is a quote that can be acted on. */
  mode: MakeMode | null;
  /** The claim the new pictures are for, as the ideas name it. */
  claimName: string | null;
  stage: MakeStage;
  made: { done: number; total: number };
  /** Pictures that are still missing after the last pass. */
  missing: number;
  problem: ProblemDetails | null;
  /** The last command got no answer; clicking again repeats it. */
  uncertain: boolean;
  run: () => Promise<void>;
}

type Drafts = components['schemas']['IdeasGenerationDrafts'];
type Addition = components['schemas']['IdeasAddition'];
type CallSummary = components['schemas']['IdeasCallSummary'];
type Preview = components['schemas']['GenerationPreviewDetail'];
type Provider = components['schemas']['PrepareIdeasGeneration']['provider'];

/** A pass that cannot go on: why, or that no answer arrived. */
class Stop extends Error {
  constructor(
    readonly problem: ProblemDetails | null,
    readonly uncertain = false
  ) {
    super('ladder-make-stopped');
  }
}

/** The page was left; nothing more is read or shown. */
class Gone extends Error {}

function problemOf(code: string): ProblemDetails {
  return {
    type: 'about:blank',
    title: '',
    status: 409,
    detail: '',
    instance: '',
    code,
    trace_id: '',
    retryable: false,
    field_errors: [],
  };
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const BUSY = new Set(['queued', 'running']);
const NO_MAKE: { done: number; total: number } = { done: 0, total: 0 };

function missingOf(quote: GenerationQuote): number {
  return quote.kind === 'elements'
    ? (quote.versions ?? []).reduce(
        (sum, version) => sum + version.missing_from.length,
        0
      )
    : quote.ways_of_telling.reduce((sum, way) => sum + way.missing, 0);
}

/** What the quotes read: the ideas' revision, ads, pictures on the way and drafting call. */
function signatureOf(detail: IdeasDetail | undefined): string {
  if (!detail) return '';
  const call = detail.latest_call;
  return [
    detail.revision,
    detail.ads.length,
    detail.pending
      .map((item) => `${item.combination_id}:${item.state}`)
      .join(','),
    call ? `${call.id}:${call.state}` : '-',
  ].join('|');
}

/**
 * One click makes the next round's pictures (test ladder design §5.5-§5.7):
 * draft the new ways of telling or element versions, prepare the image
 * drafts, make each picture, wait for them and start the automatic checks.
 * Each step is worked out from what the server holds now, nothing is
 * remembered on the page; it never starts a second pass by itself. Every
 * call uses the picture quote's execution mode, so a Controlled Mock ladder
 * never touches a real provider.
 */
export function useLadderMake(
  ladder: MarketingLadder,
  kind: 'expressions' | 'elements',
  element: LadderElement | null,
  count: number
): LadderMake {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const { mutate } = useSWRConfig();
  const runCommand = useRunner();
  const testId = ladder.test_id;
  const projectId = ladder.source_project_id;
  const slug = current.slug;
  const ideas = useIdeasProject(projectId);
  const detail = ideas.detail;
  const signature = useMemo(() => signatureOf(detail), [detail]);

  const askable = kind === 'expressions' || element !== null;
  const zero = useLadderGenerationQuote(
    testId,
    askable ? { kind, count: 0, element } : null,
    signature
  );
  const mode: MakeMode | null =
    zero.kind === 'ok' && zero.data.available
      ? makeMode(kind, zero.data)
      : null;
  const asked =
    askable && mode === 'fresh' && count > 0 ? { kind, count, element } : null;
  const second = useLadderGenerationQuote(testId, asked, signature);
  const quote = mode === 'fresh' && asked ? second : zero;

  const claimId = quote.kind === 'ok' ? quote.data.claim_id : null;
  const claimName =
    (claimId &&
      detail?.ideas?.angles.find((angle) => angle.id === claimId)
        ?.proposition) ||
    null;

  const [stage, setStage] = useState<MakeStage>('idle');
  const [made, setMade] = useState(NO_MAKE);
  const [missing, setMissing] = useState(0);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [uncertain, setUncertain] = useState(false);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const busy = useRef(false);
  // The latest of what a pass starts from, read when it is clicked.
  const latest = useRef({ quote, mode, detail, kind, element, count });
  latest.current = { quote, mode, detail, kind, element, count };

  const run = useCallback(async () => {
    if (busy.current) return;
    const start = latest.current;
    if (
      start.quote.kind !== 'ok' ||
      !start.quote.data.available ||
      !start.mode ||
      start.mode === 'done'
    )
      return;
    busy.current = true;
    const executionMode = start.quote.data.execution_mode;
    const show = <T>(apply: () => T) => {
      if (!alive.current) throw new Gone();
      apply();
    };
    const stageTo = (next: MakeStage) => show(() => setStage(next));

    /** A read or command's answer, or the stop it means. */
    const answer = async <T>(
      send: () => Promise<{ kind: string }>
    ): Promise<T> => {
      let result: { kind: string };
      try {
        result = await send();
      } catch {
        throw new Stop(null, true);
      }
      if (!alive.current) throw new Gone();
      if (result.kind === 'ok' || result.kind === 'created')
        return (result as unknown as { data: T }).data;
      if (result.kind === 'accepted')
        return (result as unknown as { data: T }).data;
      if (result.kind === 'problem')
        throw new Stop(
          (result as unknown as { problem: ProblemDetails }).problem
        );
      throw new Stop(null, true);
    };
    const settle = <T>(outcome: TestCommandOutcome<T>): T => {
      if (!alive.current) throw new Gone();
      if (outcome.kind === 'done') return outcome.data;
      if (outcome.kind === 'refused') throw new Stop(outcome.problem);
      throw new Stop(null, true);
    };
    const readIdeas = async (): Promise<IdeasDetail> => {
      const data = await answer<IdeasDetail>(() =>
        gateway.getMarketingIdeas({ workspaceSlug: slug, projectId })
      );
      await mutate(
        ideasProjectKey(current.workspaceId, projectId),
        { detail: data },
        { revalidate: false }
      );
      return data;
    };
    const readZero = async (): Promise<GenerationQuote> => {
      const data = await answer<GenerationQuote>(() =>
        gateway.getMarketingLadderGenerationQuote({
          workspaceSlug: slug,
          testId,
          answers: generationQueryOf({
            kind: start.kind,
            count: 0,
            element: start.element,
          }),
        })
      );
      if (!data.available)
        throw new Stop(problemOf(data.unavailable_reason ?? 'ideas_not_ready'));
      return data;
    };
    /** Reads the ideas now and every few seconds until `done` holds. */
    const waitIdeas = async (
      done: (detail: IdeasDetail) => boolean
    ): Promise<IdeasDetail> => {
      for (;;) {
        const read = await readIdeas();
        if (done(read)) return read;
        await sleep(IDEAS_POLL_MS);
        if (!alive.current) throw new Gone();
      }
    };

    try {
      show(() => {
        setProblem(null);
        setUncertain(false);
        setMissing(0);
        setMade(NO_MAKE);
      });

      if (start.mode === 'fresh' && start.count > 0) {
        stageTo('drafting');
        const before = start.detail;
        if (!before) throw new Stop(null, true);
        let quoteHash = '';
        if (executionMode !== 'mock') {
          const capabilities = await answer<
            components['schemas']['PlannerCapabilities']
          >(() => gateway.getMarketingCapabilities({ workspaceSlug: slug }));
          if (!capabilities.paid.available)
            throw new Stop(
              problemOf(
                capabilities.paid.unavailable_reason ?? 'planner_unavailable'
              )
            );
          quoteHash = capabilities.paid.quote_hash;
        }
        const quoted = start.quote.data;
        // `note` and (for versions) `executions` stay at their server defaults.
        const addition = (
          start.kind === 'elements'
            ? {
                kind: 'element_versions',
                angle_id: quoted.claim_id ?? '',
                expression_id: quoted.expression_id ?? '',
                element: start.element ?? 'scene',
                count: start.count,
              }
            : {
                kind: 'expression',
                angle_id: quoted.claim_id ?? '',
                count: start.count,
                executions: 2,
              }
        ) as Addition;
        const call = settle<CallSummary>(
          await runCommand<CallSummary>(
            `draft:${before.revision}:${JSON.stringify(addition)}`,
            (action) =>
              gateway.startMarketingIdeasPlanning({
                workspaceSlug: slug,
                actionInstanceId: action,
                expectedRevision: before.revision,
                projectId,
                body: {
                  kind: 'ideas',
                  strategy_language: before.ideas?.strategy_language ?? 'en-US',
                  execution_mode: executionMode,
                  quote_hash: quoteHash,
                  addition,
                },
              })
          )
        );
        const finished = await waitIdeas(
          (read) =>
            read.latest_call?.id === call.id &&
            !BUSY.has(read.latest_call.state)
        );
        const state = finished.latest_call?.state;
        if (state === 'failed')
          throw new Stop(
            problemOf(
              finished.latest_call?.error_code ?? 'planner_output_invalid'
            )
          );
        if (state === 'uncertain')
          throw new Stop(problemOf('planning_in_progress'));
      }

      stageTo('preparing');
      const ideasNow = await readIdeas();
      const zeroNow = await readZero();
      const drafts = settle<Drafts>(
        await runCommand<Drafts>(
          `drafts:${ideasNow.revision}:${zeroNow.image_provider}:${zeroNow.image_model}`,
          (action) =>
            gateway.prepareMarketingIdeasGeneration({
              workspaceSlug: slug,
              actionInstanceId: action,
              expectedRevision: ideasNow.revision,
              projectId,
              body: {
                provider: zeroNow.image_provider as Provider,
                model: zeroNow.image_model,
                aspect_ratio: '4:5',
                image_size: '1K',
                variants: 1,
                ...(start.kind === 'elements'
                  ? {
                      base_asset_version_ids:
                        zeroNow.base_asset_version_ids ?? [],
                    }
                  : {}),
              },
            })
        )
      );

      const { items, unmatched } = picturesToMake(zeroNow, drafts.drafts);
      stageTo('making');
      show(() => setMade({ done: 0, total: items.length }));
      const perDraft = new Map<string, number>();
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const k = perDraft.get(item.draftId) ?? 0;
        perDraft.set(item.draftId, k + 1);
        const draft = await answer<{ revision: number }>(() =>
          gateway.getGenerationDraft({
            workspaceSlug: slug,
            draftId: item.draftId,
          })
        );
        const preview = settle<Preview>(
          await runCommand<Preview>(
            `preview:${item.draftId}:${draft.revision}:${k}`,
            (action) =>
              gateway.createGenerationPreview({
                workspaceSlug: slug,
                actionInstanceId: action,
                draftId: item.draftId,
                ifMatch: draft.revision,
              })
          )
        );
        settle(
          await runCommand<unknown>(`submit:${preview.id}`, (action) =>
            gateway.submitGenerationRun({
              workspaceSlug: slug,
              actionInstanceId: action,
              ifMatch: preview.draft_revision,
              body: {
                preview_id: preview.id,
                preview_hash: preview.preview_hash,
              },
            })
          )
        );
        show(() => setMade({ done: index + 1, total: items.length }));
      }

      stageTo('waiting');
      const combinations = new Set(items.map((item) => item.combinationId));
      const settled = await waitIdeas(
        (read) =>
          !read.pending.some(
            (item) =>
              combinations.has(item.combination_id) && BUSY.has(item.state)
          )
      );
      const failed = settled.pending.filter(
        (item) =>
          combinations.has(item.combination_id) && item.state === 'failed'
      ).length;

      stageTo('checking');
      const checks = await answer<components['schemas']['IdeasChecksQuote']>(
        () =>
          gateway.getMarketingIdeasChecksQuote({
            workspaceSlug: slug,
            projectId,
            executionMode,
          })
      );
      if (!checks.available)
        throw new Stop(
          problemOf(checks.unavailable_reason ?? 'checks_unavailable')
        );
      if (checks.quantity > 0)
        settle(
          await runCommand<unknown>(`checks:${checks.quote_hash}`, (action) =>
            gateway.startMarketingIdeasChecks({
              workspaceSlug: slug,
              actionInstanceId: action,
              projectId,
              body: {
                execution_mode: executionMode,
                quote_hash: checks.quote_hash,
              },
            })
          )
        );

      const after = await readZero();
      const left = missingOf(after) + unmatched + failed;
      show(() => {
        setMissing(left);
        setStage(left > 0 ? 'stopped' : 'done');
      });
    } catch (error) {
      if (error instanceof Gone || !alive.current) return;
      if (error instanceof Stop) {
        setProblem(error.problem);
        setUncertain(error.uncertain);
        setStage('stopped');
      } else {
        setUncertain(true);
        setStage('stopped');
      }
    } finally {
      busy.current = false;
    }
  }, [
    current.workspaceId,
    gateway,
    mutate,
    projectId,
    runCommand,
    slug,
    testId,
  ]);

  return {
    zero,
    quote,
    mode,
    claimName,
    stage,
    made,
    missing,
    problem,
    uncertain,
    run,
  };
}
