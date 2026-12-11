/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { useClaimResults } from '@/hooks/ideas/useClaimResults';
import { useLadder } from '@/hooks/tests/useLadder';
import { useTestInProgress } from '@/hooks/tests/useTestInProgress';
import { useProductTestInProgress } from '@/hooks/tests/useTestStart';
import env from '@/lib/env';

jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'MEMBER' },
  }),
}));
const mockGateway = {
  getMarketingLadder: jest.fn(),
  endMarketingLadder: jest.fn(),
  listMarketingClaimResults: jest.fn(),
  listMarketingTests: jest.fn(),
  getMarketingTest: jest.fn(),
  getMarketingRound: jest.fn(),
  getMarketingTestProgress: jest.fn(),
  getMarketingTestResult: jest.fn(),
  evaluateMarketingRound: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}

function problem(code: string, status = 409) {
  return {
    kind: 'problem' as const,
    status,
    problem: {
      type: 'about:blank',
      title: code,
      status,
      detail: '',
      instance: '',
      code,
      trace_id: 't',
      retryable: false,
      field_errors: [],
    },
    meta: {},
  };
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        revalidateOnFocus: false,
      }}
    >
      {children}
    </SWRConfig>
  );
}

const LADDER = { test_id: 'mp_test', revision: 3, rounds: [] };

beforeEach(() => {
  jest.clearAllMocks();
  env.testLadderEnabled = true;
  mockGateway.listMarketingTests.mockResolvedValue(
    ok({ product_id: 'prod_home', tests: [], earlier_tests: [] })
  );
});
afterEach(() => {
  env.testLadderEnabled = false;
});

describe('useLadder', () => {
  it('asks for nothing when the switch is off', async () => {
    env.testLadderEnabled = false;
    const { result } = renderHook(() => useLadder('mp_test'), {
      wrapper: Fresh,
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.ladder).toBeNull();
    expect(result.current.notLadder).toBe(false);
    expect(mockGateway.getMarketingLadder).not.toHaveBeenCalled();
  });

  it('reads the ladder', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(ok(LADDER));
    const { result } = renderHook(() => useLadder('mp_test'), {
      wrapper: Fresh,
    });
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.ladder).toEqual(LADDER));
    expect(result.current.notLadder).toBe(false);
    expect(result.current.failed).toBe(false);
    expect(mockGateway.getMarketingLadder).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      testId: 'mp_test',
    });
  });

  it('reads a 404 marketing_ladder_not_found as "not a ladder", not a failure', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(
      problem('marketing_ladder_not_found', 404)
    );
    const { result } = renderHook(() => useLadder('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.notLadder).toBe(true));
    expect(result.current.failed).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.ladder).toBeNull();
  });

  it('fails on any other error', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(
      problem('internal_error', 500)
    );
    const { result } = renderHook(() => useLadder('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.notLadder).toBe(false);
    expect(result.current.isLoading).toBe(false);
  });

  it('ends with the test revision and the note, then reads the ladder again', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(ok(LADDER));
    mockGateway.endMarketingLadder.mockResolvedValue(
      ok({ ...LADDER, revision: 4 })
    );
    // The product's test list is on the page too: it must follow.
    const { result } = renderHook(
      () => {
        useProductTestInProgress('prod_home');
        return useLadder('mp_test');
      },
      { wrapper: Fresh }
    );
    await waitFor(() => expect(result.current.ladder).not.toBeNull());
    await waitFor(() =>
      expect(mockGateway.listMarketingTests).toHaveBeenCalledTimes(1)
    );
    const reads = mockGateway.getMarketingLadder.mock.calls.length;
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.end('');
    });
    expect(outcome).toEqual({
      kind: 'done',
      data: { ...LADDER, revision: 4 },
    });
    expect(mockGateway.endMarketingLadder).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      testId: 'mp_test',
      expectedRevision: 3,
      body: { note: '' },
    });
    expect(mockGateway.getMarketingLadder.mock.calls.length).toBeGreaterThan(
      reads
    );
    expect(mockGateway.listMarketingTests).toHaveBeenCalledTimes(2);
  });

  it('asks again with the same action id when no answer came', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(ok(LADDER));
    mockGateway.endMarketingLadder
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(ok({ ...LADDER, revision: 4 }));
    const { result } = renderHook(() => useLadder('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.ladder).not.toBeNull());
    let first: unknown;
    await act(async () => {
      first = await result.current.end('done here');
    });
    expect(first).toEqual({ kind: 'uncertain' });
    await act(async () => {
      await result.current.end('done here');
    });
    const [one, two] = mockGateway.endMarketingLadder.mock.calls;
    expect(two[0].actionInstanceId).toBe(one[0].actionInstanceId);
  });

  it('is refused with the problem, and reads again', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(ok(LADDER));
    mockGateway.endMarketingLadder.mockResolvedValue(
      problem('stale_marketing_revision')
    );
    const { result } = renderHook(() => useLadder('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.ladder).not.toBeNull());
    const reads = mockGateway.getMarketingLadder.mock.calls.length;
    let outcome: { kind: string; problem?: { code: string } } | undefined;
    await act(async () => {
      outcome = await result.current.end('');
    });
    expect(outcome?.kind).toBe('refused');
    expect(outcome?.problem?.code).toBe('stale_marketing_revision');
    expect(mockGateway.getMarketingLadder.mock.calls.length).toBeGreaterThan(
      reads
    );
  });

  it('keeps the loaded ladder when a later read fails', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(ok(LADDER));
    mockGateway.endMarketingLadder.mockResolvedValue(
      ok({ ...LADDER, revision: 4 })
    );
    const { result } = renderHook(() => useLadder('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.ladder).not.toBeNull());
    // The read after "Stop here" fails.
    mockGateway.getMarketingLadder.mockResolvedValue(
      problem('internal_error', 500)
    );
    await act(async () => {
      await result.current.end('');
    });
    await waitFor(() =>
      expect(mockGateway.getMarketingLadder.mock.calls.length).toBeGreaterThan(
        1
      )
    );
    expect(result.current.ladder).toEqual(LADDER);
    expect(result.current.failed).toBe(false);
  });

  it('asks for nothing before the ladder is read', async () => {
    mockGateway.getMarketingLadder.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useLadder('mp_test'), {
      wrapper: Fresh,
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.end('');
    });
    expect(outcome).toEqual({ kind: 'uncertain' });
    expect(mockGateway.endMarketingLadder).not.toHaveBeenCalled();
  });
});

describe('useClaimResults', () => {
  const CLAIMS = [
    {
      angle_id: 'a1',
      rounds: [{ test_id: 't1', round_id: 'r1', ordinal: 1, outcome: 'won' }],
    },
  ];

  it('asks for nothing when not enabled', () => {
    const { result } = renderHook(() => useClaimResults('mp_ideas', false), {
      wrapper: Fresh,
    });
    expect(result.current.claims).toEqual([]);
    expect(mockGateway.listMarketingClaimResults).not.toHaveBeenCalled();
  });

  it('returns the claims', async () => {
    mockGateway.listMarketingClaimResults.mockResolvedValue(
      ok({ project_id: 'mp_ideas', claims: CLAIMS })
    );
    const { result } = renderHook(() => useClaimResults('mp_ideas', true), {
      wrapper: Fresh,
    });
    expect(result.current.claims).toEqual([]);
    await waitFor(() => expect(result.current.claims).toEqual(CLAIMS));
    expect(mockGateway.listMarketingClaimResults).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      projectId: 'mp_ideas',
    });
  });

  it('returns none, and does not throw, when it cannot be read', async () => {
    mockGateway.listMarketingClaimResults.mockResolvedValue(
      problem('internal_error', 500)
    );
    const { result } = renderHook(() => useClaimResults('mp_ideas', true), {
      wrapper: Fresh,
    });
    await waitFor(() =>
      expect(mockGateway.listMarketingClaimResults).toHaveBeenCalled()
    );
    expect(result.current.claims).toEqual([]);
  });
});

describe('useTestInProgress on a ladder', () => {
  const round = (id: string, revision: number) => ({
    id,
    ordinal: 1,
    state: 'handoff',
    revision,
    assets: [],
    handoff: { id: 'mh', state: 'ready', entries: [] },
    bindings: [],
    batches: [],
  });
  const test = (current: string) => ({
    id: 'mp_test',
    revision: 1,
    product_id: 'prod_home',
    comparison: 'claims',
    rounds: [{ id: 'r1' }, { id: 'r2' }],
    current_round_id: current,
  });
  const progress = (roundId: string, revision: number) => ({
    test_id: 'mp_test',
    round_id: roundId,
    revision,
    comparisons: [],
    deviations: [],
    changed_ads: [],
  });
  const resultOf = (revision: number) => ({
    schedule: { revision },
    evaluation: null,
  });

  function arrange(current: string) {
    const rounds: Record<string, ReturnType<typeof round>> = {
      r1: round('r1', 5),
      r2: round('r2', 1),
    };
    mockGateway.getMarketingTest.mockResolvedValue(ok(test(current)));
    mockGateway.getMarketingRound.mockImplementation(
      async ({ roundId }: { roundId: string }) => ok({ data: rounds[roundId] })
    );
    mockGateway.getMarketingTestProgress.mockImplementation(
      async ({ roundId }: { roundId: string }) =>
        ok(progress(roundId, rounds[roundId].revision))
    );
    mockGateway.getMarketingTestResult.mockImplementation(
      async ({ roundId }: { roundId: string }) =>
        ok(resultOf(rounds[roundId].revision))
    );
    mockGateway.evaluateMarketingRound.mockResolvedValue(ok({}));
  }

  it('asks for the adds to cart when the switch is on, not when it is off', async () => {
    arrange('r1');
    const on = renderHook(() => useTestInProgress('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(on.result.current.progress).toBeDefined());
    expect(mockGateway.getMarketingTestProgress).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      testId: 'mp_test',
      roundId: 'r1',
      includeAddsToCart: true,
    });
    on.unmount();

    jest.clearAllMocks();
    env.testLadderEnabled = false;
    arrange('r1');
    const off = renderHook(() => useTestInProgress('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(off.result.current.progress).toBeDefined());
    expect(mockGateway.getMarketingTestProgress).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      testId: 'mp_test',
      roundId: 'r1',
    });
  });

  it('reads the ladder again after a round command when the switch is on, and not when it is off', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(ok(LADDER));
    arrange('r1');
    const on = renderHook(
      () => {
        useLadder('mp_test');
        return useTestInProgress('mp_test');
      },
      { wrapper: Fresh }
    );
    await waitFor(() => expect(on.result.current.loading).toBe(false));
    await waitFor(() =>
      expect(mockGateway.getMarketingLadder).toHaveBeenCalledTimes(1)
    );
    await act(async () => {
      await on.result.current.seeResult();
    });
    expect(mockGateway.getMarketingLadder).toHaveBeenCalledTimes(2);
    on.unmount();

    jest.clearAllMocks();
    env.testLadderEnabled = false;
    arrange('r1');
    const off = renderHook(() => useTestInProgress('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(off.result.current.loading).toBe(false));
    await act(async () => {
      await off.result.current.seeResult();
    });
    expect(mockGateway.getMarketingLadder).not.toHaveBeenCalled();
  });

  it('counts the revision from the new round once the round changes', async () => {
    arrange('r1');
    const { result } = renderHook(() => useTestInProgress('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.seeResult();
    });
    expect(mockGateway.evaluateMarketingRound).toHaveBeenLastCalledWith(
      expect.objectContaining({ roundId: 'r1', expectedRevision: 5 })
    );

    // The next round was opened: its revision starts again at 1.
    arrange('r2');
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.round?.id).toBe('r2'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.seeResult();
    });
    expect(mockGateway.evaluateMarketingRound).toHaveBeenLastCalledWith(
      expect.objectContaining({ roundId: 'r2', expectedRevision: 1 })
    );
  });

  it('keeps the newest revision seen within one round', async () => {
    arrange('r1');
    const { result } = renderHook(() => useTestInProgress('mp_test'), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockGateway.getMarketingTestResult.mockImplementation(async () =>
      ok(resultOf(3))
    );
    mockGateway.getMarketingRound.mockImplementation(async () =>
      ok({ data: round('r1', 4) })
    );
    mockGateway.getMarketingTestProgress.mockImplementation(async () =>
      ok(progress('r1', 4))
    );
    await act(async () => {
      await result.current.refresh();
    });
    await act(async () => {
      await result.current.seeResult();
    });
    expect(mockGateway.evaluateMarketingRound).toHaveBeenLastCalledWith(
      expect.objectContaining({ roundId: 'r1', expectedRevision: 5 })
    );
  });
});
