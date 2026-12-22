import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSWR, { useSWRConfig, type Cache, type SWRConfiguration } from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import env from '@/lib/env';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import {
  passedIds,
  qcCounts,
  qcStates,
  type IdeasQc,
  type PendingQc,
  type QcCounts,
  type QcMark,
} from '@/lib/ideas/qc';

export type QcBody = components['schemas']['RecordAdQc'];

/** Why a quality mark did not go through, for the page to say. */
export class QcFailed extends Error {
  constructor(
    readonly problem: ProblemDetails | null,
    readonly uncertain = false
  ) {
    super('ideas-qc-failed');
  }
}

export interface UseIdeasQcResult {
  states: Map<string, QcMark>;
  counts: QcCounts;
  passed: Set<string>;
  isLoading: boolean;
  failed: boolean;
  /** Reads the marks again (after a failed read). */
  refresh: () => Promise<void>;
  /**
   * Marks one ad passed or rejected; the mark shows at once and is put back
   * if refused. Marks go to the server one at a time, in the order they were
   * made, like the keep marks (#285), passes of `useIdeasReview` included.
   */
  record: (assetVersionId: string, body: QcBody) => Promise<void>;
}

/** The SWR key of one project's quality marks; a pass that is the check (`useIdeasReview`) writes its mark here too. */
export const ideasQcKey = (workspaceId: string, projectId: string) =>
  ['marketing-ideas-qc', workspaceId, projectId] as const;

export type LoadedQc =
  | { qc: IdeasQc; problem?: undefined }
  | { qc?: undefined; problem: ProblemDetails };

/** The last mark of each project still waiting or on its way, for each SWR cache. */
const lastMarks = new WeakMap<Cache, Map<string, Promise<void>>>();

/**
 * Sends one mark of a project's ads, a pass or a reject, after every mark
 * made before it, whichever hook or screen made that one. The server keeps
 * the latest mark it was given, so one overtaken by an earlier one would lose
 * to it (#382); and the newest answer then holds every earlier mark (the same
 * reason as `setKept`, #285). A mark that fails does not stop the next.
 *
 * The order belongs to the cache the answers are written to: the whole app
 * shares one, and a test that has its own waits for no other test's marks.
 */
export function markInTurn(
  cache: Cache,
  workspaceId: string,
  projectId: string,
  send: () => Promise<void>
): Promise<void> {
  const last = lastMarks.get(cache) ?? new Map<string, Promise<void>>();
  lastMarks.set(cache, last);
  const project = `${workspaceId}:${projectId}`;
  const turn = (last.get(project) ?? Promise.resolve()).then(send);
  const settled = () => {
    // Nobody came after it: the next mark has nothing to wait for.
    if (last.get(project) === over) last.delete(project);
  };
  const over = turn.then(settled, settled);
  last.set(project, over);
  return turn;
}

function useIdeasQcQuery(
  projectId: string,
  enabled: boolean,
  options?: SWRConfiguration<LoadedQc>
) {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  return useSWR<LoadedQc>(
    enabled ? ideasQcKey(current.workspaceId, projectId) : null,
    async () => {
      const result = await gateway.listMarketingIdeasQc({
        workspaceSlug: current.slug,
        projectId,
      });
      return result.kind === 'ok'
        ? { qc: result.data }
        : { problem: result.problem };
    },
    options
  );
}

/** Module-level: SWR reads the options of every render. */
const FOLLOWS = { revalidateOnMount: false } as const;

/**
 * The ads the server holds as rejected, as the page last heard it (#401): it
 * follows the marks `useIdeasQc` reads and writes, and does not read them
 * again by itself. It shares that query with its fetcher: SWR lets the first
 * hook of a key do a refresh, and one that cannot fetch would swallow it.
 * None without the test ladder, where nothing can be rejected.
 */
export function useRejectedAds(projectId: string): ReadonlySet<string> {
  const { data } = useIdeasQcQuery(projectId, env.testLadderEnabled, FOLLOWS);
  return useMemo(
    () =>
      new Set(
        (data?.qc?.ads ?? [])
          .filter((mark) => mark.state === 'rejected')
          .map((mark) => mark.asset_version_id)
      ),
    [data]
  );
}

export interface UseIdeasQcReadResult {
  qc: IdeasQc | undefined;
  /** How many ads passed, as the server counts them; `undefined` until read. */
  passedCount: number | undefined;
  isLoading: boolean;
  failed: boolean;
  refresh: () => Promise<void>;
}

/**
 * The quality marks, read only: for the pages that need the server's count
 * of passed ads without the ideas (the test history). Shares the cache of
 * `useIdeasQc`. Off (`enabled` false) it asks for nothing.
 */
export function useIdeasQcRead(
  projectId: string,
  enabled: boolean
): UseIdeasQcReadResult {
  const query = useIdeasQcQuery(projectId, enabled);
  const { mutate } = query;
  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);
  const qc = query.data?.qc;
  return {
    qc,
    passedCount: qc?.passed_count,
    isLoading: enabled && query.data === undefined && !query.error,
    failed: Boolean(query.data?.problem) || Boolean(query.error),
    refresh,
  };
}

/**
 * The quality marks of one product's ads (`list_marketing_ideas_qc`, test
 * ladder). Off (`enabled` false) it asks for nothing. It reads again when the
 * set of ads changes (a redo, an addition, an upload brings new pictures);
 * until then a new picture is unchecked.
 */
export function useIdeasQc(
  projectId: string,
  detail: IdeasDetail | undefined,
  enabled: boolean
): UseIdeasQcResult {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const query = useIdeasQcQuery(projectId, enabled);
  const { mutate } = query;
  const { cache } = useSWRConfig();

  const adIds = detail
    ? detail.ads
        .map((item) => item.asset_version_id)
        .sort()
        .join(',')
    : '';
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || !detail) return;
    const previous = seen.current;
    seen.current = adIds;
    if (previous !== null && previous !== adIds) void mutate();
    // The ids string stands for the ads: only a change in it matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adIds, enabled, mutate]);

  // One action id per intended body, kept until it is answered, so asking
  // again after a lost reply replays the same command (idempotency).
  const actions = useRef(new Map<string, string>());

  const send = useCallback(
    async (assetVersionId: string, body: QcBody) => {
      const identity = `${projectId}:${assetVersionId}:${JSON.stringify(body)}`;
      const action = actions.current.get(identity) ?? crypto.randomUUID();
      actions.current.set(identity, action);
      const result = await gateway.recordMarketingAdQc({
        workspaceSlug: current.slug,
        actionInstanceId: action,
        projectId,
        assetVersionId,
        body,
      });
      if (result.kind === 'ok') {
        actions.current.delete(identity);
        await mutate({ qc: result.data }, { revalidate: false });
        return;
      }
      if (result.kind === 'problem') {
        actions.current.delete(identity);
        throw new QcFailed(result.problem);
      }
      throw new QcFailed(null, true);
    },
    [current.slug, gateway, mutate, projectId]
  );

  const [pending, setPending] = useState<readonly PendingQc[]>([]);
  const record = useCallback(
    async (assetVersionId: string, body: QcBody) => {
      const mark: PendingQc = {
        assetVersionId,
        decision: body.decision,
        reasons: body.reasons,
        note: body.note,
      };
      setPending((marks) => [...marks, mark]);
      try {
        await markInTurn(cache, current.workspaceId, projectId, () =>
          send(assetVersionId, body)
        );
      } finally {
        setPending((marks) => marks.filter((other) => other !== mark));
      }
    },
    [cache, current.workspaceId, projectId, send]
  );

  const answered = query.data?.qc;
  const states = useMemo(
    () =>
      detail ? qcStates(detail, answered, pending) : new Map<string, QcMark>(),
    [detail, answered, pending]
  );
  const counts = useMemo(
    () =>
      detail
        ? qcCounts(detail, states)
        : { passed: 0, unchecked: 0, claims: 0 },
    [detail, states]
  );
  const passed = useMemo(
    () => (detail ? passedIds(detail, states) : new Set<string>()),
    [detail, states]
  );

  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);

  return {
    states,
    counts,
    passed,
    isLoading: enabled && query.data === undefined && !query.error,
    failed: Boolean(query.data?.problem) || Boolean(query.error),
    refresh,
    record,
  };
}
