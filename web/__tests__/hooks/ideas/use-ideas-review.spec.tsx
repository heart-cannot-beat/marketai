/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { IDEAS_POLL_MS, useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import { QcFailed, useIdeasQc, type QcBody } from '@/hooks/ideas/useIdeasQc';
import { useIdeasReview } from '@/hooks/ideas/useIdeasReview';
import { reviewMark, type ReviewAd } from '@/lib/ideas/review';
import {
  ad,
  check,
  ideasDetail,
  qcState,
  reviewAd,
  reviewState,
} from '../../components/ideas/fixtures';

/** The review of the ads and the pass that is the check (#382, plan 3.1). */
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
const mockGateway = {
  getMarketingIdeas: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
  getMarketingIdeasReview: jest.fn(),
  passMarketingAd: jest.fn(),
  recordMarketingAdQc: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}

function refused(code: string) {
  return {
    kind: 'problem' as const,
    status: 409,
    problem: { status: 409, title: 'x', code },
    meta: {},
  };
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

const two = ideasDetail({
  ads: [ad('av_1', 'c1'), ad('av_2', 'c2')],
  pending: [],
});
const fresh = () => reviewState([reviewAd('av_1'), reviewAd('av_2')]);
const counting = (item: ReviewAd): ReviewAd => ({
  ...item,
  pass_state: 'counts',
  exportable: true,
  reasons: [],
});

/** The review on its own, on a detail the test changes. */
function setup(detail = two, enabled = true) {
  return renderHook(
    (props: { detail: typeof two; enabled: boolean }) =>
      useIdeasReview('mp_secret', props.detail, props.enabled),
    { wrapper: Fresh, initialProps: { detail, enabled } }
  );
}

/** As the page has it: the ideas, their QC marks and their review on one cache. */
function setupPage() {
  return renderHook(
    () => {
      const project = useIdeasProject('mp_secret');
      const qc = useIdeasQc('mp_secret', project.detail, true);
      const review = useIdeasReview('mp_secret', project.detail, true);
      const mark = (id: string) =>
        reviewMark(review.byAd.get(id), qc.states.get(id));
      return { project, qc, review, mark };
    },
    { wrapper: Fresh }
  );
}

/** Answers the next requests of one kind by hand, in the order they arrive. */
function held(request: jest.Mock) {
  const releases: Array<(value: unknown) => void> = [];
  request.mockImplementation(
    () => new Promise((resolve) => releases.push(resolve))
  );
  return releases;
}
const heldPasses = () => held(mockGateway.passMarketingAd);
const heldRejects = () => held(mockGateway.recordMarketingAdQc);

const REJECT: QcBody = {
  decision: 'rejected',
  reasons: ['unusable'],
  note: '',
};
/** The marks once av_1 is rejected, and the review that knows of it. */
const marksRejected = () =>
  qcState(two, { av_1: { state: 'rejected', reasons: ['unusable'] } });
const reviewRejected = () =>
  reviewState([
    reviewAd('av_1', {
      pass_state: 'rejected',
      reasons: [{ code: 'rejected' }],
    }),
    reviewAd('av_2'),
  ]);
const reviewPassed = () =>
  reviewState([counting(reviewAd('av_1')), reviewAd('av_2')]);

beforeEach(() => {
  jest.resetAllMocks();
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(two));
  mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(two)));
  mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(fresh()));
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useIdeasReview', () => {
  it('asks for nothing while the switch is off', async () => {
    const view = setup(two, false);
    await act(async () => undefined);
    view.rerender({ detail: { ...two, revision: 9 }, enabled: false });
    await act(async () => undefined);
    expect(mockGateway.getMarketingIdeasReview).not.toHaveBeenCalled();
    expect(view.result.current).toMatchObject({
      isLoading: false,
      failed: false,
      check: undefined,
    });
    expect(view.result.current.byAd.size).toBe(0);
  });

  it('reads once and gives each ad its review, and what one check costs', async () => {
    const view = setup();
    expect(view.result.current.isLoading).toBe(true);
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(1);
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      projectId: 'mp_secret',
    });
    expect(view.result.current.byAd.get('av_2')).toEqual(reviewAd('av_2'));
    expect(view.result.current.check?.maximum_cost).toBe('0.02');
  });

  it('says the read failed, and refresh reads it again', async () => {
    mockGateway.getMarketingIdeasReview.mockResolvedValueOnce(
      refused('unavailable')
    );
    const view = setup();
    await waitFor(() => expect(view.result.current.failed).toBe(true));
    await act(async () => view.result.current.refresh());
    expect(view.result.current.failed).toBe(false);
    expect(view.result.current.byAd.size).toBe(2);
  });

  it('reads again when what it is made from changes, and only then', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    let reads = 1;
    const settle = async (detail: typeof two, more: number) => {
      view.rerender({ detail, enabled: true });
      await act(async () => undefined);
      reads += more;
      expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(reads);
    };
    const [first, second] = two.ads;
    // The same ideas read again, and one ad kept: nothing a card's review says.
    await settle({ ...two, ads: [{ ...first, kept: true }, second] }, 0);

    await settle({ ...two, revision: 4 }, 1);
    await settle({ ...two, revision: 4, ads: [first] }, 1);
    const running = { ...first, check: { ...check('maqc_1') } };
    running.check.state = 'running';
    await settle({ ...two, revision: 4, ads: [running] }, 1);
    const open = { ...first, check: check('maqc_1') };
    await settle({ ...two, revision: 4, ads: [open] }, 1);
    const redo = { ...open, status: 'needs_redo' as const };
    await settle({ ...two, revision: 4, ads: [redo] }, 1);
    const why = { ...redo, reasons: [{ code: 'facts_changed' as const }] };
    await settle({ ...two, revision: 4, ads: [why] }, 1);
    // AI starts drafting, and its outcome gets lost: both hold a pass up.
    for (const state of ['running', 'uncertain', 'failed'] as const)
      await settle(
        {
          ...two,
          revision: 4,
          ads: [why],
          latest_call: { ...two.latest_call!, state },
        },
        1
      );
  });
});

describe('useIdeasReview.pass', () => {
  it('sends the copy and check the card showed', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const releases = heldPasses();
    // The second pass waits for the first; the copy changes meanwhile.
    const onScreen = view.result.current;
    let both: Promise<unknown> = Promise.resolve();
    act(() => {
      both = Promise.all([onScreen.pass('av_1'), onScreen.pass('av_2')]);
    });
    await waitFor(() => expect(releases).toHaveLength(1));
    const newer = reviewState([
      counting(reviewAd('av_1')),
      reviewAd('av_2', { copy_hash: 'd'.repeat(64), check_id: 'check_new' }),
    ]);
    await act(async () => releases[0](ok(newer)));
    await waitFor(() => expect(releases).toHaveLength(2));
    await act(async () => {
      releases[1](ok(newer));
      await both;
    });
    expect(mockGateway.passMarketingAd.mock.calls[0][0]).toEqual({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      projectId: 'mp_secret',
      assetVersionId: 'av_1',
      body: {
        notice: 'pass_is_check',
        copy_hash: reviewAd('av_1').copy_hash,
        check_id: 'check_av_1',
      },
    });
    expect(mockGateway.passMarketingAd.mock.calls[1][0].body).toEqual({
      notice: 'pass_is_check',
      copy_hash: reviewAd('av_2').copy_hash,
      check_id: 'check_av_2',
    });
  });

  it('shows a pass at once, changes nothing else of the ad, and settles on the answer', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const releases = heldPasses();
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = view.result.current.pass('av_1');
    });
    expect(view.result.current.byAd.get('av_1')).toEqual({
      ...reviewAd('av_1'),
      pass_state: 'counts',
    });
    expect(view.result.current.byAd.get('av_2')).toEqual(reviewAd('av_2'));
    await waitFor(() => expect(releases).toHaveLength(1));
    await act(async () => {
      releases[0](
        ok(reviewState([counting(reviewAd('av_1')), reviewAd('av_2')]))
      );
      await done;
    });
    expect(view.result.current.byAd.get('av_1')).toEqual(
      counting(reviewAd('av_1'))
    );
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for an ad without a check to pass on', async () => {
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(
        reviewState([
          reviewAd('av_1', { check_id: null, blocked_by: 'check_missing' }),
        ])
      )
    );
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    for (const id of ['av_1', 'av_gone'])
      await expect(view.result.current.pass(id)).rejects.toBeInstanceOf(
        QcFailed
      );
    expect(mockGateway.passMarketingAd).not.toHaveBeenCalled();
    expect(view.result.current.byAd.get('av_1')?.pass_state).toBe('none');
  });

  it('sends passes one at a time and reads the ideas again after each', async () => {
    const view = setupPage();
    await waitFor(() => expect(view.result.current.review.byAd.size).toBe(2));
    const releases = heldPasses();
    let both: Promise<unknown> = Promise.resolve();
    act(() => {
      both = Promise.all([
        view.result.current.review.pass('av_1'),
        view.result.current.review.pass('av_2'),
      ]);
    });
    await waitFor(() => expect(releases).toHaveLength(1));
    expect(mockGateway.passMarketingAd).toHaveBeenCalledTimes(1);
    const ideas = mockGateway.getMarketingIdeas.mock.calls.length;
    const marks = mockGateway.listMarketingIdeasQc.mock.calls.length;

    // The first pass checked a fact, so the project moved on a revision. The
    // ideas are slow to answer: the next pass does not wait for them.
    let late: (value: unknown) => void = () => undefined;
    mockGateway.getMarketingIdeas.mockReturnValueOnce(
      new Promise((resolve) => (late = resolve))
    );
    await act(async () =>
      releases[0](
        ok(reviewState([counting(reviewAd('av_1')), reviewAd('av_2')]))
      )
    );
    await waitFor(() => expect(releases).toHaveLength(2));
    expect(mockGateway.passMarketingAd.mock.calls[1][0].assetVersionId).toBe(
      'av_2'
    );
    expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(ideas + 1);
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(marks + 1);
    await act(async () => late(ok({ ...two, revision: 4 })));
    // Editing a claim now names the revision the pass left behind.
    expect(view.result.current.project.detail?.revision).toBe(4);

    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok({ ...two, revision: 5 })
    );
    const all = reviewState([
      counting(reviewAd('av_1')),
      counting(reviewAd('av_2')),
    ]);
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(all));
    await act(async () => {
      releases[1](ok(all));
      await both;
    });
    await waitFor(() =>
      expect(view.result.current.project.detail?.revision).toBe(5)
    );
    expect(view.result.current.mark('av_1').state).toBe('passed');
    expect(view.result.current.mark('av_2').state).toBe('passed');
  });

  it('never shows a rejected ad as rejected again once its pass is on its way', async () => {
    const held = { av_1: { state: 'rejected' as const, reasons: ['other'] } };
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(two, held)));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(
        reviewState([
          reviewAd('av_1', {
            pass_state: 'rejected',
            reasons: [{ code: 'rejected' }],
          }),
          reviewAd('av_2'),
        ])
      )
    );
    const view = setupPage();
    await waitFor(() =>
      expect(view.result.current.mark('av_1')).toMatchObject({
        state: 'rejected',
        reasons: ['other'],
      })
    );
    const releases = heldPasses();
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = view.result.current.review.pass('av_1');
    });
    expect(view.result.current.mark('av_1').state).toBe('passed');
    await waitFor(() => expect(releases).toHaveLength(1));

    // A reading that already knows of the pass can overtake its answer.
    const passed = reviewState([counting(reviewAd('av_1')), reviewAd('av_2')]);
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(passed));
    await act(async () => view.result.current.review.refresh());
    expect(view.result.current.mark('av_1').state).toBe('passed');

    // The marks are read again after the answer, and take their time.
    let marks: (value: unknown) => void = () => undefined;
    mockGateway.listMarketingIdeasQc.mockReturnValue(
      new Promise((resolve) => (marks = resolve))
    );
    await act(async () => {
      releases[0](ok(passed));
      await done;
    });
    expect(view.result.current.mark('av_1')).toMatchObject({
      state: 'passed',
      reasons: [],
    });
    await act(async () =>
      marks(ok(qcState(two, { av_1: { state: 'passed' } })))
    );
    expect(view.result.current.mark('av_1').state).toBe('passed');
    expect(view.result.current.qc.counts.passed).toBe(1);
  });

  it('reads the review again when a pass is refused with ad_changed', async () => {
    const view = setupPage();
    await waitFor(() => expect(view.result.current.review.byAd.size).toBe(2));
    const ideas = mockGateway.getMarketingIdeas.mock.calls.length;
    const reads = mockGateway.getMarketingIdeasReview.mock.calls.length;
    mockGateway.passMarketingAd.mockResolvedValue(refused('ad_changed'));
    let read: (value: unknown) => void = () => undefined;
    mockGateway.getMarketingIdeasReview.mockReturnValue(
      new Promise((resolve) => (read = resolve))
    );
    let caught: unknown;
    let done: Promise<unknown> = Promise.resolve();
    act(() => {
      done = view.result.current.review
        .pass('av_1')
        .catch((error) => (caught = error));
    });
    await waitFor(() =>
      expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(
        reads + 1
      )
    );
    await waitFor(() =>
      expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(ideas + 1)
    );
    // The page will say that the latest version is shown: not before it is.
    expect(caught).toBeUndefined();
    const latest = reviewAd('av_1', {
      headline: 'Plug in. Sleep.',
      copy_hash: 'd'.repeat(64),
    });
    await act(async () => {
      read(ok(reviewState([latest, reviewAd('av_2')])));
      await done;
    });
    expect(caught).toBeInstanceOf(QcFailed);
    expect((caught as QcFailed).problem?.code).toBe('ad_changed');
    expect(view.result.current.review.byAd.get('av_1')).toEqual(latest);
  });

  it.each(['ad_not_passable', 'planning_in_progress'])(
    'reads both again when a pass is refused with %s',
    async (code) => {
      const view = setupPage();
      await waitFor(() => expect(view.result.current.review.byAd.size).toBe(2));
      const ideas = mockGateway.getMarketingIdeas.mock.calls.length;
      const reads = mockGateway.getMarketingIdeasReview.mock.calls.length;
      mockGateway.passMarketingAd.mockResolvedValue(refused(code));
      await act(async () => {
        await view.result.current.review.pass('av_1').catch(() => undefined);
      });
      expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(ideas + 1);
      expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(
        reads + 1
      );
    }
  );

  it('puts the ad back and asks for nothing more when refused for another reason', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    mockGateway.passMarketingAd.mockResolvedValue(refused('pass_forbidden'));
    let caught: unknown;
    await act(async () => {
      await view.result.current.pass('av_1').catch((error) => (caught = error));
    });
    expect((caught as QcFailed).problem?.code).toBe('pass_forbidden');
    expect(view.result.current.byAd.get('av_1')).toEqual(reviewAd('av_1'));
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(1);
  });

  it('repeats the same action after a lost answer', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    mockGateway.passMarketingAd.mockResolvedValueOnce({
      kind: 'reconciliation_required',
    });
    let caught: unknown;
    await act(async () => {
      await view.result.current.pass('av_1').catch((error) => (caught = error));
    });
    expect(caught).toBeInstanceOf(QcFailed);
    expect((caught as QcFailed).uncertain).toBe(true);
    expect(view.result.current.byAd.get('av_1')?.pass_state).toBe('none');

    // Another ad's pass is another action; the same one replays.
    mockGateway.passMarketingAd.mockResolvedValue(ok(fresh()));
    await act(async () => view.result.current.pass('av_2'));
    await act(async () => view.result.current.pass('av_1'));
    await act(async () => view.result.current.pass('av_1'));
    const [lost, other, again, later] =
      mockGateway.passMarketingAd.mock.calls.map(
        ([params]) => params.actionInstanceId
      );
    expect(again).toBe(lost);
    expect(other).not.toBe(lost);
    // Answered: passing it once more is a new action.
    expect(later).not.toBe(lost);
  });

  it('is as uncertain when no answer arrives at all (U50)', async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    mockGateway.passMarketingAd.mockRejectedValueOnce(
      new TypeError('Failed to fetch')
    );
    let caught: unknown;
    await act(async () => {
      await view.result.current.pass('av_1').catch((error) => (caught = error));
    });
    expect(caught).toBeInstanceOf(QcFailed);
    expect((caught as QcFailed).uncertain).toBe(true);
    expect((caught as QcFailed).problem).toBeNull();
    expect(view.result.current.byAd.get('av_1')?.pass_state).toBe('none');

    // Passed again, it is the same command.
    mockGateway.passMarketingAd.mockResolvedValue(ok(reviewPassed()));
    await act(async () => view.result.current.pass('av_1'));
    const [lost, again] = mockGateway.passMarketingAd.mock.calls.map(
      ([params]) => params
    );
    expect(again).toEqual(lost);
    expect(view.result.current.byAd.get('av_1')?.pass_state).toBe('counts');
  });
});

describe('passes and rejects of one project (U31)', () => {
  it('sends a reject only after the pass made before it, and the ad ends rejected', async () => {
    const view = setupPage();
    await waitFor(() => expect(view.result.current.review.byAd.size).toBe(2));
    const passes = heldPasses();
    const rejects = heldRejects();
    let both: Promise<unknown> = Promise.resolve();
    act(() => {
      both = Promise.all([
        view.result.current.review.pass('av_1'),
        view.result.current.qc.record('av_1', REJECT),
      ]);
    });
    await waitFor(() => expect(passes).toHaveLength(1));
    await act(async () => undefined);
    expect(rejects).toHaveLength(0);
    // The last word shows at once: the user rejected it.
    expect(view.result.current.mark('av_1').state).toBe('rejected');

    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(two, { av_1: { state: 'passed' } }))
    );
    await act(async () => passes[0](ok(reviewPassed())));
    await waitFor(() => expect(rejects).toHaveLength(1));
    expect(view.result.current.mark('av_1').state).toBe('rejected');

    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(marksRejected()));
    await act(async () => {
      rejects[0](ok(marksRejected()));
      await both;
    });
    expect(view.result.current.mark('av_1')).toMatchObject({
      state: 'rejected',
      reasons: ['unusable'],
    });
    expect(view.result.current.qc.states.get('av_1')?.state).toBe('rejected');
  });

  it('sends a pass only after the reject made before it, and the ad ends passed', async () => {
    const view = setupPage();
    await waitFor(() => expect(view.result.current.review.byAd.size).toBe(2));
    const passes = heldPasses();
    const rejects = heldRejects();
    let both: Promise<unknown> = Promise.resolve();
    act(() => {
      both = Promise.all([
        view.result.current.qc.record('av_1', REJECT),
        view.result.current.review.pass('av_1'),
      ]);
    });
    await waitFor(() => expect(rejects).toHaveLength(1));
    await act(async () => undefined);
    expect(passes).toHaveLength(0);

    await act(async () => rejects[0](ok(marksRejected())));
    await waitFor(() => expect(passes).toHaveLength(1));
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(two, { av_1: { state: 'passed' } }))
    );
    await act(async () => {
      passes[0](ok(reviewPassed()));
      await both;
    });
    expect(view.result.current.mark('av_1').state).toBe('passed');
  });

  it('keeps one order for every screen that marks, and a refused mark holds up nothing', async () => {
    // The grid and the reject screen, each with a hook of its own.
    const view = renderHook(
      () => ({
        grid: useIdeasReview('mp_secret', two, true),
        first: useIdeasQc('mp_secret', two, true),
        second: useIdeasQc('mp_secret', two, true),
      }),
      { wrapper: Fresh }
    );
    await waitFor(() => expect(view.result.current.grid.byAd.size).toBe(2));
    const passes = heldPasses();
    const rejects = heldRejects();
    let all: Promise<unknown> = Promise.resolve();
    act(() => {
      all = Promise.allSettled([
        view.result.current.first.record('av_1', REJECT),
        view.result.current.grid.pass('av_2'),
        view.result.current.second.record('av_2', REJECT),
      ]);
    });
    await waitFor(() => expect(rejects).toHaveLength(1));
    await act(async () => rejects[0](refused('ad_not_found')));
    await waitFor(() => expect(passes).toHaveLength(1));
    expect(rejects).toHaveLength(1);
    await act(async () => passes[0](refused('pass_forbidden')));
    await waitFor(() => expect(rejects).toHaveLength(2));
    await act(async () => {
      rejects[1](ok(qcState(two, { av_2: { state: 'rejected' } })));
      expect(await all).toMatchObject([
        { status: 'rejected' },
        { status: 'rejected' },
        { status: 'fulfilled' },
      ]);
    });
  });

  it('two projects do not wait for each other', async () => {
    const view = renderHook(
      () => ({
        one: useIdeasReview('mp_secret', two, true),
        other: useIdeasQc('mp_other', two, true),
      }),
      { wrapper: Fresh }
    );
    await waitFor(() => expect(view.result.current.one.byAd.size).toBe(2));
    const passes = heldPasses();
    const rejects = heldRejects();
    act(() => {
      void view.result.current.one.pass('av_1');
      void view.result.current.other.record('av_1', REJECT);
    });
    await waitFor(() => expect(passes).toHaveLength(1));
    await waitFor(() => expect(rejects).toHaveLength(1));
    // Neither is ever answered: the next test must not wait for them.
  });
});

describe('the QC marks when the ideas change (U32)', () => {
  /** av_1 rejected, by this user; the ideas are then read again, changed. */
  async function rejectedPage() {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(marksRejected()));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(reviewRejected()));
    const view = setupPage();
    await waitFor(() =>
      expect(view.result.current.mark('av_1').state).toBe('rejected')
    );
    return view;
  }
  const moved = { ...two, revision: 4 };

  it("shows a colleague's pass over the reject it settled", async () => {
    const view = await rejectedPage();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(two, { av_1: { state: 'passed' } }))
    );
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(reviewPassed()));
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(moved));
    await act(async () => view.result.current.project.refresh());
    await waitFor(() =>
      expect(view.result.current.mark('av_1').state).toBe('passed')
    );
  });

  it('never lays an old mark over a reject on its way, nor over its answer', async () => {
    const view = setupPage();
    await waitFor(() => expect(view.result.current.review.byAd.size).toBe(2));
    const rejects = heldRejects();
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = view.result.current.qc.record('av_1', REJECT);
    });
    await waitFor(() => expect(rejects).toHaveLength(1));

    // The ideas change meanwhile; the marks read then do not know the reject.
    const reads = held(mockGateway.listMarketingIdeasQc);
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(moved));
    await act(async () => view.result.current.project.refresh());
    await waitFor(() => expect(reads).toHaveLength(1));
    await act(async () => reads[0](ok(qcState(two))));
    expect(view.result.current.mark('av_1').state).toBe('rejected');

    // Read once more, and this time the reject is answered first.
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok({ ...two, revision: 5 })
    );
    await act(async () => view.result.current.project.refresh());
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => {
      rejects[0](ok(marksRejected()));
      await done;
    });
    await act(async () => reads[1](ok(qcState(two))));
    expect(view.result.current.mark('av_1')).toMatchObject({
      state: 'rejected',
      reasons: ['unusable'],
    });
  });
});

describe('useIdeasReview while a check runs', () => {
  it('keeps reading while a check is on its way', async () => {
    jest.useFakeTimers();
    const checking = reviewState([
      reviewAd('av_1', { check_id: null, blocked_by: 'check_in_progress' }),
      reviewAd('av_2'),
    ]);
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(checking));
    const view = setup();
    await act(async () => jest.advanceTimersByTimeAsync(0));
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTimeAsync(IDEAS_POLL_MS));
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(2);

    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(fresh()));
    await act(async () => jest.advanceTimersByTimeAsync(IDEAS_POLL_MS));
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(3);
    expect(view.result.current.byAd.get('av_1')?.blocked_by).toBeNull();
    await act(async () => jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 5));
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(3);
  });
});
