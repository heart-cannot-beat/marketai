import { useCallback, useEffect, useMemo, useRef } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { ReconciliationRequired } from '@/lib/domain-client/intent';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import env from '@/lib/env';
import { DomainProblemError } from '@/lib/i18n/domain-errors';
import {
  checkLeadsOn,
  checkModeOf,
  leftToCheck,
  type IdeasDetail,
} from '@/lib/ideas/ideas-view';
import { ideasProjectKey, type Loaded } from './useIdeasProject';
import { useRejectedAds } from './useIdeasQc';
import {
  CHECKS,
  oneCheckName,
  usePaidStarts,
  type PaidStart,
} from './usePaidStarts';

/**
 * The commands of the ideas page, the check before downloading and the
 * edit screen (ADR 0018, #198, #200, #201). Each carries the revision the
 * user saw where the server asks for one (If-Match); an answer that is the
 * project is written into the ideas page's cache, so every view agrees.
 *
 * The three that are paid for (`startChecks`, `addIdeas`, `submitPreview`) go
 * through `usePaidStarts` (#393): one whose answer was lost is not refused,
 * and the next click sends it again instead of a second one.
 */

export type IdeasDownload = components['schemas']['IdeasDownload'];
export type GenerationPreview =
  components['schemas']['GenerationPreviewDetail'];
export type FeedbackDraft = components['schemas']['IdeasFeedbackDraft'];
export type PrepareFeedback = components['schemas']['PrepareIdeasFeedback'];
export type IdeasAddition = components['schemas']['IdeasAddition'];
export type ImageEditBody = components['schemas']['CreateIdeasImageEdit'];
export type ChecksQuote = components['schemas']['IdeasChecksQuote'];
/** What a previewed image and its automatic check cost at most together (#381). */
export type ImageQuote = components['schemas']['IdeasImageQuote'];
type VerifyBody = components['schemas']['VerifyIdeas'];
type EditClaimBody = components['schemas']['EditIdeasClaim'];
type EditCopyBody = components['schemas']['EditIdeasCopy'];
type CallSummary = components['schemas']['IdeasCallSummary'];
type Drafts = components['schemas']['IdeasGenerationDrafts'];
/** An image on its way; `checked`: its automatic check was ordered with it (#383). */
type StartedImage = components['schemas']['OperationRef'] &
  Partial<Pick<components['schemas']['IdeasImageStarted'], 'checked'>>;

/** The image settings an ad of these ideas is made with (design §5.3, "出图设置"). */
export interface ImageSettings {
  provider: components['schemas']['PrepareIdeasGeneration']['provider'];
  model: string;
  aspect_ratio: NonNullable<
    components['schemas']['PrepareIdeasGeneration']['aspect_ratio']
  >;
  image_size: NonNullable<
    components['schemas']['PrepareIdeasGeneration']['image_size']
  >;
  variants: number;
}

/** The one ad a check is for (#382), and the mode its image was made in. */
export interface OneCheck {
  assetVersionId: string;
  executionMode: 'byok' | 'mock';
}

/** How one command ended. */
export type CommandOutcome<T> =
  | { kind: 'done'; data: T }
  /** Refused; `problem.code` says why. */
  | { kind: 'refused'; problem: ProblemDetails }
  /** No answer arrived; asking again repeats the same command. */
  | { kind: 'uncertain' };

/** The gateway's answer to a command. */
export type Answer<T> =
  | { kind: 'ok'; data: T }
  /** A 201 answer (`create_*`, `prepare_*`, `download_*`, `place_*`). */
  | { kind: 'created'; data: T }
  | { kind: 'accepted'; data: T }
  | { kind: 'problem'; status: number; problem: ProblemDetails }
  | ReconciliationRequired
  | { kind: string };

/** A preview, or that this very image was confirmed before (#393). */
export type QuoteOutcome = CommandOutcome<GenerationPreview> & {
  /**
   * `taken`: the server has it, though the page may not show it yet.
   * `unanswered`: nobody knows; confirming `data` sends the same start again.
   */
  asked?: 'taken' | 'unanswered';
  /** Of one that is `taken`: whether its check was ordered with it (#383). */
  checked?: boolean;
  /** The number to confirm, while passing is checking (#383); none while it is off. */
  quote?: ImageQuote | null;
};

/** The final states of a run: with an image, and without one. */
const MADE = new Set(['succeeded', 'partially_succeeded']);
const NOT_MADE = new Set(['failed', 'cancelled']);

/** The name of an image's paid start: one per draft, whatever preview confirms it. */
const imageOf = (draftId: string) => `image:${draftId}`;

/** A refusal of the page's own, without asking the server. */
const refusedHere = (code: string, status: number) => ({
  kind: 'refused' as const,
  problem: {
    type: 'about:blank',
    title: '',
    status,
    detail: '',
    instance: '',
    code,
    trace_id: '',
    retryable: false,
    field_errors: [],
  },
});

/** The largest amount a preview may cost (#200: the confirmed number). */
export function previewCost(preview: GenerationPreview): string {
  return preview.maximum_cost?.amount ?? preview.selection_maximum_cost ?? '0';
}

export interface IdeasCommands {
  /** One "check before download": facts, looks, findings (#198). */
  verify: (body: VerifyBody) => Promise<CommandOutcome<IdeasDetail>>;
  /** Exactly these ads, one short-lived link each (#198). */
  download: (ids: string[]) => Promise<CommandOutcome<IdeasDownload>>;
  /** What checking one ad costs at most now; nothing is spent (#382). */
  quoteCheck: (one: OneCheck) => Promise<CommandOutcome<ChecksQuote>>;
  /**
   * Checks the ads the quote counted, confirming its maximum (#197); with
   * `one`, the ad the quote was asked for (#382), and the caller reads the
   * ideas again when no answer came (`uncertain`).
   */
  startChecks: (
    quoteHash: string,
    one?: OneCheck
  ) => Promise<CommandOutcome<IdeasDetail>>;
  /** One more claim, or one more way of telling a claim (#200). */
  addIdeas: (
    addition: IdeasAddition,
    quoteHash: string
  ) => Promise<CommandOutcome<CallSummary>>;
  /** Prepares a correction or an image tool of one ad; nothing is spent (#200). */
  prepareFeedback: (
    body: PrepareFeedback
  ) => Promise<CommandOutcome<FeedbackDraft>>;
  /**
   * The generation draft of one ad of the ideas at the current revision
   * (#191). The server keeps one draft per ad and revision, made with one set
   * of image settings: `settings` are tried in order while it answers that the
   * ad's draft was prepared with other settings, and `onPrepared` hears which
   * ones it took. The request names the ad (#366), so an ad whose latest
   * attempt failed takes the first settings: it can be made again by another
   * supplier.
   */
  draftFor: (
    combinationId: string,
    settings: ImageSettings[],
    onPrepared?: (
      revision: number,
      settings: ImageSettings,
      combinationId: string
    ) => void
  ) => Promise<CommandOutcome<string>>;
  /**
   * Freezes a draft into a preview: the maximum cost to confirm. While an
   * image of this draft may be on its way, it says so instead (#393). While
   * passing is checking the number is the image quote's, with the automatic
   * check in it; without that quote there is nothing to confirm (#383).
   */
  quoteDraft: (draftId: string) => Promise<QuoteOutcome>;
  /** The image quote of a preview as it is now; nothing is spent (#383). */
  quoteImage: (
    preview: GenerationPreview
  ) => Promise<CommandOutcome<ImageQuote>>;
  /**
   * Confirms a preview's maximum and makes the image; with `quote`, that
   * quote's maximum, and the image is checked once it is made when the quote
   * included it (#383). While passing is checking nothing starts without one.
   */
  submitPreview: (
    preview: GenerationPreview,
    quote?: ImageQuote | null
  ) => Promise<CommandOutcome<StartedImage>>;
  /** Crop and rotate one ad: a free new version (#200). */
  editImage: (body: ImageEditBody) => Promise<CommandOutcome<IdeasDetail>>;
  /** Places an uploaded image under one ad of the ideas (#200). */
  placeUpload: (
    externalCreativeId: string,
    combinationId: string
  ) => Promise<CommandOutcome<IdeasDetail>>;
  /** Changes one claim in the user's own words; free (#224). */
  editClaim: (
    angleId: string,
    body: EditClaimBody
  ) => Promise<CommandOutcome<IdeasDetail>>;
  /** Deletes one claim; its images stay, needing redoing (#224). */
  deleteClaim: (angleId: string) => Promise<CommandOutcome<IdeasDetail>>;
  /** Changes one ad's headline and body copy in the user's own words; free (#228). */
  editCopy: (
    combinationId: string,
    body: EditCopyBody
  ) => Promise<CommandOutcome<IdeasDetail>>;
  /** Asks the server for the ideas again. */
  refresh: () => Promise<void>;
  /**
   * The ideas could not be read again (#382), so the page may not show an
   * image or a check already asked for: nothing that is paid for is started
   * from it. The server does not know a second image from a wanted one.
   */
  held?: boolean;
}

export function useIdeasCommands(
  projectId: string,
  detail: IdeasDetail | undefined,
  held = false
): IdeasCommands {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const { mutate } = useSWRConfig();
  // One action id per intended command, kept until it is answered, so asking
  // again after a lost reply replays the same command (idempotency).
  const actions = useRef(new Map<string, string>());
  const revision = detail?.revision;
  const ads = detail?.ads;
  const key = useMemo(
    () => ideasProjectKey(current.workspaceId, projectId),
    [current.workspaceId, projectId]
  );
  const slug = current.slug;
  const paid = usePaidStarts(projectId);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const run = useCallback(
    async <T>(
      identity: string,
      send: (action: string) => Promise<Answer<T>>
    ): Promise<CommandOutcome<T>> => {
      const action = actions.current.get(identity) ?? crypto.randomUUID();
      actions.current.set(identity, action);
      let result: Answer<T>;
      try {
        result = await send(action);
      } catch {
        return { kind: 'uncertain' };
      }
      if (
        result.kind === 'ok' ||
        result.kind === 'created' ||
        result.kind === 'accepted'
      ) {
        actions.current.delete(identity);
        return { kind: 'done', data: (result as { data: T }).data };
      }
      if (result.kind === 'problem') {
        actions.current.delete(identity);
        return {
          kind: 'refused',
          problem: (result as { problem: ProblemDetails }).problem,
        };
      }
      return { kind: 'uncertain' };
    },
    []
  );

  const store = useCallback(
    async (outcome: CommandOutcome<IdeasDetail>) => {
      if (outcome.kind === 'done') {
        const loaded: Loaded = { detail: outcome.data };
        await mutate(key, loaded, { revalidate: false });
      }
      return outcome;
    },
    [key, mutate]
  );

  const refresh = useCallback(async () => {
    await mutate(key);
  }, [key, mutate]);

  /**
   * Reads the ideas after a paid start whose answer was lost: the server may
   * have taken it. A read that fails as well leaves the page as it is, with
   * what the user has typed, and answers nothing. While passing is checking
   * the page says that it could not be read (`held`): it is then read once
   * more the usual way, which keeps what is shown, says so and tries again
   * by itself. That also makes up for a read this one took the place of. Not
   * once the page is left: the next one may not keep what it shows.
   */
  const lookAgain = useCallback(async () => {
    try {
      const loaded = await mutate<Loaded>(
        key,
        async () => {
          const read = paid.reading();
          const result = await gateway.getMarketingIdeas({
            workspaceSlug: slug,
            projectId,
          });
          // Thrown, for SWR would take whatever is answered for a good read.
          if (result.kind !== 'ok')
            throw new DomainProblemError(result.problem);
          read();
          return { detail: result.data };
        },
        { revalidate: false }
      );
      return loaded?.detail;
    } catch {
      if (env.passIsCheckEnabled && here.current) await mutate(key);
      return undefined;
    }
  }, [gateway, key, mutate, paid, projectId, slug]);

  const verify = useCallback(
    async (body: VerifyBody) =>
      store(
        await run<IdeasDetail>(
          `verify:${revision}:${JSON.stringify(body)}`,
          (action) =>
            gateway.verifyMarketingIdeas({
              workspaceSlug: slug,
              actionInstanceId: action,
              expectedRevision: revision,
              projectId,
              body,
            })
        )
      ),
    [gateway, projectId, revision, run, slug, store]
  );

  const download = useCallback(
    (ids: string[]) =>
      run<IdeasDownload>(`download:${ids.join(',')}`, (action) =>
        gateway.downloadMarketingIdeas({
          workspaceSlug: slug,
          actionInstanceId: action,
          projectId,
          body: { asset_version_ids: ids },
        })
      ),
    [gateway, projectId, run, slug]
  );

  const quoteCheck = useCallback(
    async (one: OneCheck): Promise<CommandOutcome<ChecksQuote>> => {
      try {
        const quote = await gateway.getMarketingIdeasChecksQuote({
          workspaceSlug: slug,
          projectId,
          executionMode: one.executionMode,
          assetVersionId: one.assetVersionId,
        });
        if (quote.kind === 'ok') return { kind: 'done', data: quote.data };
        if (quote.kind === 'problem')
          return { kind: 'refused', problem: quote.problem };
      } catch {
        /* no answer arrived */
      }
      return { kind: 'uncertain' };
    },
    [gateway, projectId, slug]
  );

  const startChecks = useCallback(
    async (quoteHash: string, one?: OneCheck) => {
      const identity = one
        ? oneCheckName(quoteHash, one.assetVersionId)
        : CHECKS;
      const again = paid.get(identity) !== undefined;
      const outcome = await paid.start<IdeasDetail>(identity, (action) =>
        gateway.startMarketingIdeasChecks({
          workspaceSlug: slug,
          actionInstanceId: action,
          projectId,
          body: {
            execution_mode: one?.executionMode ?? 'byok',
            quote_hash: quoteHash,
            ...(one ? { asset_version_id: one.assetVersionId } : {}),
          },
        })
      );
      if (outcome.kind === 'uncertain') {
        const sent = (detail?.ads ?? []).filter((item) =>
          one
            ? item.asset_version_id === one.assetVersionId
            : checkModeOf(detail!, item) === 'byok'
        );
        paid.loseChecks(sent, quoteHash, !one);
        // The card of one ad reads the ideas itself, with the review.
        if (!one) void lookAgain();
      }
      // Sent again, it may get the first answer: the ideas as they were then.
      else if (outcome.kind === 'done' && again) await lookAgain();
      else await store(outcome);
      return outcome;
    },
    [detail, gateway, lookAgain, paid, projectId, slug, store]
  );

  const strategy = detail?.ideas?.strategy_language ?? 'en-US';
  const addIdeas = useCallback(
    async (addition: IdeasAddition, quoteHash: string) => {
      const outcome = await paid.start<CallSummary>(
        `add:${JSON.stringify(addition)}`,
        (action) =>
          gateway.startMarketingIdeasPlanning({
            workspaceSlug: slug,
            actionInstanceId: action,
            expectedRevision: revision,
            projectId,
            body: {
              kind: 'ideas',
              strategy_language: strategy,
              execution_mode: 'byok',
              quote_hash: quoteHash,
              addition,
            },
          })
      );
      if (outcome.kind === 'done') await refresh();
      else if (outcome.kind === 'uncertain') void lookAgain();
      return outcome;
    },
    [gateway, lookAgain, paid, projectId, refresh, revision, slug, strategy]
  );

  const prepareFeedback = useCallback(
    (body: PrepareFeedback) =>
      run<FeedbackDraft>(`feedback:${JSON.stringify(body)}`, (action) =>
        gateway.prepareMarketingIdeasFeedback({
          workspaceSlug: slug,
          actionInstanceId: action,
          projectId,
          body,
        })
      ),
    [gateway, projectId, run, slug]
  );

  const draftFor = useCallback(
    async (
      combinationId: string,
      candidates: ImageSettings[],
      onPrepared?: (
        revision: number,
        settings: ImageSettings,
        combinationId: string
      ) => void
    ): Promise<CommandOutcome<string>> => {
      const tried = new Set<string>();
      let outcome: CommandOutcome<Drafts> = { kind: 'uncertain' };
      for (const settings of candidates) {
        const key = JSON.stringify(settings);
        if (tried.has(key)) continue;
        tried.add(key);
        outcome = await run<Drafts>(
          `drafts:${revision}:${combinationId}:${key}`,
          (action) =>
            gateway.prepareMarketingIdeasGeneration({
              workspaceSlug: slug,
              actionInstanceId: action,
              expectedRevision: revision,
              projectId,
              body: { ...settings, combination_id: combinationId },
            })
        );
        if (outcome.kind === 'done') {
          if (revision !== undefined)
            onPrepared?.(revision, settings, combinationId);
          break;
        }
        if (
          outcome.kind !== 'refused' ||
          outcome.problem.code !== 'ideas_drafts_already_prepared'
        )
          break;
      }
      if (outcome.kind !== 'done') return outcome;
      const draft = outcome.data.drafts.find(
        (item) => item.combination_id === combinationId
      );
      return draft
        ? { kind: 'done', data: draft.draft_id }
        : refusedHere('combination_not_found', 404);
    },
    [gateway, projectId, revision, run, slug]
  );

  /**
   * What became of a confirmed image nobody answered for: its preview knows
   * the run it became. `over`: the page has shown how it ended, so asking for
   * the image again is asking for another one.
   */
  const whatBecameOf = useCallback(
    async (start: PaidStart): Promise<'unanswered' | 'taken' | 'over'> => {
      if (start.taken || !start.preview) return 'taken';
      let status: string;
      try {
        const preview = await gateway.getGenerationPreview({
          workspaceSlug: slug,
          previewId: start.preview.id,
        });
        const runId =
          preview.kind === 'ok' && 'submitted_run_id' in preview.data
            ? preview.data.submitted_run_id
            : null;
        if (!runId) return 'unanswered';
        const made = await gateway.getGenerationRun({
          workspaceSlug: slug,
          runId,
        });
        status = made.kind === 'ok' ? made.data.status : '';
      } catch {
        return 'unanswered';
      }
      if (NOT_MADE.has(status)) return 'over';
      // From here on it is an image the page has yet to show, until it is read.
      start.taken = true;
      const now = await lookAgain();
      const known = new Set(ads?.map((item) => item.asset_version_id));
      return MADE.has(status) &&
        now?.ads.every((item) => known.has(item.asset_version_id))
        ? 'over'
        : 'taken';
    },
    [ads, gateway, lookAgain, slug]
  );

  const quoteImage = useCallback(
    async (preview: GenerationPreview): Promise<CommandOutcome<ImageQuote>> => {
      try {
        const quote = await gateway.getMarketingIdeasImageQuote({
          workspaceSlug: slug,
          projectId,
          previewId: preview.id,
        });
        if (quote.kind === 'ok') return { kind: 'done', data: quote.data };
        if (quote.kind === 'problem')
          return { kind: 'refused', problem: quote.problem };
      } catch {
        /* no answer arrived */
      }
      return { kind: 'uncertain' };
    },
    [gateway, projectId, slug]
  );

  const quoteDraft = useCallback(
    async (draftId: string): Promise<QuoteOutcome> => {
      const asked = paid.get(imageOf(draftId));
      if (asked?.preview) {
        const became = await whatBecameOf(asked);
        if (became !== 'over') {
          const { preview, quote, answer } = asked;
          return {
            kind: 'done',
            data: preview!,
            asked: became,
            quote,
            // The server's word where it is at hand, else what was confirmed.
            checked:
              became === 'taken'
                ? ((answer?.data as StartedImage | undefined)?.checked ??
                  quote?.check_included)
                : undefined,
          };
        }
        paid.settle(imageOf(draftId));
      }
      let draft;
      try {
        draft = await gateway.getGenerationDraft({
          workspaceSlug: slug,
          draftId,
        });
      } catch {
        return { kind: 'uncertain' };
      }
      if (draft.kind === 'problem')
        return { kind: 'refused', problem: draft.problem };
      if (draft.kind !== 'ok') return { kind: 'uncertain' };
      const draftRevision = draft.data.revision;
      const preview = await run<GenerationPreview>(
        `preview:${draftId}:${draftRevision}`,
        (action) =>
          gateway.createGenerationPreview({
            workspaceSlug: slug,
            actionInstanceId: action,
            draftId,
            ifMatch: draftRevision,
          })
      );
      if (!env.passIsCheckEnabled || preview.kind !== 'done') return preview;
      const quote = await quoteImage(preview.data);
      return quote.kind === 'done' ? { ...preview, quote: quote.data } : quote;
    },
    [gateway, paid, quoteImage, run, slug, whatBecameOf]
  );

  const submitPreview = useCallback(
    async (preview: GenerationPreview, quote?: ImageQuote | null) => {
      // Never the start of an image alone, whose check nobody has ordered: the
      // user is told to ask for the cost again (#383).
      if (env.passIsCheckEnabled && !quote)
        return refusedHere('preview_expired', 409);
      const confirmed = {
        preview_id: preview.id,
        preview_hash: preview.preview_hash,
      };
      const outcome = await paid.start<StartedImage>(
        imageOf(preview.draft_id),
        (action) =>
          quote
            ? gateway.startMarketingIdeasImage({
                workspaceSlug: slug,
                actionInstanceId: action,
                ifMatch: preview.draft_revision,
                projectId,
                body: { ...confirmed, quote_hash: quote.quote_hash },
              })
            : gateway.submitGenerationRun({
                workspaceSlug: slug,
                actionInstanceId: action,
                ifMatch: preview.draft_revision,
                body: confirmed,
              }),
        preview,
        quote
      );
      if (outcome.kind === 'done') await refresh();
      else if (outcome.kind === 'uncertain') void lookAgain();
      return outcome;
    },
    [gateway, lookAgain, paid, projectId, refresh, slug]
  );

  const editImage = useCallback(
    async (body: ImageEditBody) =>
      store(
        await run<IdeasDetail>(`edit:${JSON.stringify(body)}`, (action) =>
          gateway.createMarketingIdeasImageEdit({
            workspaceSlug: slug,
            actionInstanceId: action,
            projectId,
            body,
          })
        )
      ),
    [gateway, projectId, run, slug, store]
  );

  const placeUpload = useCallback(
    async (externalCreativeId: string, combinationId: string) =>
      store(
        await run<IdeasDetail>(
          `upload:${externalCreativeId}:${combinationId}`,
          (action) =>
            gateway.placeMarketingIdeasUpload({
              workspaceSlug: slug,
              actionInstanceId: action,
              projectId,
              body: {
                external_creative_id: externalCreativeId,
                combination_id: combinationId,
              },
            })
        )
      ),
    [gateway, projectId, run, slug, store]
  );

  const editClaim = useCallback(
    async (angleId: string, body: EditClaimBody) =>
      store(
        await run<IdeasDetail>(
          `claim:${revision}:${angleId}:${JSON.stringify(body)}`,
          (action) =>
            gateway.editMarketingIdeasClaim({
              workspaceSlug: slug,
              actionInstanceId: action,
              expectedRevision: revision,
              projectId,
              angleId,
              body,
            })
        )
      ),
    [gateway, projectId, revision, run, slug, store]
  );

  const deleteClaim = useCallback(
    async (angleId: string) =>
      store(
        await run<IdeasDetail>(
          `claim-delete:${revision}:${angleId}`,
          (action) =>
            gateway.deleteMarketingIdeasClaim({
              workspaceSlug: slug,
              actionInstanceId: action,
              expectedRevision: revision,
              projectId,
              angleId,
            })
        )
      ),
    [gateway, projectId, revision, run, slug, store]
  );

  const editCopy = useCallback(
    async (combinationId: string, body: EditCopyBody) =>
      store(
        await run<IdeasDetail>(
          `copy:${revision}:${combinationId}:${JSON.stringify(body)}`,
          (action) =>
            gateway.editMarketingIdeasCopy({
              workspaceSlug: slug,
              actionInstanceId: action,
              expectedRevision: revision,
              projectId,
              combinationId,
              body,
            })
        )
      ),
    [gateway, projectId, revision, run, slug, store]
  );

  return {
    verify,
    download,
    quoteCheck,
    startChecks,
    addIdeas,
    prepareFeedback,
    draftFor,
    quoteDraft,
    quoteImage,
    submitPreview,
    editImage,
    placeUpload,
    editClaim,
    deleteClaim,
    editCopy,
    refresh,
    held,
  };
}

export type Quote<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'problem'; problem: ProblemDetails }
  | { kind: 'loading' };

/**
 * What checking these ideas' unchecked ads costs at most (#197). Asked again
 * whenever the ads or their checks change, and when an ad is rejected or has
 * to be made again, or no longer (#401): the quote leaves those out. So the
 * button's number is the one the server would accept now. While passing is
 * checking that is also when a check ordered with its image could not start,
 * and is left to ask for (#383).
 */
export function useChecksQuote(
  projectId: string,
  detail: IdeasDetail | undefined,
  enabled = true
): Quote<ChecksQuote> & {
  refresh: () => Promise<void>;
  /** Reads it now, for a click to go by (#383); null when no answer arrives. */
  readNow: () => Promise<Quote<ChecksQuote> | null>;
} {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const rejected = useRejectedAds(projectId);
  const signature = (detail?.ads ?? [])
    .map((item) =>
      [
        item.asset_version_id,
        item.check?.state ?? '-',
        checkLeadsOn(item, rejected.has(item.asset_version_id)),
        ...(env.passIsCheckEnabled ? [leftToCheck(item)] : []),
      ].join(':')
    )
    .join(',');
  const read = useCallback(async () => {
    const result = await gateway.getMarketingIdeasChecksQuote({
      workspaceSlug: current.slug,
      projectId,
      executionMode: 'byok',
    });
    return result.kind === 'ok'
      ? ({ kind: 'ok', data: result.data } as const)
      : ({
          kind: 'problem',
          problem: (result as { problem: ProblemDetails }).problem,
        } as const);
  }, [current.slug, gateway, projectId]);
  const query = useSWR(
    enabled && detail
      ? [
          'marketing-ideas-checks-quote',
          current.workspaceId,
          projectId,
          signature,
        ]
      : null,
    read
  );
  const { mutate } = query;
  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);
  const readNow = useCallback(async () => {
    try {
      return (await mutate(read(), { revalidate: false })) ?? null;
    } catch {
      return null;
    }
  }, [mutate, read]);
  return { ...(query.data ?? { kind: 'loading' as const }), refresh, readNow };
}

type PlannerQuote = components['schemas']['PlannerCapabilities']['paid'];

/**
 * What one drafting call costs at most (#192, #200): the planner quote an
 * addition confirms. Read once; the server refuses a changed quote anyway.
 */
export function usePlanningQuote(enabled = true): Quote<PlannerQuote> & {
  refresh: () => Promise<void>;
} {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const query = useSWR(
    enabled ? ['marketing-ideas-planning-quote', current.workspaceId] : null,
    async () => {
      const result = await gateway.getMarketingCapabilities({
        workspaceSlug: current.slug,
      });
      return result.kind === 'ok'
        ? ({ kind: 'ok', data: result.data.paid } as const)
        : ({
            kind: 'problem',
            problem: (result as { problem: ProblemDetails }).problem,
          } as const);
    },
    { revalidateOnFocus: false }
  );
  const { mutate } = query;
  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);
  return { ...(query.data ?? { kind: 'loading' as const }), refresh };
}
