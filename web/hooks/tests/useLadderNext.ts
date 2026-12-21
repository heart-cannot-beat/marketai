import { useCallback } from 'react';
import { useSWRConfig } from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import { ladderKey, type MarketingLadder } from '@/hooks/tests/useLadder';
import {
  useRunner,
  useStartRunner,
  type TestCommandOutcome,
} from '@/hooks/tests/useTestStart';
import type {
  LadderCapData,
  RoundAnswers,
  RoundQuote,
} from '@/lib/tests/ladder-next';

export {
  useLadderGenerationQuote,
  type GenerationQuoteAsk,
} from '@/hooks/tests/useTestQuote';

export interface LadderRoundStartRequest {
  quote: RoundQuote;
  /** The answers the quote was read with. */
  answers: RoundAnswers;
}

/**
 * "Start round N . at most $X" (`start_marketing_ladder_round`, #320): the
 * quote the page shows, its hash and the ads of every group on it, confirmed
 * with one click; the test's revision the quote read is the If-Match. The
 * action id is kept per quote and ads until the start is answered. Reading the
 * ladder again afterwards is the page's.
 */
export function useLadderRoundStart(testId: string) {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const run = useStartRunner();
  const start = useCallback(
    (request: LadderRoundStartRequest) => {
      const ids = Array.from(
        new Set(
          request.quote.subjects.flatMap((subject) => subject.asset_version_ids)
        )
      ).sort();
      return run<MarketingLadder>(
        `round:${request.quote.quote_hash}:${ids.join(',')}`,
        (action) =>
          gateway.startMarketingLadderRound({
            workspaceSlug: current.slug,
            actionInstanceId: action,
            testId,
            expectedRevision: request.quote.test_revision,
            body: {
              answers: request.answers,
              quote_hash: request.quote.quote_hash,
              asset_version_ids: ids,
            },
          })
      );
    },
    [current.slug, gateway, run, testId]
  );
  return { start };
}

export interface RaiseCapRequest {
  /** The ladder's revision the page read; the If-Match. */
  revision: number;
  mediaBudget: string;
  maxRounds: number;
  note: string;
}

/**
 * "Raise the cap" (`raise_marketing_test_cap`, #320): the whole test's money
 * and rounds, no cost. The answer carries only the cap; the new revision is in
 * the ETag, so the ladder is read again before the next command.
 */
export function useRaiseCap(testId: string) {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const run = useRunner();
  const { mutate } = useSWRConfig();
  const raise = useCallback(
    async (
      request: RaiseCapRequest
    ): Promise<TestCommandOutcome<LadderCapData>> => {
      const outcome = await run<LadderCapData>(
        `cap:${request.revision}:${request.mediaBudget}:${request.maxRounds}:${request.note}`,
        (action) =>
          gateway.raiseMarketingTestCap({
            workspaceSlug: current.slug,
            actionInstanceId: action,
            testId,
            expectedRevision: request.revision,
            body: {
              media_budget: request.mediaBudget,
              max_small_rounds: request.maxRounds,
              note: request.note,
            },
          })
      );
      if (outcome.kind === 'done')
        await mutate(ladderKey(current.workspaceId, testId));
      return outcome;
    },
    [current.slug, current.workspaceId, gateway, mutate, run, testId]
  );
  return { raise };
}
