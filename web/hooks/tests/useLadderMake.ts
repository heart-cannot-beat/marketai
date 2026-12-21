import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSWRConfig } from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import { IDEAS_POLL_MS, ideasProjectKey } from '@/hooks/ideas/useIdeasProject';
import { useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import {
  CHECKS,
  oneCheckName,
  usePaidStarts,
} from '@/hooks/ideas/usePaidStarts';
import type { ChecksQuote, ImageQuote } from '@/hooks/ideas/useIdeasCommands';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import { useLadderGenerationQuote } from '@/hooks/tests/useLadderNext';
import {
  problemParams,
  useRunner,
  type TestCommandOutcome,
} from '@/hooks/tests/useTestStart';
import type { QuoteState } from '@/hooks/tests/useTestQuote';
import env from '@/lib/env';
import {
  checkOnItsWay,
  type IdeasAd,
  type IdeasDetail,
} from '@/lib/ideas/ideas-view';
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
type StartedImage = components['schemas']['IdeasImageStarted'];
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
// A picture that may still come out. One with an unknown outcome waits here as
// it always has: #377 gave it a state of its own; before, it read as running.
const PICTURE_ON_ITS_WAY = new Set(['queued', 'running', 'uncertain']);
// Why a checks quote has nothing left to start: what was sent again saw to it.
const CHECKS_TAKEN = new Set(['nothing_to_check', 'checks_in_progress']);
const NO_MAKE: { done: number; total: number } = { done: 0, total: 0 };

function missingOf(quote: GenerationQuote): number {
  return quote.kind === 'elements'
    ? (quote.versions ?? []).reduce(
        (sum, version) => sum + version.missing_from.length,
        0
      )
    : quote.ways_of_telling.reduce((sum, way) => sum + way.missing, 0);
}

type MissingPicture = Pick<PictureToMake, 'combinationId' | 'base'>;

/**
 * The pictures a quote counts as missing: per way of telling, or per version
 * and the picture it is made from.
 */
function missingPicturesOf(quote: GenerationQuote): MissingPicture[] {
  return quote.kind === 'elements'
    ? (quote.versions ?? []).flatMap((version) =>
        version.missing_from.map((base) => ({
          combinationId: version.combination_id,
          base,
        }))
      )
    : quote.ways_of_telling
        .filter((way) => way.missing > 0)
        .map((way) => ({ combinationId: way.combination_id }));
}

/** How many pictures like this one a quote counts as missing. */
function missingLike(
  quote: GenerationQuote,
  { combinationId, base }: MissingPicture
): number {
  if (quote.kind !== 'elements')
    return (
      quote.ways_of_telling.find((way) => way.combination_id === combinationId)
        ?.missing ?? 0
    );
  const version = (quote.versions ?? []).find(
    (one) => one.combination_id === combinationId
  );
  return version?.missing_from.includes(base ?? '') ? 1 : 0;
}

/** What one kind of paid call may cost, as the clicked quote says it. */
function maximaOf(quote: GenerationQuote, name: 'images' | 'checks') {
  const step = quote.steps.find((one) => one.step === name);
  return {
    each: Number(step?.unit_maximum ?? 0),
    all: Number(step?.maximum_cost ?? 0),
  };
}

/** Amounts of one currency; adding them up may be off in the last places. */
const above = (amount: number, maximum: number) => amount > maximum + 1e-9;

/** Its check is on its way, or its image is still being looked at before it (#383). */
const beingChecked = (ad: IdeasAd) =>
  checkOnItsWay(ad) ||
  (ad.reasons ?? []).some(({ code }) => code === 'image_check_in_progress');
/** Never checked, or its newest check did not finish, and none is on its way. */
const unchecked = (ad: IdeasAd) =>
  (!ad.check || ad.check.state === 'failed') && !beingChecked(ad);
const newestCheck = (ad: IdeasAd | undefined) => ad?.check?.id ?? null;

/**
 * What the quotes read: the ideas' revision, ads, pictures on the way and
 * drafting call; while passing is checking also which ads are left to check,
 * for checks then start and end without a click (#383).
 */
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
    ...(env.passIsCheckEnabled ? [detail.ads.map(unchecked).join(',')] : []),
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
 *
 * The three that are paid for (drafting, a picture, the checks) go through
 * `usePaidStarts` (#395): one whose answer was lost is sent again by the next
 * pass that would pay for the same thing, as it was, instead of a second one.
 *
 * While passing is checking (design 2026-12-18 §5.8, #383) a picture is
 * started together with its automatic check, under one quote of both, held
 * against what the clicked button said of each. The pass waits for those
 * checks too, and then starts only the ones no picture brought along.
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
  const paid = usePaidStarts(projectId);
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

  // Another kind or element starts afresh: nothing of the last pass shows.
  const shownScope = useRef(scope);
  useEffect(() => {
    if (shownScope.current === scope) return;
    shownScope.current = scope;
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
        const read = paid.reading();
        const data = await answer<IdeasDetail>(() =>
          gateway.getMarketingIdeas({ workspaceSlug: slug, projectId })
        );
        await mutate(
          ideasProjectKey(current.workspaceId, projectId),
          { detail: data },
          { revalidate: false }
        );
        // The page shows them now, so what they show needs no remembering.
        read();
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
      const askZero = () =>
        answer<GenerationQuote>(() =>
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
      const readZero = async (): Promise<GenerationQuote> => {
        const data = await askZero();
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

      /**
       * Sends a paid start nobody answered again, as it was: the server
       * answers it once, whether it took it or not. Null when there is none,
       * or when it was refused for good, so the pass goes on without it; no
       * answer, or a refusal that does not tell, stops the pass.
       */
      const sendAgain = async (
        identity: string
      ): Promise<{ data: unknown } | null> => {
        const open = paid.get(identity);
        if (!open) return null;
        const outcome = await paid.start<unknown>(identity, open.send);
        if (outcome.kind === 'refused' && !paid.get(identity)) return null;
        return { data: settle(outcome) };
      };
      /**
       * Named by what the picture shows, not by its draft, which is another
       * one once the ideas changed; and by who makes it, so at whose price.
       */
      const pictureName = (
        by: GenerationQuote,
        { combinationId, base }: MissingPicture
      ) =>
        [
          'ladder-image',
          executionMode,
          by.image_provider,
          by.image_model,
          passScope,
          combinationId,
          base ?? '',
        ].join(':');
      // The ideas page starts the same checks under the same name.
      const checksName =
        executionMode === 'byok' ? CHECKS : `${CHECKS}:${executionMode}`;
      const quoteChecks = (assetVersionId?: string) =>
        answer<ChecksQuote>(() =>
          gateway.getMarketingIdeasChecksQuote({
            workspaceSlug: slug,
            projectId,
            executionMode,
            ...(assetVersionId ? { assetVersionId } : {}),
          })
        );

      // From here to `checkWhatIsLeft`: only while passing is checking (#383).
      const passIsCheck = env.passIsCheckEnabled;
      const said = {
        images: maximaOf(clickedQuote, 'images'),
        checks: maximaOf(clickedQuote, 'checks'),
      };
      /** What this click has started of either, at most. */
      const taken = { images: 0, checks: 0 };
      /** The pictures it pays for: the run that makes each, and its check. */
      const ordered: { runId: string; check: number }[] = [];
      const tookPicture = (sent: ImageQuote, data: unknown) => {
        const check = Number(sent.check_maximum_cost);
        taken.images += Number(sent.image_maximum_cost);
        taken.checks += check;
        const { generation_run_id: runId } = data as StartedImage;
        ordered.push({ runId, check });
      };

      /**
       * Starts one picture together with its check. Neither may cost more
       * than the button said; one that nobody can check could not be passed,
       * so it is not made. A quote that changed on the way is read once more.
       */
      const startPicture = async (identity: string, preview: Preview) => {
        for (let again = false; ; again = true) {
          const now = await answer<ImageQuote>(() =>
            gateway.getMarketingIdeasImageQuote({
              workspaceSlug: slug,
              projectId,
              previewId: preview.id,
            })
          );
          if (!now.check_included)
            throw new Stop(
              problemOf(now.check_unavailable_reason ?? 'checks_unavailable')
            );
          const image = Number(now.image_maximum_cost);
          const check = Number(now.check_maximum_cost);
          if (
            above(image, said.images.each) ||
            above(check, said.checks.each) ||
            // More may be missing by now than the button counted.
            above(taken.images + image, said.images.all)
          )
            throw new Stop(problemOf('image_quote_changed'));
          const outcome = await paid.start<StartedImage>(
            identity,
            (action) =>
              gateway.startMarketingIdeasImage({
                workspaceSlug: slug,
                actionInstanceId: action,
                ifMatch: preview.draft_revision,
                projectId,
                body: {
                  preview_id: preview.id,
                  preview_hash: preview.preview_hash,
                  quote_hash: now.quote_hash,
                },
              }),
            undefined,
            now
          );
          if (
            !again &&
            outcome.kind === 'refused' &&
            outcome.problem.code === 'image_quote_changed'
          )
            continue;
          tookPicture(now, settle(outcome));
          return;
        }
      };

      const shown = new Map(before.ads.map((ad) => [ad.asset_version_id, ad]));
      /** The ads made for this click, each with the check ordered for it. */
      let own: Map<string, number> | null = null;
      const ownAds = async () => {
        const found = new Map<string, number>();
        for (const { runId, check } of ordered) {
          const page = await answer<{
            items: { bound_asset_version_id?: string | null }[];
          }>(() =>
            gateway.listGenerationRunItems({ workspaceSlug: slug, runId })
          );
          for (const { bound_asset_version_id: id } of page.items)
            if (id) found.set(id, check);
        }
        return found;
      };
      /**
       * The ads of a checks quote this click pays for: those the page showed
       * unchecked at the click, as long as nobody has checked them since, and
       * its own pictures whose ordered check could not start, which gives its
       * money back. Not its own ones whose check failed: that one was agreed
       * to, and paid for, once. And not what others have added since.
       */
      const oursOf = async (now: ChecksQuote): Promise<IdeasAd[]> => {
        if (now.asset_version_ids.length === 0) return [];
        // Read after the quote, so it knows of every check the quote does.
        const { ads } = await readIdeas();
        const ours: IdeasAd[] = [];
        for (const ad of ads) {
          const id = ad.asset_version_id;
          if (!now.asset_version_ids.includes(id)) continue;
          const then = shown.get(id);
          if (then) {
            if (unchecked(then) && newestCheck(then) === newestCheck(ad))
              ours.push(ad);
          } else if (!ad.check && !beingChecked(ad) && ordered.length > 0) {
            own ??= await ownAds();
            const check = own.get(id);
            if (check === undefined) continue;
            taken.checks -= check;
            own.set(id, 0);
            ours.push(ad);
          }
        }
        return ours;
      };

      /** Stops when these checks, with those ordered, are more than the button said. */
      const holdChecks = (now: ChecksQuote) => {
        if (above(taken.checks + Number(now.maximum_cost), said.checks.all))
          throw new Stop(problemOf('checks_quote_changed'));
      };
      let changedOnce = false;
      /**
       * Starts what a checks quote counts, of all of these ads or of the one
       * named. False when the quote changed on the way: it is read once more.
       */
      const startChecks = async (
        now: ChecksQuote,
        ads: IdeasAd[],
        assetVersionId?: string
      ): Promise<boolean> => {
        holdChecks(now);
        const outcome = await paid.start<unknown>(
          assetVersionId
            ? oneCheckName(now.quote_hash, assetVersionId)
            : checksName,
          (action) =>
            gateway.startMarketingIdeasChecks({
              workspaceSlug: slug,
              actionInstanceId: action,
              projectId,
              body: {
                execution_mode: executionMode,
                quote_hash: now.quote_hash,
                ...(assetVersionId ? { asset_version_id: assetVersionId } : {}),
              },
            })
        );
        if (outcome.kind === 'uncertain')
          paid.loseChecks(ads, now.quote_hash, !assetVersionId);
        if (outcome.kind === 'refused') {
          const { problem: why } = outcome;
          if (why.code === 'checks_quote_changed' && !changedOnce) {
            changedOnce = true;
            return false;
          }
          const reason = problemParams<{ reason?: string }>(why)?.reason;
          if (
            why.code === 'checks_unavailable' &&
            CHECKS_TAKEN.has(reason ?? '')
          )
            return true;
        }
        settle(outcome);
        taken.checks += Number(now.maximum_cost);
        return true;
      };
      /** Whether a quote can be started; not when it has nothing left. */
      const startable = (now: ChecksQuote): boolean => {
        if (now.available) return now.quantity > 0;
        const reason = now.unavailable_reason ?? 'checks_unavailable';
        if (CHECKS_TAKEN.has(reason)) return false;
        throw new Stop(problemOf(reason));
      };
      /** Its own check was sent before, and nobody answered. */
      const sentAlone = ({ asset_version_id: id }: IdeasAd) => {
        const lost = paid.lostChecks.get(id);
        return (
          lost !== undefined &&
          !lost.withOthers &&
          paid.get(oneCheckName(lost.hash, id)) !== undefined
        );
      };

      /**
       * The checks no picture of this pass brought along: under one quote
       * when it counts no other ad, else one ad at a time.
       */
      const checkWhatIsLeft = async (): Promise<void> => {
        for (;;) {
          const now = await quoteChecks();
          const ours = await oursOf(now);
          if (ours.length === 0 || !startable(now)) return;
          const whole = ours.length === now.asset_version_ids.length;
          if (whole && paid.get(checksName)) {
            holdChecks(now);
            const again = await sendAgain(checksName);
            // Another quote than before: they were taken only now, and were
            // the checks this button counts.
            if (again && (await quoteChecks()).quote_hash !== now.quote_hash)
              return;
          }
          if (whole && !ours.some(sentAlone)) {
            if (await startChecks(now, ours)) return;
            continue;
          }
          let done = true;
          for (const ad of ours) {
            const one = await quoteChecks(ad.asset_version_id);
            if (!startable(one)) continue;
            done = await startChecks(one, [ad], ad.asset_version_id);
            if (!done) break;
          }
          if (done) return;
        }
      };

      try {
        show(() => {
          setProblem(null);
          setUncertain(false);
          setMissing(0);
          setMade(NO_MAKE);
        });

        // Pictures nobody answered go first, and only those the button counts:
        // the quote then has them, and nothing is made twice.
        const onTheirWay = new Set<string>();
        const resent: {
          picture: MissingPicture;
          quote: ImageQuote;
          data: unknown;
        }[] = [];
        for (const picture of missingPicturesOf(clickedQuote)) {
          const identity = pictureName(clickedQuote, picture);
          const lost = paid.get(identity);
          if (!lost) continue;
          stageTo('preparing');
          const again = await sendAgain(identity);
          if (!again) continue;
          onTheirWay.add(picture.combinationId);
          if (lost.quote)
            resent.push({ picture, quote: lost.quote, data: again.data });
        }
        if (resent.length > 0) {
          const now = await askZero();
          // One the button counted, and the quote no longer: it was taken only
          // now, so this click pays for it.
          for (const { picture, quote, data } of resent)
            if (missingLike(now, picture) < missingLike(clickedQuote, picture))
              tookPicture(quote, data);
        }
        // Something of an earlier pass was sent again and is accounted for.
        let caughtUp = onTheirWay.size > 0;

        if (asked > 0) {
          stageTo('drafting');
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
          const identity = `ladder-draft:${executionMode}:${JSON.stringify(addition)}`;
          caughtUp ||= paid.get(identity) !== undefined;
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
          let call = await settleIdeas<CallSummary>(
            await paid.start<CallSummary>(identity, (action) =>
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
          if (BUSY.has(call.state)) {
            const finished = await waitIdeas(
              (read) =>
                read.latest_call?.id === call.id &&
                !BUSY.has(read.latest_call.state)
            );
            call = finished.latest_call ?? call;
          } else {
            // Sent again, it may have been over for long, with others since.
            await readIdeas();
          }
          if (call.state === 'failed')
            throw new Stop(
              problemOf(call.error_code ?? 'planner_output_invalid')
            );
          if (call.state === 'uncertain')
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
            if (passIsCheck)
              await startPicture(pictureName(zeroNow, item), preview);
            else
              settle(
                await paid.start<unknown>(
                  pictureName(zeroNow, item),
                  (action) =>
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
            onTheirWay.add(item.combinationId);
            show(() => setMade({ done: index + 1, total: items.length }));
          }
        }
        if (onTheirWay.size > 0) {
          stageTo('waiting');
          const out = await waitIdeas(
            (read) =>
              !read.pending.some(
                (item) =>
                  onTheirWay.has(item.combination_id) &&
                  PICTURE_ON_ITS_WAY.has(item.state)
              )
          );
          const checked = (read: IdeasDetail) =>
            !read.ads.some(
              (ad) => onTheirWay.has(ad.combination_id) && beingChecked(ad)
            );
          if (passIsCheck && !checked(out)) {
            stageTo('checking');
            await waitIdeas(checked);
          }
        }

        stageTo('checking');
        if (passIsCheck) await checkWhatIsLeft();
        else {
          const unanswered = paid.get(checksName) ? await quoteChecks() : null;
          const checkedAgain = (await sendAgain(checksName)) !== null;
          caughtUp ||= checkedAgain;
          const checks = await quoteChecks();
          // Another quote than before: they were taken only now, and were the
          // checks this button counts. Another start could pay for them twice.
          const takenNow =
            checkedAgain && unanswered?.quote_hash !== checks.quote_hash;
          if (!takenNow) {
            const reason = checks.unavailable_reason ?? 'checks_unavailable';
            if (!checks.available && !(caughtUp && CHECKS_TAKEN.has(reason)))
              throw new Stop(problemOf(reason));
            if (checks.available && checks.quantity > 0)
              settle(
                await paid.start<unknown>(checksName, (action) =>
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
          }
        }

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
        // The server may have taken what got no answer, and goes on with the
        // pictures and checks it took: the quotes follow the ideas. A read
        // that fails as well leaves the page as it is.
        if (!(error instanceof Stop) || error.uncertain || ordered.length > 0)
          void readIdeas().catch(() => undefined);
      } finally {
        busy.current = false;
        frozen.current = null;
        if (alive.current) {
          setClicked(null);
          setPasses((n) => n + 1);
        }
      }
    },
    [
      current.workspaceId,
      gateway,
      mutate,
      paid,
      projectId,
      runCommand,
      slug,
      testId,
    ]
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
