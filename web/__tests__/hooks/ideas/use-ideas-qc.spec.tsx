/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import {
  markInTurn,
  QcFailed,
  useIdeasQc,
  type QcBody,
} from '@/hooks/ideas/useIdeasQc';
import { ad, ideasDetail } from '../../components/ideas/fixtures';

jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
const mockGateway = {
  listMarketingIdeasQc: jest.fn(),
  recordMarketingAdQc: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}

function qc(...marks: Array<[string, 'unchecked' | 'passed' | 'rejected']>) {
  return {
    project_id: 'mp_secret',
    ads: marks.map(([id, state]) => ({
      asset_version_id: id,
      state,
      reasons: state === 'rejected' ? ['unusable'] : [],
      note: '',
    })),
    passed_count: 0,
    rejected_count: 0,
    unchecked_count: 0,
    passed_claim_count: 0,
  };
}

const PASS: QcBody = { decision: 'passed', reasons: [], note: '' };
const REJECT: QcBody = {
  decision: 'rejected',
  reasons: ['unusable'],
  note: '',
};

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

const two = ideasDetail({
  ads: [ad('av_1', 'c_1'), ad('av_2', 'c_1')].map((item) => ({
    ...item,
    angle_id: 'a_1',
  })),
});

function setup(detail = two, enabled = true) {
  return renderHook(
    (props: { detail: typeof two; enabled: boolean }) =>
      useIdeasQc('mp_secret', props.detail, props.enabled),
    { wrapper: Fresh, initialProps: { detail, enabled } }
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGateway.listMarketingIdeasQc.mockResolvedValue(
    ok(qc(['av_1', 'unchecked'], ['av_2', 'unchecked']))
  );
});

describe('useIdeasQc (F1)', () => {
  it('asks for nothing while the switch is off', async () => {
    const view = setup(two, false);
    await act(async () => undefined);
    expect(mockGateway.listMarketingIdeasQc).not.toHaveBeenCalled();
    expect(view.result.current.counts.passed).toBe(0);
  });

  it('reads once and gives the states and counts', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qc(['av_1', 'passed'], ['av_2', 'unchecked']))
    );
    const view = setup();
    await waitFor(() =>
      expect(view.result.current.states.get('av_1')?.state).toBe('passed')
    );
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(1);
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      projectId: 'mp_secret',
    });
    expect(view.result.current.counts).toEqual({
      passed: 1,
      unchecked: 1,
      claims: 1,
    });
    expect(view.result.current.passed).toEqual(new Set(['av_1']));
  });

  it('shows a mark at once, sends it, and settles on the answer', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    let release: (value: unknown) => void = () => undefined;
    mockGateway.recordMarketingAdQc.mockReturnValue(
      new Promise((resolve) => (release = resolve))
    );
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = view.result.current.record('av_1', PASS);
    });
    expect(view.result.current.states.get('av_1')?.state).toBe('passed');
    await waitFor(() =>
      expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledTimes(1)
    );
    expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      projectId: 'mp_secret',
      assetVersionId: 'av_1',
      body: PASS,
    });
    await act(async () => {
      release(ok(qc(['av_1', 'passed'], ['av_2', 'unchecked'])));
      await done;
    });
    expect(view.result.current.states.get('av_1')?.state).toBe('passed');
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(1);
  });

  it('sends two marks one after the other, in order', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const releases: Array<(value: unknown) => void> = [];
    mockGateway.recordMarketingAdQc.mockImplementation(
      () => new Promise((resolve) => releases.push(resolve))
    );
    let both: Promise<unknown> = Promise.resolve();
    act(() => {
      both = Promise.all([
        view.result.current.record('av_1', PASS),
        view.result.current.record('av_2', REJECT),
      ]);
    });
    await waitFor(() => expect(releases).toHaveLength(1));
    expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledTimes(1);
    await act(async () => {
      releases[0](ok(qc(['av_1', 'passed'], ['av_2', 'unchecked'])));
    });
    await waitFor(() => expect(releases).toHaveLength(2));
    expect(
      mockGateway.recordMarketingAdQc.mock.calls[1][0].assetVersionId
    ).toBe('av_2');
    await act(async () => {
      releases[1](ok(qc(['av_1', 'passed'], ['av_2', 'rejected'])));
      await both;
    });
    expect(view.result.current.states.get('av_2')?.state).toBe('rejected');
  });

  it('puts the mark back and throws when refused', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const problem = { status: 409, title: 'x', code: 'ad_needs_redo' };
    mockGateway.recordMarketingAdQc.mockResolvedValue({
      kind: 'problem',
      status: 409,
      problem,
    });
    let caught: unknown;
    await act(async () => {
      await view.result.current.record('av_1', PASS).catch((e) => (caught = e));
    });
    expect(caught).toBeInstanceOf(QcFailed);
    expect((caught as QcFailed).problem).toEqual(problem);
    expect(view.result.current.states.get('av_1')?.state).toBe('unchecked');
  });

  it('replays the same action id after no answer, and a new one for a different body', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    mockGateway.recordMarketingAdQc.mockResolvedValueOnce({
      kind: 'reconciliation_required',
    });
    let caught: unknown;
    await act(async () => {
      await view.result.current.record('av_1', PASS).catch((e) => (caught = e));
    });
    expect(caught).toBeInstanceOf(QcFailed);
    expect((caught as QcFailed).uncertain).toBe(true);
    expect(view.result.current.states.get('av_1')?.state).toBe('unchecked');

    mockGateway.recordMarketingAdQc.mockResolvedValue(
      ok(qc(['av_1', 'passed'], ['av_2', 'unchecked']))
    );
    await act(async () => view.result.current.record('av_1', PASS));
    const [first, second] = mockGateway.recordMarketingAdQc.mock.calls;
    expect(second[0].actionInstanceId).toBe(first[0].actionInstanceId);

    mockGateway.recordMarketingAdQc.mockResolvedValue(
      ok(qc(['av_1', 'rejected'], ['av_2', 'unchecked']))
    );
    await act(async () => view.result.current.record('av_1', REJECT));
    expect(
      mockGateway.recordMarketingAdQc.mock.calls[2][0].actionInstanceId
    ).not.toBe(first[0].actionInstanceId);
  });

  it('asks again when an ad appears', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(1);
    view.rerender({
      detail: ideasDetail({
        ads: [...two.ads, { ...ad('av_3', 'c_1'), angle_id: 'a_1' }],
      }),
      enabled: true,
    });
    await waitFor(() =>
      expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(2)
    );
  });

  it('says the read failed, and refresh reads it again', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValueOnce({
      kind: 'problem',
      status: 503,
      problem: { code: 'unavailable' },
      meta: {},
    });
    const view = setup();
    await waitFor(() => expect(view.result.current.failed).toBe(true));
    expect(view.result.current.isLoading).toBe(false);
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qc(['av_1', 'passed'], ['av_2', 'unchecked']))
    );
    await act(async () => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.failed).toBe(false));
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(2);
    expect(view.result.current.states.get('av_1')?.state).toBe('passed');
  });
});

describe('markInTurn (#382)', () => {
  it('goes on after a mark that fails, and keeps nothing once all are settled', async () => {
    // The only way to see what is kept: the map it holds for this cache.
    const held = jest.spyOn(WeakMap.prototype, 'set');
    const cache = new Map();
    const order: string[] = [];
    const failing = markInTurn(cache, 'ws_1', 'mp_1', async () => {
      order.push('first');
      throw new QcFailed(null);
    });
    const next = markInTurn(cache, 'ws_1', 'mp_1', async () => {
      order.push('second');
    });
    const kept = held.mock.calls.find(([key]) => key === cache)![1];
    held.mockRestore();
    expect(kept.size).toBe(1);
    await expect(failing).rejects.toBeInstanceOf(QcFailed);
    await next;
    expect(order).toEqual(['first', 'second']);
    await act(async () => undefined);
    expect(kept.size).toBe(0);
  });
});
