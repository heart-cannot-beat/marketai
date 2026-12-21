/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { useIdeasQc, useIdeasQcRead } from '@/hooks/ideas/useIdeasQc';
import { QUOTE_DEBOUNCE_MS, useLadderQuote } from '@/hooks/tests/useTestQuote';
import { useLadderStart } from '@/hooks/tests/useTestStart';
import type { LadderAnswers, LadderQuote } from '@/lib/tests/ladder-start';
import { ideasDetail } from '../../components/ideas/fixtures';

jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
const mockGateway = {
  getMarketingLadderQuote: jest.fn(),
  startMarketingLadder: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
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

const ANSWERS: LadderAnswers = {
  target_cost: '40',
  round_budget: '400',
  duration_days: 7,
  adds_to_cart_tracked: true,
};

function quote(over: Partial<LadderQuote> = {}): LadderQuote {
  return {
    available: true,
    ideas_revision: 5,
    quote_hash: 'h_1',
    subjects: [
      {
        angle_id: 'a_1',
        title: 'Charge faster',
        combination_ids: ['c_1'],
        asset_version_ids: ['av_3', 'av_1'],
        budget: '200',
        expected_adds_to_cart: 8,
      },
      {
        angle_id: 'a_2',
        title: 'Charge anywhere',
        combination_ids: ['c_2'],
        asset_version_ids: ['av_2', 'av_3'],
        budget: '200',
        expected_adds_to_cart: 8,
      },
    ],
    ...over,
  } as unknown as LadderQuote;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('useLadderQuote', () => {
  it('asks for nothing while there are no answers', async () => {
    const { result } = renderHook(() => useLadderQuote('mp_1', null, 'r1'), {
      wrapper: Fresh,
    });
    await act(async () => {
      jest.advanceTimersByTime(QUOTE_DEBOUNCE_MS * 2);
    });
    expect(result.current.kind).toBe('idle');
    expect(mockGateway.getMarketingLadderQuote).not.toHaveBeenCalled();
  });

  it('asks with a query of strings, and waits for changed answers to rest', async () => {
    mockGateway.getMarketingLadderQuote.mockResolvedValue(ok(quote()));
    const { result, rerender } = renderHook(
      ({ answers }) => useLadderQuote('mp_1', answers, 'r1'),
      { wrapper: Fresh, initialProps: { answers: ANSWERS } }
    );
    await waitFor(() => expect(result.current.kind).toBe('ok'));
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(1);
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      projectId: 'mp_1',
      query: {
        target_cost: '40',
        round_budget: '400',
        duration_days: '7',
        adds_to_cart_tracked: 'true',
      },
    });
    if (result.current.kind === 'ok') expect(result.current.current).toBe(true);

    rerender({ answers: { ...ANSWERS, adds_to_cart_tracked: false } });
    await act(async () => {
      jest.advanceTimersByTime(QUOTE_DEBOUNCE_MS - 1);
    });
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await waitFor(() =>
      expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(2)
    );
    expect(
      mockGateway.getMarketingLadderQuote.mock.calls[1][0].query
        .adds_to_cart_tracked
    ).toBe('false');
  });

  it('asks again when the signature changes', async () => {
    mockGateway.getMarketingLadderQuote.mockResolvedValue(ok(quote()));
    const { result, rerender } = renderHook(
      ({ signature }) => useLadderQuote('mp_1', ANSWERS, signature),
      { wrapper: Fresh, initialProps: { signature: 'r1:av_1' } }
    );
    await act(async () => {
      jest.advanceTimersByTime(QUOTE_DEBOUNCE_MS);
    });
    await waitFor(() => expect(result.current.kind).toBe('ok'));
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(1);
    rerender({ signature: 'r1:av_1,av_2' });
    await act(async () => {
      jest.advanceTimersByTime(QUOTE_DEBOUNCE_MS);
    });
    await waitFor(() =>
      expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(2)
    );
  });

  it('keeps the old quote, not current, while changed answers wait', async () => {
    mockGateway.getMarketingLadderQuote.mockResolvedValue(ok(quote()));
    const { result, rerender } = renderHook(
      ({ answers }) => useLadderQuote('mp_1', answers, 'r1'),
      { wrapper: Fresh, initialProps: { answers: ANSWERS } }
    );
    await act(async () => {
      jest.advanceTimersByTime(QUOTE_DEBOUNCE_MS);
    });
    await waitFor(() => expect(result.current.kind).toBe('ok'));
    rerender({ answers: { ...ANSWERS, round_budget: '500' } });
    expect(result.current.kind).toBe('ok');
    if (result.current.kind === 'ok') {
      expect(result.current.current).toBe(false);
      expect(result.current.data.quote_hash).toBe('h_1');
    }
  });

  it('reports a refusal as a problem', async () => {
    mockGateway.getMarketingLadderQuote.mockResolvedValue({
      kind: 'problem',
      problem: { code: 'ideas_not_ready' },
    });
    const { result } = renderHook(() => useLadderQuote('mp_1', ANSWERS, 'r1'), {
      wrapper: Fresh,
    });
    await act(async () => {
      jest.advanceTimersByTime(QUOTE_DEBOUNCE_MS);
    });
    await waitFor(() => expect(result.current.kind).toBe('problem'));
  });
});

describe('useLadderStart', () => {
  it('starts with the quote, its revision, and the sorted, de-duplicated ads of every claim', async () => {
    mockGateway.startMarketingLadder.mockResolvedValue({
      kind: 'created',
      status: 201,
      data: { id: 'mt_1' },
      meta: {},
    });
    const { result } = renderHook(() => useLadderStart('mp_1'), {
      wrapper: Fresh,
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.start({ quote: quote(), query: ANSWERS });
    });
    expect(outcome).toEqual({ kind: 'done', data: { id: 'mt_1' } });
    expect(mockGateway.startMarketingLadder).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      projectId: 'mp_1',
      expectedRevision: 5,
      body: {
        answers: ANSWERS,
        quote_hash: 'h_1',
        asset_version_ids: ['av_1', 'av_2', 'av_3'],
      },
    });
  });

  it('repeats the same action id until the start is answered', async () => {
    mockGateway.startMarketingLadder.mockRejectedValue(
      new TypeError('Failed to fetch')
    );
    const { result } = renderHook(() => useLadderStart('mp_1'), {
      wrapper: Fresh,
    });
    let first: unknown;
    await act(async () => {
      first = await result.current.start({ quote: quote(), query: ANSWERS });
    });
    expect(first).toEqual({ kind: 'uncertain' });
    await act(async () => {
      await result.current.start({ quote: quote(), query: ANSWERS });
    });
    const calls = mockGateway.startMarketingLadder.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].actionInstanceId).toBe(calls[1][0].actionInstanceId);
  });

  it('returns a refusal, then uses a new action id for the next try', async () => {
    mockGateway.startMarketingLadder.mockResolvedValue({
      kind: 'problem',
      status: 409,
      problem: { code: 'ladder_quote_changed' },
    });
    const { result } = renderHook(() => useLadderStart('mp_1'), {
      wrapper: Fresh,
    });
    let outcome: { kind: string; problem?: { code: string } } | undefined;
    await act(async () => {
      outcome = await result.current.start({ quote: quote(), query: ANSWERS });
    });
    expect(outcome).toEqual({
      kind: 'refused',
      problem: { code: 'ladder_quote_changed' },
    });
    await act(async () => {
      await result.current.start({ quote: quote(), query: ANSWERS });
    });
    const calls = mockGateway.startMarketingLadder.mock.calls;
    expect(calls[0][0].actionInstanceId).not.toBe(calls[1][0].actionInstanceId);
  });
});

describe('useIdeasQcRead', () => {
  const read = {
    project_id: 'mp_1',
    ads: [],
    passed_count: 3,
    rejected_count: 0,
    unchecked_count: 0,
    passed_claim_count: 2,
  };

  it('asks for nothing when off', async () => {
    jest.useRealTimers();
    const { result } = renderHook(() => useIdeasQcRead('mp_1', false), {
      wrapper: Fresh,
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.passedCount).toBeUndefined();
    expect(mockGateway.listMarketingIdeasQc).not.toHaveBeenCalled();
  });

  it('returns the passed count', async () => {
    jest.useRealTimers();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(read));
    const { result } = renderHook(() => useIdeasQcRead('mp_1', true), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.passedCount).toBe(3));
    expect(result.current.failed).toBe(false);
    expect(result.current.qc?.passed_claim_count).toBe(2);
  });

  it('shares one request with useIdeasQc', async () => {
    jest.useRealTimers();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(read));
    const detail = ideasDetail({ ads: [] });
    const { result } = renderHook(
      () => ({
        read: useIdeasQcRead('mp_1', true),
        full: useIdeasQc('mp_1', detail, true),
      }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <SWRConfig value={{ provider: () => new Map() }}>
            {children}
          </SWRConfig>
        ),
      }
    );
    await waitFor(() => expect(result.current.read.passedCount).toBe(3));
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(1);
  });

  it('reports a failed read', async () => {
    jest.useRealTimers();
    mockGateway.listMarketingIdeasQc.mockResolvedValue({
      kind: 'problem',
      problem: { code: 'x' },
    });
    const { result } = renderHook(() => useIdeasQcRead('mp_1', true), {
      wrapper: Fresh,
    });
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.passedCount).toBeUndefined();
  });
});
