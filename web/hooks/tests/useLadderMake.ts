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
  newPicturesOf,
  picturesToMake,
  workOf,
  type GenerationQuote,
  type LadderElement,
  type MakeWork,
  type PictureToMake,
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

/** The button that was clicked, as its quote read at the click. */
export interface MakeClick {
  /** 0: what the count 0 quote has left; more: drafting that many. */
  count: number;
  quote: GenerationQuote;
}

export interface LadderMake {
  /** The quote read with count 0, as the server answers it now. */
  zero: QuoteState<GenerationQuote>;
  /** The quote of drafting `count` more ways of telling (or 2 versions). */
  quote: QuoteState<GenerationQuote>;
  /**
   * What exists already: the count 0 quote once it answers the page now,
   * else the last one known (a pass's own last read), so a read that is still
   * on its way, or failed, does not take it away. Null before the first.
   */
  known: GenerationQuote | null;
  /** What `known` still has to do; null when nothing. */
  work: MakeWork | null;
  /** `known` shows pictures for the next round to review. */
  newPictures: boolean;
  /** The ideas are read; no pass starts before. */
  ready: boolean;
  /** The claim the new pictures are for, as the ideas name it. */
  claimName: string | null;
  /** While a pass runs: the button that started it. */
  clicked: MakeClick | null;
  stage: MakeStage;
  made: { done: number; total: number };
  /** Pictures that are still missing after the last pass. */
  missing: number;
  problem: ProblemDetails | null;
  /** The last command got no answer; clicking again repeats it. */
  uncertain: boolean;
  /** Runs one pass of the button of `count` (0, or the count asked). */
  run: (count: number) => Promise<void>;
}

type Drafts = components['schemas']['IdeasGenerationDrafts'];
type Addition = components['schemas']['IdeasAddition'];
type CallSummary = components['schemas']['IdeasCallSummary'];
type Preview = components['schemas']['GenerationPreviewDetail'];
type Provider = components['schemas']['PrepareIdeasGeneration']['provider'];

/** A submit whose answer never arrived: sent again, as it was, before anything else. */
interface LostSubmit {
  /** The kind and element of the pass it belongs to. */
  scope: string;
  identity: string;
  draftId: string;
  draftRevision: number;
  previewId: string;
  previewHash: string;
}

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
// A picture that may still come out. One with an unknown outcome waits here as
// it always has: #377 gave it a state of its own; before, it read as running.
const PICTURE_ON_ITS_WAY = new Set(['queued', 'running', 'uncertain']);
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

const scopeOf = (kind: string, element: LadderElement | null) =>
  `${kind}:${element ?? ''}`;

/**
 * One click makes the next round's pictures (test ladder design §5.5-§5.7):
 * the drafting button drafts the new ways of telling or element versions and
 * makes their pictures; the count 0 button makes only what is missing. Both
 * then wait for the pictures and start the automatic checks. Each step is
 * worked out from what the server holds now, nothing is guessed on the page;
 * it never starts a second pass by itself. Every call uses the picture
 * quote's execution mode, so a Controlled Mock ladder never touches a real
 * provider.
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
  const live = useMemo(() => signatureOf(detail), [detail]);

  // The quotes follow the ideas, but not while a pass runs: they keep what
  // they read at the click (the pass reads the ideas every few seconds). Each
  // pass that ends reads them again, also when the ideas did not change. The
  // freeze is a ref so it holds from the click on, before any render.
  const frozen = useRef<string | null>(null);
  const [passes, setPasses] = useState(0);
  const following = `${live}#${passes}`;
  const signature = frozen.current ?? following;

  const askable = kind === 'expressions' || element !== null;
  const zero = useLadderGenerationQuote(
    testId,
    askable ? { kind, count: 0, element } : null,
    signature
  );
  const quote = useLadderGenerationQuote(
    testId,
    askable ? { kind, count, element } : null,
    signature
  );

  // The last count 0 quote known to answer the page (a pass's own last read,
  // or the live one once it is current again), for this kind and element.
  const scope = scopeOf(kind, element);
  const [kept, setKept] = useState<{
    scope: string;
    quote: GenerationQuote;
  } | null>(null);
  const currentZero = zero.kind === 'ok' && zero.current ? zero.data : null;
  useEffect(() => {
    if (currentZero) setKept({ scope, quote: currentZero });
    // The scope is the one the current quote was asked for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentZero]);
  const known =
    currentZero ?? (kept && kept.scope === scope ? kept.quote : null);
  const work = known ? workOf(known) : null;
  const newPictures = known ? newPicturesOf(known) : false;

  const claimId =
    (quote.kind === 'ok' ? quote.data.claim_id : null) ??
    known?.claim_id ??
    null;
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
  const [clicked, setClicked] = useState<MakeClick | null>(null);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const busy = useRef(false);
  const lost = useRef<LostSubmit | null>(null);

  // Another kind or element starts afresh: nothing of the last pass shows,
  // and a lost submit of the last one is never sent from this one.
  const shownScope = useRef(scope);
  useEffect(() => {
    if (shownScope.current === scope) return;
    shownScope.current = scope;
    if (lost.current && lost.current.scope !== scope) lost.current = null;
    if (busy.current) return;
    setStage('idle');
    setMade(NO_MAKE);
    setMissing(0);
    setProblem(null);
    setUncertain(false);
  }, [scope]);

  // The latest of what a pass starts from, read when it is clicked.
  const latest = useRef({ zero, quote, detail, kind, element, signature });
  latest.current = { zero, quote, detail, kind, element, signature };

  const run = useCallback(
    async (asked: number) => {
      if (busy.current) return;
      const start = latest.current;
      const chosen = asked === 0 ? start.zero : start.quote;
      if (
        chosen.kind !== 'ok' ||
        !chosen.current ||
        !chosen.data.available ||
        chosen.data.count !== asked ||
        (asked === 0 && !workOf(chosen.data))
      )
        return;
      // Nothing starts before the ideas are read: drafting confirms their revision.
      const before = start.detail;
      if (!before) return;
      busy.current = true;
      const clickedQuote = chosen.data;
      const executionMode = clickedQuote.execution_mode;
      const passScope = scopeOf(start.kind, start.element);
      frozen.current = start.signature;
      setClicked({ count: asked, quote: clickedQuote });

      const show = <T>(apply: () => T) => {
        if (!alive.current) throw new Gone();
        apply();
      };
      const stageTo = (next: MakeStage) => show(() => setStage(next));

      /** A read's answer, or the stop it means. */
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
        if (
          result.kind === 'ok' ||
          result.kind === 'created' ||
          result.kind === 'accepted'
        )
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
      /**
       * A command confirmed with the ideas' revision: a stale refusal reads
       * the ideas again before it stops the pass, so the next click has the
       * revision the server holds.
       */
      const settleIdeas = async <T>(
        outcome: TestCommandOutcome<T>
      ): Promise<T> => {
        if (
          outcome.kind === 'refused' &&
          outcome.problem.code === 'stale_marketing_revision'
        ) {
          try {
            await readIdeas();
          } catch (error) {
            if (error instanceof Gone) throw error;
          }
        }
        return settle(outcome);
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
          throw new Stop(
            problemOf(data.unavailable_reason ?? 'ideas_not_ready')
          );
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

        // A submit whose answer was lost goes first, as it was, under the
        // same action id: the server answers it once, whether it took it or
        // not. Answered or refused, it is settled; no answer keeps it.
        const resend = lost.current;
        if (resend && resend.scope === passScope) {
          stageTo('preparing');
          const outcome = await runCommand<unknown>(resend.identity, (action) =>
            gateway.submitGenerationRun({
              workspaceSlug: slug,
              actionInstanceId: action,
              ifMatch: resend.draftRevision,
              body: {
                preview_id: resend.previewId,
                preview_hash: resend.previewHash,
              },
            })
          );
          if (!alive.current) throw new Gone();
          if (outcome.kind === 'uncertain') throw new Stop(null, true);
          lost.current = null;
        }

        if (asked > 0) {
          stageTo('drafting');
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
          // `note` and (for versions) `executions` stay at their server defaults.
          const addition = (
            start.kind === 'elements'
              ? {
                  kind: 'element_versions',
                  angle_id: clickedQuote.claim_id ?? '',
                  expression_id: clickedQuote.expression_id ?? '',
                  element: start.element ?? 'scene',
                  count: asked,
                }
              : {
                  kind: 'expression',
                  angle_id: clickedQuote.claim_id ?? '',
                  count: asked,
                  executions: 2,
                }
          ) as Addition;
          const call = await settleIdeas<CallSummary>(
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
                    strategy_language:
                      before.ideas?.strategy_language ?? 'en-US',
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
        const zeroNow = await readZero();
        let items: PictureToMake[] = [];
        // Drafts are prepared only when a picture is missing: a pass of
        // checks alone never asks for them.
        if (missingOf(zeroNow) > 0) {
          const ideasNow = await readIdeas();
          const drafts = await settleIdeas<Drafts>(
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
          items = picturesToMake(zeroNow, drafts.drafts).items;
        }

        if (items.length > 0) {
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
            const identity = `submit:${preview.id}`;
            const submitted = await runCommand<unknown>(identity, (action) =>
              gateway.submitGenerationRun({
                workspaceSlug: slug,
                actionInstanceId: action,
                ifMatch: preview.draft_revision,
                body: {
                  preview_id: preview.id,
                  preview_hash: preview.preview_hash,
                },
              })
            );
            if (submitted.kind === 'uncertain')
              lost.current = {
                scope: passScope,
                identity,
                draftId: item.draftId,
                draftRevision: preview.draft_revision,
                previewId: preview.id,
                previewHash: preview.preview_hash,
              };
            settle(submitted);
            show(() => setMade({ done: index + 1, total: items.length }));
          }

          stageTo('waiting');
          const combinations = new Set(items.map((item) => item.combinationId));
          await waitIdeas(
            (read) =>
              !read.pending.some(
                (item) =>
                  combinations.has(item.combination_id) &&
                  PICTURE_ON_ITS_WAY.has(item.state)
              )
          );
        }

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
        const left = missingOf(after);
        show(() => {
          setKept({ scope: passScope, quote: after });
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
        frozen.current = null;
        if (alive.current) {
          setClicked(null);
          setPasses((n) => n + 1);
        }
      }
    },
    [current.workspaceId, gateway, mutate, projectId, runCommand, slug, testId]
  );

  return {
    zero,
    quote,
    known,
    work,
    newPictures,
    ready: detail !== undefined,
    claimName,
    clicked,
    stage,
    made,
    missing,
    problem,
    uncertain,
    run,
  };
}
