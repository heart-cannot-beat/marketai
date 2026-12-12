import { useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import {
  ladderQueryOf,
  type LadderAnswers,
  type LadderQuote,
} from '@/lib/tests/ladder-start';
import {
  generationQueryOf,
  roundQueryOf,
  type GenerationQuote,
  type LadderElement,
  type RoundAnswers,
  type RoundQuote,
} from '@/lib/tests/ladder-next';
import {
  queryOf,
  type TestAnswers,
  type TestQuote,
} from '@/lib/tests/take-to-test';

/** How long the page waits after the last keystroke before asking again. */
export const QUOTE_DEBOUNCE_MS = 350;

type Loaded<T> =
  | { kind: 'ok'; data: T; query: string }
  | { kind: 'problem'; problem: ProblemDetails; query: string };

/** The quote of one page: four states, the same for every kind of test. */
export type QuoteState<T> =
  /** The three answers are not all given yet: nothing to ask. */
  | { kind: 'idle'; refresh: () => Promise<void> }
  | { kind: 'loading'; refresh: () => Promise<void> }
  | {
      kind: 'ok';
      data: T;
      /** The quote answers exactly the answers on the page now; only then may it start a test. */
      current: boolean;
      refresh: () => Promise<void>;
    }
  | {
      kind: 'problem';
      problem: ProblemDetails;
      current: boolean;
      refresh: () => Promise<void>;
    };

export type UseTestQuote = QuoteState<TestQuote>;
export type UseLadderQuote = QuoteState<LadderQuote>;

function useDebounced<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

type QuoteResult<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'problem'; problem: ProblemDetails }
  | { kind: string };

/**
 * The debounce, the SWR read and the "is this quote about the answers on the
 * page now" check every quote shares. `fetchQuote` gets the answers as they
 * settled (JSON); the key starts with `prefix`.
 */
function useQuote<T>(
  prefix: string,
  projectId: string,
  query: object | null,
  signature: string,
  fetchQuote: (settledAnswers: string) => Promise<QuoteResult<T>>
): QuoteState<T> {
  const { current } = useWorkspace();
  const serialized = query ? JSON.stringify(query) : null;
  const settled = useDebounced(serialized, QUOTE_DEBOUNCE_MS);
  const swr = useSWR<Loaded<T>>(
    // Nothing is asked once the answers are not askable, though the debounce
    // has not caught up yet (the page just became blocked).
    settled && serialized
      ? [prefix, current.workspaceId, projectId, signature, settled]
      : null,
    async () => {
      const result = await fetchQuote(settled!);
      return result.kind === 'ok'
        ? { kind: 'ok', data: (result as { data: T }).data, query: settled! }
        : {
            kind: 'problem',
            problem: (result as { problem: ProblemDetails }).problem,
            query: settled!,
          };
    },
    { keepPreviousData: true, revalidateOnFocus: false }
  );
  const { mutate } = swr;
  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);

  if (!serialized) return { kind: 'idle', refresh };
  const loaded = swr.data;
  if (!loaded) return { kind: 'loading', refresh };
  const fresh = loaded.query === serialized && !swr.isValidating;
  return loaded.kind === 'ok'
    ? { kind: 'ok', data: loaded.data, current: fresh, refresh }
    : { kind: 'problem', problem: loaded.problem, current: fresh, refresh };
}

/**
 * The test quote (`get_marketing_test_quote`, #248) for the answers on the
 * "take to test" screen: what the round compares, whether its money is
 * enough, when the result is due and what starting costs at most. Read
 * only. It asks again a moment after the answers change, and whenever the
 * kept ads change (`signature`); the last quote stays on screen meanwhile,
 * marked as not current, so the start button never confirms a quote of
 * other answers.
 */
export function useTestQuote(
  projectId: string,
  query: TestAnswers | null,
  signature: string
): UseTestQuote {
  const gateway = useDomainGateway();
  const { current } = useWorkspace();
  return useQuote<TestQuote>(
    'marketing-test-quote',
    projectId,
    query,
    signature,
    (settled) =>
      gateway.getMarketingTestQuote({
        workspaceSlug: current.slug,
        projectId,
        query: queryOf(JSON.parse(settled) as TestAnswers),
      })
  );
}

/**
 * The ladder's quote (`get_marketing_ladder_quote`, #318) for the answers on
 * its start page: the claims round of the passed ads, the three rounds'
 * estimate and what starting costs at most. Read only, and as careful as
 * `useTestQuote`; `signature` stands for the ideas and the passed ads the
 * quote read, so a change of either asks again.
 */
export function useLadderQuote(
  projectId: string,
  query: LadderAnswers | null,
  signature: string
): UseLadderQuote {
  const gateway = useDomainGateway();
  const { current } = useWorkspace();
  return useQuote<LadderQuote>(
    'marketing-ladder-quote',
    projectId,
    query,
    signature,
    (settled) =>
      gateway.getMarketingLadderQuote({
        workspaceSlug: current.slug,
        projectId,
        query: ladderQueryOf(JSON.parse(settled) as LadderAnswers),
      })
  );
}

/**
 * The next round's quote (`get_marketing_ladder_round_quote`, #320) for the
 * answers on the round's start card: the groups, whether the money is enough
 * and fits what is left, and what starting costs at most. Read only, and as
 * careful as `useTestQuote`; `signature` stands for the ladder's revision and
 * the page coming back (after reviewing ads), so a change asks again.
 */
export function useLadderRoundQuote(
  testId: string,
  answers: RoundAnswers | null,
  signature: string
): QuoteState<RoundQuote> {
  const gateway = useDomainGateway();
  const { current } = useWorkspace();
  return useQuote<RoundQuote>(
    'marketing-ladder-round-quote',
    testId,
    answers,
    signature,
    (settled) =>
      gateway.getMarketingLadderRoundQuote({
        workspaceSlug: current.slug,
        testId,
        answers: roundQueryOf(JSON.parse(settled) as RoundAnswers),
      })
  );
}

export interface GenerationQuoteAsk {
  kind: 'expressions' | 'elements';
  /** How many new ways of telling to draft; 0 only reads what exists. */
  count: number;
  element?: LadderElement | null;
}

/**
 * What making the pictures before a ladder round costs at most, and what is
 * already made (`get_marketing_ladder_generation_quote`, #317, #321). Read
 * only; `signature` stands for the ideas the quote read.
 */
export function useLadderGenerationQuote(
  testId: string,
  query: GenerationQuoteAsk | null,
  signature: string
): QuoteState<GenerationQuote> {
  const gateway = useDomainGateway();
  const { current } = useWorkspace();
  return useQuote<GenerationQuote>(
    'marketing-ladder-generation-quote',
    testId,
    query,
    signature,
    (settled) =>
      gateway.getMarketingLadderGenerationQuote({
        workspaceSlug: current.slug,
        testId,
        answers: generationQueryOf(JSON.parse(settled) as GenerationQuoteAsk),
      })
  );
}
