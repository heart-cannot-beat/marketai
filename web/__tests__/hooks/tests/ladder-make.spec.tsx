/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { useLadderMake } from '@/hooks/tests/useLadderMake';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import { IDEAS_POLL_MS } from '@/hooks/ideas/useIdeasProject';
import type { LadderElement, NextKind } from '@/lib/tests/ladder-next';

jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'MEMBER' },
  }),
}));
const mockGateway = {
  getMarketingIdeas: jest.fn(),
  getMarketingLadderGenerationQuote: jest.fn(),
  getMarketingCapabilities: jest.fn(),
  startMarketingIdeasPlanning: jest.fn(),
  prepareMarketingIdeasGeneration: jest.fn(),
  getGenerationDraft: jest.fn(),
  createGenerationPreview: jest.fn(),
  submitGenerationRun: jest.fn(),
  getMarketingIdeasChecksQuote: jest.fn(),
  startMarketingIdeasChecks: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));

type Phase = 'before' | 'drafted' | 'made';
type Kind = Extract<NextKind, 'expressions' | 'elements'>;

interface World {
  kind: Kind;
  mode: 'byok' | 'mock';
  phase: Phase;
  /** Reads of the ideas since the drafting call was admitted. */
  readsSincePlanning: number;
  callState: 'none' | 'running' | 'failed' | 'succeeded';
  pending: { combination_id: string; state: string }[];
  /** How the version in the elements zero quote reads once drafted. */
  missingFrom: string[];
  /** Pictures the zero quote still reports missing once the pass made them all. */
  leftAfterMade: number;
  resumeFrom: Phase;
  submits: number;
  failFirstSubmit: boolean;
  calls: string[];
  /** The pictures the zero quote must show missing before the pass makes them. */
  picturesNeeded: number;
}

let world: World;

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}
function accepted<T>(data: T) {
  return { kind: 'accepted' as const, status: 202, data, meta: {} };
}
function created<T>(data: T) {
  return { kind: 'created' as const, status: 201, data, meta: {} };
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

const STEPS = (images: number) => [
  {
    step: 'ways_of_telling',
    quantity: 0,
    unit_maximum: '0',
    maximum_cost: '0',
  },
  { step: 'images', quantity: images, unit_maximum: '0.1', maximum_cost: '0' },
  { step: 'checks', quantity: images, unit_maximum: '0.1', maximum_cost: '0' },
];

function genQuote(count: number) {
  const base = {
    test_id: 'mt_1',
    kind: world.kind,
    claim_id: 'a_1',
    count,
    images_each: 2,
    available: true,
    unavailable_reason: null,
    execution_mode: world.mode,
    maximum_cost: '1.50',
    currency: 'USD',
    image_provider: world.mode === 'mock' ? 'mock' : 'openai',
    image_model: world.mode === 'mock' ? 'mock-v1' : 'gpt-image-2',
  };
  if (world.kind === 'elements') {
    const bases = ['av_1', 'av_2'];
    const versions =
      world.phase === 'before'
        ? []
        : [
            {
              combination_id: 'cv_1',
              value: 'beach',
              images: world.phase === 'made' ? 2 : 0,
              missing: world.phase === 'made' ? world.leftAfterMade : 2,
              missing_from:
                world.phase === 'made'
                  ? bases.slice(0, world.leftAfterMade)
                  : world.missingFrom,
            },
          ];
    return {
      ...base,
      expression_id: 'e_9',
      element: 'scene',
      base_asset_version_ids: bases,
      versions,
      ways_of_telling: [],
      steps: STEPS(world.phase === 'drafted' ? world.missingFrom.length : 0),
    };
  }
  const old = {
    expression_id: 'e_0',
    combination_id: 'c_0',
    images: 2,
    missing: 0,
    in_latest_round: true,
  };
  const fresh = (n: number) => ({
    expression_id: `e_${n}`,
    combination_id: `c_${n}`,
    images: world.phase === 'made' ? 2 : 0,
    missing: world.phase === 'made' ? (n === 1 ? world.leftAfterMade : 0) : 2,
    in_latest_round: false,
  });
  const resumed = world.phase !== 'before';
  return {
    ...base,
    ways_of_telling: resumed ? [old, fresh(1), fresh(2)] : [old],
    steps: STEPS(world.phase === 'drafted' ? 4 : 0),
  };
}

function ideasDetail() {
  return {
    id: 'ip_1',
    revision:
      3 +
      (world.callState === 'none' ? 0 : 1) +
      (world.callState === 'succeeded' ? 1 : 0),
    ads: [],
    pending: world.pending,
    latest_call:
      world.callState === 'none'
        ? null
        : {
            id: 'call_1',
            state: world.callState,
            error_code:
              world.callState === 'failed' ? 'planner_output_invalid' : null,
          },
    ideas: {
      strategy_language: 'zh-CN',
      angles: [{ id: 'a_1', proposition: 'Charge faster', expressions: [] }],
      combinations: [],
    },
  };
}

function ladderOf(mode: 'byok' | 'mock' = 'byok'): MarketingLadder {
  return {
    test_id: 'mt_1',
    source_project_id: 'ip_1',
    execution_mode: mode,
    revision: 5,
  } as unknown as MarketingLadder;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  world = {
    kind: 'expressions',
    mode: 'byok',
    phase: 'before',
    readsSincePlanning: 0,
    callState: 'none',
    pending: [],
    missingFrom: ['av_1', 'av_2'],
    leftAfterMade: 0,
    resumeFrom: 'before',
    submits: 0,
    failFirstSubmit: false,
    calls: [],
    picturesNeeded: 4,
  };
  mockGateway.getMarketingIdeas.mockImplementation(async () => {
    if (world.callState === 'running') {
      world.readsSincePlanning += 1;
      if (world.readsSincePlanning >= 3) world.callState = 'succeeded';
    }
    return ok(ideasDetail());
  });
  mockGateway.getMarketingLadderGenerationQuote.mockImplementation(
    async ({ answers }: { answers: { count: string } }) =>
      ok(genQuote(Number(answers.count)))
  );
  mockGateway.getMarketingCapabilities.mockImplementation(async () => {
    world.calls.push('capabilities');
    return ok({
      paid: {
        available: true,
        unavailable_reason: null,
        quote_hash: 'ph_planner',
        provider: 'openai',
        model: 'm',
        maximum_cost: '0.5',
        currency: 'USD',
      },
    });
  });
  mockGateway.startMarketingIdeasPlanning.mockImplementation(async () => {
    world.calls.push('planning');
    world.callState = world.callState === 'none' ? 'running' : world.callState;
    world.phase = 'drafted';
    return accepted({ id: 'call_1', state: 'queued' });
  });
  mockGateway.prepareMarketingIdeasGeneration.mockImplementation(async () => {
    world.calls.push('prepare');
    return created({
      project_id: 'ip_1',
      revision: 5,
      drafts:
        world.kind === 'elements'
          ? [
              { combination_id: 'cv_1', draft_id: 'd_a' },
              { combination_id: 'cv_1', draft_id: 'd_b' },
            ]
          : [
              { combination_id: 'c_1', draft_id: 'd_1' },
              { combination_id: 'c_2', draft_id: 'd_2' },
            ],
    });
  });
  mockGateway.getGenerationDraft.mockImplementation(
    async ({ draftId }: { draftId: string }) => {
      world.calls.push(`draft:${draftId}`);
      return ok({ id: draftId, revision: 4 });
    }
  );
  mockGateway.createGenerationPreview.mockImplementation(
    async ({ draftId }: { draftId: string }) => {
      world.calls.push(`preview:${draftId}`);
      return created({
        id: `p_${draftId}`,
        draft_revision: 4,
        preview_hash: 'ph',
      });
    }
  );
  mockGateway.submitGenerationRun.mockImplementation(
    async ({ body }: { body: { preview_id: string } }) => {
      world.calls.push(`submit:${body.preview_id}`);
      if (world.failFirstSubmit) {
        world.failFirstSubmit = false;
        throw new Error('network');
      }
      world.submits += 1;
      if (world.submits >= world.picturesNeeded) world.phase = 'made';
      return accepted({ operation_id: 'op' });
    }
  );
  mockGateway.getMarketingIdeasChecksQuote.mockImplementation(
    async ({ executionMode }: { executionMode: string }) => {
      world.calls.push('checksQuote');
      return ok({
        available: true,
        unavailable_reason: null,
        execution_mode: executionMode,
        quantity: 3,
        maximum_cost: '0.3',
        quote_hash: 'ck_1',
      });
    }
  );
  mockGateway.startMarketingIdeasChecks.mockImplementation(async () => {
    world.calls.push('checksStart');
    return accepted({});
  });
});

afterEach(() => {
  jest.useRealTimers();
});

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

function setup(
  kind: Kind = 'expressions',
  element: LadderElement | null = null,
  count = 2,
  ladder = ladderOf(world.mode)
) {
  return renderHook(() => useLadderMake(ladder, kind, element, count), {
    wrapper: Fresh,
  });
}

async function ready(result: { current: ReturnType<typeof useLadderMake> }) {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500);
    });
  }
  await waitFor(() => {
    expect(result.current.mode).not.toBeNull();
    expect(result.current.quote.kind).toBe('ok');
  });
}

/** Starts a pass and lets the clock run until it ends. */
async function pass(result: { current: ReturnType<typeof useLadderMake> }) {
  let finished = false;
  await act(async () => {
    const running = result.current.run().then(() => {
      finished = true;
    });
    for (let i = 0; i < 100 && !finished; i += 1) {
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    }
    await running;
  });
}

describe('useLadderMake', () => {
  it('drafts new ways of telling, makes every picture and starts the checks', async () => {
    const { result } = setup('expressions', null, 2);
    await ready(result);
    expect(result.current.mode).toBe('fresh');
    expect(result.current.claimName).toBe('Charge faster');
    expect(result.current.stage).toBe('idle');
    const asks = mockGateway.getMarketingLadderGenerationQuote.mock.calls.map(
      ([arg]) => arg.answers
    );
    expect(asks).toEqual(
      expect.arrayContaining([
        { kind: 'expressions', count: '0' },
        { kind: 'expressions', count: '2' },
      ])
    );

    await pass(result);

    expect(world.calls).toEqual([
      'capabilities',
      'planning',
      'prepare',
      'draft:d_1',
      'preview:d_1',
      'submit:p_d_1',
      'draft:d_1',
      'preview:d_1',
      'submit:p_d_1',
      'draft:d_2',
      'preview:d_2',
      'submit:p_d_2',
      'draft:d_2',
      'preview:d_2',
      'submit:p_d_2',
      'checksQuote',
      'checksStart',
    ]);
    expect(mockGateway.startMarketingIdeasPlanning).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      expectedRevision: 3,
      projectId: 'ip_1',
      body: {
        kind: 'ideas',
        strategy_language: 'zh-CN',
        execution_mode: 'byok',
        quote_hash: 'ph_planner',
        addition: {
          kind: 'expression',
          angle_id: 'a_1',
          count: 2,
          executions: 2,
        },
      },
    });
    // The drafts are prepared at the revision read after the drafting merged.
    expect(mockGateway.prepareMarketingIdeasGeneration).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      expectedRevision: 5,
      projectId: 'ip_1',
      body: {
        provider: 'openai',
        model: 'gpt-image-2',
        aspect_ratio: '4:5',
        image_size: '1K',
        variants: 1,
      },
    });
    expect(mockGateway.submitGenerationRun).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      ifMatch: 4,
      body: { preview_id: 'p_d_1', preview_hash: 'ph' },
    });
    expect(mockGateway.getMarketingIdeasChecksQuote).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      projectId: 'ip_1',
      executionMode: 'byok',
    });
    expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      projectId: 'ip_1',
      body: { execution_mode: 'byok', quote_hash: 'ck_1' },
    });
    expect(result.current.stage).toBe('done');
    expect(result.current.made).toEqual({ done: 4, total: 4 });
    expect(result.current.missing).toBe(0);
    expect(result.current.problem).toBeNull();
  });

  it('gives each repeat of one draft its own preview identity', async () => {
    const { result } = setup('expressions', null, 2);
    await ready(result);
    await pass(result);
    const previews = mockGateway.createGenerationPreview.mock.calls.map(
      ([arg]) => arg.actionInstanceId
    );
    expect(new Set(previews).size).toBe(4);
  });

  it('compares elements: versions are drafted, only missing originals are made', async () => {
    world.kind = 'elements';
    world.missingFrom = ['av_2'];
    world.picturesNeeded = 1;
    const { result } = setup('elements', 'scene', 2);
    await ready(result);
    expect(result.current.mode).toBe('fresh');
    await pass(result);

    expect(mockGateway.startMarketingIdeasPlanning).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          addition: {
            kind: 'element_versions',
            angle_id: 'a_1',
            expression_id: 'e_9',
            element: 'scene',
            count: 2,
          },
        }),
      })
    );
    expect(mockGateway.prepareMarketingIdeasGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          provider: 'openai',
          model: 'gpt-image-2',
          aspect_ratio: '4:5',
          image_size: '1K',
          variants: 1,
          base_asset_version_ids: ['av_1', 'av_2'],
        },
      })
    );
    expect(world.calls.filter((call) => call.startsWith('submit:'))).toEqual([
      'submit:p_d_b',
    ]);
    expect(result.current.stage).toBe('done');
    expect(result.current.made).toEqual({ done: 1, total: 1 });
  });

  it('resumes without drafting and reads no second quote', async () => {
    world.phase = 'drafted';
    const { result } = setup('expressions', null, 2);
    await ready(result);
    expect(result.current.mode).toBe('resume');
    expect(result.current.quote).toBe(result.current.zero);
    const asks = mockGateway.getMarketingLadderGenerationQuote.mock.calls.map(
      ([arg]) => arg.answers.count
    );
    expect(new Set(asks)).toEqual(new Set(['0']));

    await pass(result);

    expect(world.calls).not.toContain('planning');
    expect(world.calls).not.toContain('capabilities');
    expect(world.calls[0]).toBe('prepare');
    expect(world.calls).toContain('checksStart');
    expect(result.current.stage).toBe('done');
  });

  it('uses mock for every call in Controlled Mock and never says byok', async () => {
    world.mode = 'mock';
    const { result } = setup('expressions', null, 2, ladderOf('mock'));
    await ready(result);
    await pass(result);

    expect(world.calls).not.toContain('capabilities');
    expect(mockGateway.startMarketingIdeasPlanning).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          execution_mode: 'mock',
          quote_hash: '',
        }),
      })
    );
    expect(mockGateway.prepareMarketingIdeasGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ provider: 'mock', model: 'mock-v1' }),
      })
    );
    expect(mockGateway.getMarketingIdeasChecksQuote).toHaveBeenCalledWith(
      expect.objectContaining({ executionMode: 'mock' })
    );
    expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { execution_mode: 'mock', quote_hash: 'ck_1' },
      })
    );
    for (const fn of Object.values(mockGateway)) {
      expect(JSON.stringify(fn.mock.calls)).not.toContain('byok');
    }
    expect(result.current.stage).toBe('done');
  });

  it('stops when the drafting call failed, with its error code', async () => {
    mockGateway.startMarketingIdeasPlanning.mockImplementation(async () => {
      world.calls.push('planning');
      world.callState = 'failed';
      return accepted({ id: 'call_1', state: 'queued' });
    });
    const { result } = setup('expressions', null, 2);
    await ready(result);
    await pass(result);

    expect(result.current.stage).toBe('stopped');
    expect(result.current.problem?.code).toBe('planner_output_invalid');
    expect(world.calls).not.toContain('prepare');
  });

  it('stops with planning_in_progress when the drafting result needs checking', async () => {
    mockGateway.startMarketingIdeasPlanning.mockImplementation(async () => {
      world.calls.push('planning');
      world.callState = 'succeeded';
      return accepted({ id: 'call_1', state: 'queued' });
    });
    world.callState = 'none';
    mockGateway.getMarketingIdeas.mockImplementation(async () => {
      const detail = ideasDetail();
      if (world.calls.includes('planning'))
        detail.latest_call = {
          id: 'call_1',
          state: 'uncertain' as 'running',
          error_code: null,
        };
      return ok(detail);
    });
    const { result } = setup('expressions', null, 2);
    await ready(result);
    await pass(result);

    expect(result.current.stage).toBe('stopped');
    expect(result.current.problem?.code).toBe('planning_in_progress');
    expect(world.calls).not.toContain('prepare');
  });

  it('takes missing from the final quote only: a failed pending item with a clean quote is done', async () => {
    mockGateway.submitGenerationRun.mockImplementation(
      async ({ body }: { body: { preview_id: string } }) => {
        world.calls.push(`submit:${body.preview_id}`);
        world.submits += 1;
        if (world.submits >= 4) {
          world.phase = 'made';
          world.pending = [{ combination_id: 'c_2', state: 'failed' }];
        }
        return accepted({});
      }
    );
    const { result } = setup('expressions', null, 2);
    await ready(result);
    await pass(result);

    expect(result.current.stage).toBe('done');
    expect(result.current.missing).toBe(0);
    expect(
      world.calls.filter((call) => call.startsWith('submit:'))
    ).toHaveLength(4);
    expect(world.calls.filter((call) => call === 'prepare')).toHaveLength(1);
  });

  it('ignores a failed pending item left from an earlier pass', async () => {
    world.phase = 'drafted';
    world.pending = [{ combination_id: 'c_1', state: 'failed' }];
    const { result } = setup('expressions', null, 2);
    await ready(result);
    await pass(result);

    expect(result.current.stage).toBe('done');
    expect(result.current.missing).toBe(0);
  });

  it('reports what the count 0 quote still misses after the pass', async () => {
    world.leftAfterMade = 1;
    const { result } = setup('expressions', null, 2);
    await ready(result);
    await pass(result);

    expect(result.current.stage).toBe('stopped');
    expect(result.current.missing).toBe(1);
  });

  it('stops on ideas_drafts_already_prepared', async () => {
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue(
      problem('ideas_drafts_already_prepared')
    );
    const { result } = setup('expressions', null, 2);
    await ready(result);
    await pass(result);

    expect(result.current.stage).toBe('stopped');
    expect(result.current.problem?.code).toBe('ideas_drafts_already_prepared');
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
  });

  it('ignores a second click while a pass is running', async () => {
    const { result } = setup('expressions', null, 2);
    await ready(result);
    let finished = 0;
    await act(async () => {
      const first = result.current.run().then(() => {
        finished += 1;
      });
      const second = result.current.run().then(() => {
        finished += 1;
      });
      for (let i = 0; i < 100 && finished < 2; i += 1) {
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
      }
      await Promise.all([first, second]);
    });
    expect(mockGateway.getMarketingCapabilities).toHaveBeenCalledTimes(1);
    expect(mockGateway.startMarketingIdeasPlanning).toHaveBeenCalledTimes(1);
  });

  it('replays the same action id for a picture whose answer was lost', async () => {
    world.failFirstSubmit = true;
    const { result } = setup('expressions', null, 2);
    await ready(result);
    await pass(result);
    expect(result.current.stage).toBe('stopped');
    expect(result.current.uncertain).toBe(true);
    await waitFor(() => expect(result.current.mode).toBe('resume'));

    await pass(result);

    const submits = mockGateway.submitGenerationRun.mock.calls.map(
      ([arg]) => arg
    );
    expect(submits[1].body.preview_id).toBe(submits[0].body.preview_id);
    expect(submits[1].actionInstanceId).toBe(submits[0].actionInstanceId);
    expect(result.current.stage).toBe('done');
    expect(result.current.uncertain).toBe(false);
  });

  it('stops reading the ideas when the page is left while waiting', async () => {
    mockGateway.getMarketingIdeas.mockImplementation(async () => {
      const detail = ideasDetail();
      if (world.calls.includes('planning'))
        detail.latest_call = {
          id: 'call_1',
          state: 'running',
          error_code: null,
        };
      return ok(detail);
    });
    const { result, unmount } = setup('expressions', null, 2);
    await ready(result);
    await act(async () => {
      void result.current.run();
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 2);
    });
    expect(result.current.stage).toBe('drafting');
    unmount();
    const reads = mockGateway.getMarketingIdeas.mock.calls.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 10);
    });
    expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(reads);
  });

  it('stops reading the ideas when the page is left while waiting for pictures', async () => {
    world.pending = [{ combination_id: 'c_1', state: 'queued' }];
    world.phase = 'drafted';
    const { result, unmount } = setup('expressions', null, 2);
    await ready(result);
    await act(async () => {
      void result.current.run();
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 2);
    });
    expect(result.current.stage).toBe('waiting');
    unmount();
    const reads = mockGateway.getMarketingIdeas.mock.calls.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 10);
    });
    expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(reads);
  });
});
