import { useCallback } from 'react';
import useSWR from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import env from '@/lib/env';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { useRefreshProductTests } from '@/hooks/tests/useTestHistory';
import { useRunner, type TestCommandOutcome } from '@/hooks/tests/useTestStart';

export type MarketingLadder = components['schemas']['MarketingLadder'];

type Loaded =
  | { ladder: MarketingLadder; notLadder?: undefined }
  | { ladder?: undefined; notLadder: true };

/** The SWR key of one test's ladder: the round's own commands read it again too. */
export const ladderKey = (workspaceId: string, testId: string) =>
  ['marketing-ladder', workspaceId, testId] as const;

export interface UseLadder {
  ladder: MarketingLadder | null;
  /** The test is not a ladder test (a step-2 test): the page is today's. */
  notLadder: boolean;
  isLoading: boolean;
  /** The ladder could not be read for another reason; the page offers to read again. */
  failed: boolean;
  refresh: () => Promise<void>;
  /** "Stop here": ends the ladder test; the revision is the test's. */
  end: (note: string) => Promise<TestCommandOutcome<MarketingLadder>>;
}

/**
 * Whether a test is a ladder test, and the ladder (`get_marketing_ladder`,
 * test ladder). Off (switch off) it asks for nothing. A 404
 * `marketing_ladder_not_found` is "not a ladder", not a failure.
 */
export function useLadder(testId: string): UseLadder {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const run = useRunner();
  const refreshTests = useRefreshProductTests();
  const enabled = env.testLadderEnabled;

  const query = useSWR<Loaded>(
    enabled ? ladderKey(current.workspaceId, testId) : null,
    async () => {
      const result = await gateway.getMarketingLadder({
        workspaceSlug: current.slug,
        testId,
      });
      if (result.kind === 'ok') return { ladder: result.data };
      const problem = (result as { problem?: ProblemDetails }).problem;
      if (problem?.code === 'marketing_ladder_not_found')
        return { notLadder: true };
      throw problem ?? new Error('ladder-unreadable');
    },
    { revalidateOnFocus: false }
  );
  const { mutate } = query;
  const ladder = query.data?.ladder ?? null;

  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);

  const end = useCallback(
    async (note: string): Promise<TestCommandOutcome<MarketingLadder>> => {
      // Nothing to end before the ladder is read: asks for nothing.
      if (!ladder) return { kind: 'uncertain' };
      const outcome = await run<MarketingLadder>(
        `ladder-end:${testId}:${ladder.revision}`,
        (action) =>
          gateway.endMarketingLadder({
            workspaceSlug: current.slug,
            actionInstanceId: action,
            testId,
            expectedRevision: ladder.revision,
            body: { note },
          })
      );
      // Read again also after a refusal: something changed.
      if (outcome.kind !== 'uncertain')
        await Promise.all([mutate(), refreshTests()]);
      return outcome;
    },
    [current.slug, gateway, ladder, mutate, refreshTests, run, testId]
  );

  return {
    ladder,
    notLadder: query.data?.notLadder === true,
    isLoading: enabled && query.data === undefined && !query.error,
    // A failed re-read keeps the ladder already on the page: only no data is a failure.
    failed: enabled && Boolean(query.error) && query.data === undefined,
    refresh,
    end,
  };
}
