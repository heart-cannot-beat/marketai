import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import type { IdeasReview, ReviewAd } from '@/lib/ideas/review';
import { IDEAS_POLL_MS, ideasProjectKey } from './useIdeasProject';
import { ideasQcKey, markInTurn, QcFailed, type LoadedQc } from './useIdeasQc';

type PassBody = components['schemas']['PassAd'];

type Loaded =
  | { review: IdeasReview; problem?: undefined }
  | { review?: undefined; problem: ProblemDetails };

export interface UseIdeasReview {
  /** Each ad's review; an ad whose pass is on its way reads `pass_state: 'counts'`. */
  byAd: Map<string, ReviewAd>;
  /** What checking one ad costs at most, or why none can be started now. */
  check: IdeasReview['check'] | undefined;
  isLoading: boolean;
  failed: boolean;
  /** Reads the review again (after a failed read, or a recorded reject). */
  refresh: () => Promise<void>;
  /**
   * Passes one ad on the copy and the check its card shows; the pass shows at
   * once and is put back if refused, with `QcFailed`. Passes go to the server
   * one at a time, in one order with the rejects of `useIdeasQc`.
   */
  pass: (assetVersionId: string) => Promise<void>;
}

/** Refusals that say the page shows something old (#380). */
const OUT_OF_DATE = new Set([
  'ad_changed',
  'ad_not_passable',
  'planning_in_progress',
]);

/**
 * Everything of the ideas the review is made from, as one string: the
 * revision, the drafting call, and each ad's status, reasons and check.
 */
const madeFrom = (detail: IdeasDetail): string =>
  JSON.stringify([
    detail.revision,
    detail.latest_call?.state,
    detail.ads
      .map((item) => [
        item.asset_version_id,
        item.status,
        item.reasons,
        item.check?.id,
        item.check?.state,
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  ]);

/** The QC marks with this ad passed, when the answer to its pass says it is. */
const withPass =
  (answer: IdeasReview, assetVersionId: string) =>
  (loaded: LoadedQc | undefined): LoadedQc | undefined => {
    const worth = answer.ads.find(
      (item) => item.asset_version_id === assetVersionId
    )?.pass_state;
    if (!loaded?.qc || (worth !== 'counts' && worth !== 'confirm_again'))
      return loaded;
    return {
      qc: {
        ...loaded.qc,
        ads: loaded.qc.ads.map((mark) =>
          mark.asset_version_id === assetVersionId
            ? { ...mark, state: 'passed', reasons: [], note: '' }
            : mark
        ),
      },
    };
  };

/**
 * What the QC card of each ad shows while passing is checking
 * (`get_marketing_ideas_review`, #382), and the pass itself. Off (`enabled`
 * false) it asks for nothing. It reads again when the ideas it is made from
 * change, and every few seconds while an ad's check is on its way.
 */
export function useIdeasReview(
  projectId: string,
  detail: IdeasDetail | undefined,
  enabled: boolean
): UseIdeasReview {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const { cache, mutate: mutateKey } = useSWRConfig();
  const query = useSWR<Loaded>(
    enabled ? ['marketing-ideas-review', current.workspaceId, projectId] : null,
    async () => {
      const result = await gateway.getMarketingIdeasReview({
        workspaceSlug: current.slug,
        projectId,
      });
      return result.kind === 'ok'
        ? { review: result.data }
        : { problem: result.problem };
    },
    {
      refreshInterval: (latest) =>
        latest?.review?.ads.some(
          (item) => item.blocked_by === 'check_in_progress'
        )
          ? IDEAS_POLL_MS
          : 0,
    }
  );
  const { mutate } = query;

  const source = detail ? madeFrom(detail) : '';
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || !detail) return;
    const previous = seen.current;
    seen.current = source;
    if (previous === null || previous === source) return;
    void mutate();
    // A reject the marks hold comes before the review (`reviewMark`), so one
    // that somebody has passed since must not stay among them. What is still
    // on its way is laid over whatever this reads (`qcStates`).
    void mutateKey(ideasQcKey(current.workspaceId, projectId));
    // The string stands for the ideas: only a change in it matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, enabled, mutate, mutateKey, current.workspaceId, projectId]);

  // One action id per intended pass, kept until it is answered, so asking
  // again after a lost reply replays the same command (idempotency).
  const actions = useRef(new Map<string, string>());

  const send = useCallback(
    async (assetVersionId: string, body: PassBody) => {
      const identity = `${projectId}:${assetVersionId}:${JSON.stringify(body)}`;
      const action = actions.current.get(identity) ?? crypto.randomUUID();
      actions.current.set(identity, action);
      let result;
      try {
        result = await gateway.passMarketingAd({
          workspaceSlug: current.slug,
          actionInstanceId: action,
          projectId,
          assetVersionId,
          body,
        });
      } catch {
        // No answer arrived: it may have been recorded all the same.
        throw new QcFailed(null, true);
      }
      if (result.kind === 'ok') {
        actions.current.delete(identity);
        // A pass can check a fact, which moves the ideas on a revision, and
        // it counts among the QC marks: both are read again, and nobody waits
        // for them. The mark itself is written first, or an ad that had been
        // rejected would read as rejected again until its marks arrive.
        void mutateKey<LoadedQc>(
          ideasQcKey(current.workspaceId, projectId),
          withPass(result.data, assetVersionId)
        );
        void mutateKey(ideasProjectKey(current.workspaceId, projectId));
        await mutate({ review: result.data }, { revalidate: false });
        return;
      }
      if (result.kind === 'problem') {
        actions.current.delete(identity);
        throw new QcFailed(result.problem);
      }
      throw new QcFailed(null, true);
    },
    [current.slug, current.workspaceId, gateway, mutate, mutateKey, projectId]
  );

  // The passes not answered yet, each as its card was when the user passed
  // it, shown over the newest reading.
  const [pending, setPending] = useState<readonly ReviewAd[]>([]);
  const answered = query.data?.review;
  const byAd = useMemo(() => {
    const ads = new Map(
      answered?.ads.map((item) => [item.asset_version_id, item])
    );
    for (const item of pending)
      if (ads.has(item.asset_version_id)) ads.set(item.asset_version_id, item);
    return ads;
  }, [answered, pending]);

  const pass = useCallback(
    async (assetVersionId: string) => {
      const shown = byAd.get(assetVersionId);
      // Without a check there is nothing to pass on; the card says so.
      if (!shown?.check_id) throw new QcFailed(null);
      // Taken now, from the card the user looked at: by the time its turn
      // comes there may be a newer one, which nobody has looked at.
      const body: PassBody = {
        notice: 'pass_is_check',
        copy_hash: shown.copy_hash,
        check_id: shown.check_id,
      };
      const mark: ReviewAd = { ...shown, pass_state: 'counts' };
      setPending((marks) => [...marks, mark]);
      try {
        await markInTurn(cache, current.workspaceId, projectId, () =>
          send(assetVersionId, body)
        );
      } catch (error) {
        if (
          error instanceof QcFailed &&
          error.problem &&
          OUT_OF_DATE.has(error.problem.code)
        ) {
          void mutateKey(ideasProjectKey(current.workspaceId, projectId));
          // Awaited: the page then says that the latest version is shown.
          await mutate();
        }
        throw error;
      } finally {
        setPending((marks) => marks.filter((other) => other !== mark));
      }
    },
    [byAd, cache, current.workspaceId, mutate, mutateKey, projectId, send]
  );

  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);

  return {
    byAd,
    check: answered?.check,
    isLoading: enabled && query.data === undefined && !query.error,
    failed: Boolean(query.data?.problem) || Boolean(query.error),
    refresh,
    pass,
  };
}
