/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import useSWR, { SWRConfig } from 'swr';
import {
  useLadderGenerationQuote,
  useLadderRoundStart,
  useRaiseCap,
} from '@/hooks/tests/useLadderNext';
import { useLadderRoundQuote } from '@/hooks/tests/useTestQuote';
import { ladderKey } from '@/hooks/tests/useLadder';
import type { RoundAnswers, RoundQuote } from '@/lib/tests/ladder-next';

jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
const mockGateway = {
  getMarketingLadderRoundQuote: jest.fn(),
  getMarketingLadderGenerationQuote: jest.fn(),
  startMarketingLadderRound: jest.fn(),
  raiseMarketingTestCap: jest.fn(),
  getMarketingLadder: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

const ANSWERS: RoundAnswers = {
  kind: 'new_claims',
  round_budget: '400',
  duration_days: 7,
  claim_ids: ['a_1', 'a_2'],
};

function quote(over: Partial<RoundQuote> = {}): RoundQuote {
  return {
    available: true,
    test_revision: 6,
    quote_hash: 'h_1',
    subjects: [
      { title: 'Charge faster', asset_version_ids: ['av_3', 'av_1'] },
      { title: 'Charge anywhere', asset_version_ids: ['av_2', 'av_3'] },
    ],
    ...over,
  } as unknown as RoundQuote;
}

beforeEach(() => jest.clearAllMocks());

describe('useLadderRoundQuote', () => {
  it('asks with the claim ids as an array and again when the signature changes', async () => {
    mockGateway.getMarketingLadderRoundQuote.mockResolvedValue(ok(quote()));
    const { result, rerender } = renderHook(
      ({ signature }) => useLadderRoundQuote('mt_1', ANSWERS, signature),
      { wrapper: Fresh, initialProps: { signature: '3:0' } }
    );
    await waitFor(() => expect(result.current.kind).toBe('ok'));
    expect(mockGateway.getMarketingLadderRoundQuote).toHaveBeenCalledTimes(1);
    expect(mockGateway.getMarketingLadderRoundQuote).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      testId: 'mt_1',
      answers: {
        kind: 'new_claims',
        round_budget: '400',
        duration_days: '7',
        claim_ids: ['a_1', 'a_2'],
      },
    });
    rerender({ signature: '3:1' });
    await waitFor(() =>
      expect(mockGateway.getMarketingLadderRoundQuote).toHaveBeenCalledTimes(2)
    );
  });

  it('is idle without answers', () => {
    const { result } = renderHook(
      () => useLadderRoundQuote('mt_1', null, '3:0'),
      { wrapper: Fresh }
    );
    expect(result.current.kind).toBe('idle');
    expect(mockGateway.getMarketingLadderRoundQuote).not.toHaveBeenCalled();
  });
});

describe('useLadderGenerationQuote', () => {
  it('sends the kind and the count as text, the element only for elements', async () => {
    mockGateway.getMarketingLadderGenerationQuote.mockResolvedValue(
      ok({ kind: 'expressions' })
    );
    const first = renderHook(
      () =>
        useLadderGenerationQuote(
          'mt_1',
          { kind: 'expressions', count: 2 },
          's'
        ),
      { wrapper: Fresh }
    );
    await waitFor(() => expect(first.result.current.kind).toBe('ok'));
    expect(mockGateway.getMarketingLadderGenerationQuote).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      testId: 'mt_1',
      answers: { kind: 'expressions', count: '2' },
    });
    const second = renderHook(
      () =>
        useLadderGenerationQuote(
          'mt_1',
          { kind: 'elements', count: 0, element: 'scene' },
          's'
        ),
      { wrapper: Fresh }
    );
    await waitFor(() => expect(second.result.current.kind).toBe('ok'));
    expect(
      mockGateway.getMarketingLadderGenerationQuote
    ).toHaveBeenLastCalledWith({
      workspaceSlug: 'acme',
      testId: 'mt_1',
      answers: { kind: 'elements', count: '0', element: 'scene' },
    });
  });
});

describe('useLadderRoundStart', () => {
  it('starts with the quote’s revision and the sorted union of the groups’ ads', async () => {
    mockGateway.startMarketingLadderRound.mockResolvedValue({
      kind: 'created',
      status: 201,
      data: { test_id: 'mt_1' },
      meta: {},
    });
    const { result } = renderHook(() => useLadderRoundStart('mt_1'), {
      wrapper: Fresh,
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.start({
        quote: quote(),
        answers: ANSWERS,
      });
    });
    expect(outcome).toEqual({ kind: 'done', data: { test_id: 'mt_1' } });
    expect(mockGateway.startMarketingLadderRound).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      testId: 'mt_1',
      expectedRevision: 6,
      body: {
        answers: ANSWERS,
        quote_hash: 'h_1',
        asset_version_ids: ['av_1', 'av_2', 'av_3'],
      },
    });
  });

  it('repeats the same action id until the start is answered', async () => {
    mockGateway.startMarketingLadderRound.mockResolvedValue({
      kind: 'reconciliation_required',
    });
    const { result } = renderHook(() => useLadderRoundStart('mt_1'), {
      wrapper: Fresh,
    });
    let first: unknown;
    await act(async () => {
      first = await result.current.start({ quote: quote(), answers: ANSWERS });
    });
    expect(first).toEqual({ kind: 'uncertain' });
    await act(async () => {
      await result.current.start({ quote: quote(), answers: ANSWERS });
    });
    const calls = mockGateway.startMarketingLadderRound.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1][0].actionInstanceId).toBe(calls[0][0].actionInstanceId);
  });

  it('reports a refusal', async () => {
    mockGateway.startMarketingLadderRound.mockResolvedValue({
      kind: 'problem',
      status: 409,
      problem: { code: 'ladder_round_quote_changed' },
      meta: {},
    });
    const { result } = renderHook(() => useLadderRoundStart('mt_1'), {
      wrapper: Fresh,
    });
    let outcome: { kind: string; problem?: { code: string } } | undefined;
    await act(async () => {
      outcome = await result.current.start({
        quote: quote(),
        answers: ANSWERS,
      });
    });
    expect(outcome?.kind).toBe('refused');
    expect(outcome?.problem?.code).toBe('ladder_round_quote_changed');
  });
});

describe('useRaiseCap', () => {
  const CAP = {
    media_budget: '1500',
    max_small_rounds: 4,
    spent: '300',
    remaining_budget: '1200',
    rounds_used: 1,
    remaining_rounds: 3,
  };

  it('raises with the given revision and reads the ladder again afterwards', async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(
      ok({ test_id: 'mt_1', revision: 6, rounds: [] })
    );
    mockGateway.raiseMarketingTestCap.mockResolvedValue(ok(CAP));
    const { result } = renderHook(
      () => ({
        raise: useRaiseCap('mt_1'),
        // The page's own read of the ladder, so there is a key to read again.
        ladder: useSWR(ladderKey('ws_1', 'mt_1'), () =>
          mockGateway.getMarketingLadder()
        ),
      }),
      { wrapper: Fresh }
    );
    await waitFor(() =>
      expect(mockGateway.getMarketingLadder).toHaveBeenCalledTimes(1)
    );
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.raise.raise({
        revision: 5,
        mediaBudget: '1500',
        maxRounds: 4,
        note: 'more',
      });
    });
    expect(outcome).toEqual({ kind: 'done', data: CAP });
    await waitFor(() =>
      expect(mockGateway.getMarketingLadder).toHaveBeenCalledTimes(2)
    );
    expect(mockGateway.raiseMarketingTestCap).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      testId: 'mt_1',
      expectedRevision: 5,
      body: { media_budget: '1500', max_small_rounds: 4, note: 'more' },
    });
  });

  it('keeps the same action id for an unanswered raise and does not read the ladder', async () => {
    mockGateway.raiseMarketingTestCap.mockResolvedValue({
      kind: 'reconciliation_required',
    });
    const { result } = renderHook(() => useRaiseCap('mt_1'), {
      wrapper: Fresh,
    });
    const request = {
      revision: 5,
      mediaBudget: '1500',
      maxRounds: 4,
      note: '',
    };
    let first: unknown;
    await act(async () => {
      first = await result.current.raise(request);
    });
    expect(first).toEqual({ kind: 'uncertain' });
    await act(async () => {
      await result.current.raise(request);
    });
    const calls = mockGateway.raiseMarketingTestCap.mock.calls;
    expect(calls[1][0].actionInstanceId).toBe(calls[0][0].actionInstanceId);
  });
});
