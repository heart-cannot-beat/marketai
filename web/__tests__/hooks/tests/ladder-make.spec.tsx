/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { SWRConfig } from 'swr';
import { LadderMake as LadderMakeCard } from '@/components/tests/LadderMake';
import { useLadderMake } from '@/hooks/tests/useLadderMake';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import { IDEAS_POLL_MS } from '@/hooks/ideas/useIdeasProject';
import type { LadderElement, NextKind } from '@/lib/tests/ladder-next';

jest.mock('next/router', () => ({
  useRouter: () => ({
    asPath: '/w/acme/p/prod_home/tests/mt_1',
    query: {},
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));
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

type Kind = Extract<NextKind, 'expressions' | 'elements'>;

/**
 * The server the pass talks to, as small as it can be and still honest: the
 * quotes are worked out from the pictures it holds, every preview is new,
 * and a submit is paid once per action id.
 */
interface World {
  kind: Kind;
  mode: 'byok' | 'mock';
  /** The drafting call's new ways of telling (or versions) are in the ideas. */
  drafted: boolean;
  /** The claim has a way of telling (`c_9`) the latest round did not use (run 6). */
  unusedWay: boolean;
  readsSincePlanning: number;
  callState: 'none' | 'running' | 'failed' | 'succeeded';
  /** The drafting call keeps running. */
  callStuck: boolean;
  /** Revisions another tab added to the ideas. */
  elsewhere: number;
  pending: { combination_id: string; state: string }[];
  /** Pictures the server counts: per way (`c_n`) or per version and original (`cv_1:av_n`). */
  pictures: Record<string, number>;
  /** At most this many pictures of a way count (Controlled Mock reuses an identical second one). */
  most: Record<string, number>;
  /** The checks of the new pictures were started. */
  checked: boolean;
  /** No OpenAI key: a quote with pictures to make is unavailable. */
  noKey: boolean;
  /** The first submit is taken but its answer is lost; it counts when its action id comes again. */
  loseFirstSubmit: boolean;
  /** No submit gets an answer (nothing reaches the server). */
  submitsLost: boolean;
  /** How a submit sent again with a lost action id is answered. */
  resentRefusal: string | null;
  inFlight: Set<string>;
  /** Every action id a picture was paid with. */
  paid: Set<string>;
  previews: number;
  previewDraft: Record<string, string>;
  calls: string[];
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

const BASES = ['av_1', 'av_2'];

function ways() {
  const way = (n: number, inLatest: boolean) => {
    const id = `c_${n}`;
    const images = Math.min(world.pictures[id] ?? 0, world.most[id] ?? 2);
    return {
      expression_id: `e_${n}`,
      combination_id: id,
      images,
      missing: 2 - images,
      in_latest_round: inLatest,
    };
  };
  return [
    way(0, true),
    ...(world.unusedWay ? [way(9, false)] : []),
    ...(world.drafted ? [way(1, false), way(2, false)] : []),
  ];
}

function versions() {
  if (!world.drafted) return [];
  const from = BASES.filter((base) => !world.pictures[`cv_1:${base}`]);
  return [
    {
      combination_id: 'cv_1',
      value: 'beach',
      images: BASES.length - from.length,
      missing: from.length,
      missing_from: from,
    },
  ];
}

const money = (value: number) => value.toFixed(2);

function genQuote(count: number) {
  const elements = world.kind === 'elements';
  const vs = elements ? versions() : [];
  const ws = elements ? [] : ways();
  const missing = elements
    ? vs.reduce((sum, version) => sum + version.missing_from.length, 0)
    : ws.reduce((sum, way) => sum + way.missing, 0);
  const made = elements
    ? vs.reduce((sum, version) => sum + version.images, 0)
    : ws
        .filter((way) => !way.in_latest_round)
        .reduce((sum, way) => sum + way.images, 0);
  const drafting = count > 0 ? 1 : 0;
  const images = count * (elements ? BASES.length : 2) + missing;
  const checks = images + (world.checked ? 0 : made);
  const planning = world.callState === 'running';
  const keyless = world.noKey && images > 0;
  const available = !planning && !keyless;
  return {
    test_id: 'mt_1',
    kind: world.kind,
    claim_id: 'a_1',
    count,
    images_each: elements ? BASES.length : 2,
    available,
    unavailable_reason: planning
      ? 'planning_in_progress'
      : keyless
        ? 'openai_key_required'
        : null,
    execution_mode: world.mode,
    maximum_cost: available
      ? money(0.05 * drafting + 0.25 * images + 0.1 * checks)
      : '0',
    currency: 'USD',
    image_provider: world.mode === 'mock' ? 'mock' : 'openai',
    image_model: world.mode === 'mock' ? 'mock-v1' : 'gpt-image-2',
    ...(elements
      ? {
          expression_id: 'e_9',
          element: 'scene',
          base_asset_version_ids: BASES,
        }
      : {}),
    versions: vs,
    ways_of_telling: ws,
    steps: [
      {
        step: elements ? 'element_versions' : 'ways_of_telling',
        quantity: drafting,
        unit_maximum: '0.05',
        maximum_cost: money(0.05 * drafting),
      },
      {
        step: 'images',
        quantity: images,
        unit_maximum: '0.25',
        maximum_cost: money(0.25 * images),
      },
      {
        step: 'checks',
        quantity: checks,
        unit_maximum: '0.1',
        maximum_cost: money(0.1 * checks),
      },
    ],
  };
}

function ideasDetail() {
  return {
    id: 'ip_1',
    revision:
      3 +
      world.elsewhere +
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

/** The picture a draft makes: a way of telling, or a version from one original. */
function pictureOf(draftId: string): string {
  if (draftId === 'd_a') return 'cv_1:av_1';
  if (draftId === 'd_b') return 'cv_1:av_2';
  return `c_${draftId.slice(2)}`;
}

function ladderOf(mode: 'byok' | 'mock' = 'byok'): MarketingLadder {
  return {
    test_id: 'mt_1',
    source_project_id: 'ip_1',
    execution_mode: mode,
    revision: 5,
    rounds: [{ id: 'r_1' }],
  } as unknown as MarketingLadder;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  world = {
    kind: 'expressions',
    mode: 'byok',
    drafted: false,
    unusedWay: false,
    readsSincePlanning: 0,
    callState: 'none',
    callStuck: false,
    elsewhere: 0,
    pending: [],
    pictures: { c_0: 2 },
    most: {},
    checked: false,
    noKey: false,
    loseFirstSubmit: false,
    submitsLost: false,
    resentRefusal: null,
    inFlight: new Set(),
    paid: new Set(),
    previews: 0,
    previewDraft: {},
    calls: [],
  };
  mockGateway.getMarketingIdeas.mockImplementation(async () => {
    if (world.callState === 'running' && !world.callStuck) {
      world.readsSincePlanning += 1;
      if (world.readsSincePlanning >= 3) {
        world.callState = 'succeeded';
        world.drafted = true;
      }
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
          : ways().map((way) => ({
              combination_id: way.combination_id,
              draft_id: `d_${way.combination_id.slice(2)}`,
            })),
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
      world.previews += 1;
      const id = `p_${world.previews}`;
      world.previewDraft[id] = draftId;
      return created({
        id,
        draft_revision: 4,
        preview_hash: `ph_${world.previews}`,
      });
    }
  );
  mockGateway.submitGenerationRun.mockImplementation(
    async ({
      actionInstanceId,
      body,
    }: {
      actionInstanceId: string;
      body: { preview_id: string };
    }) => {
      world.calls.push(`submit:${body.preview_id}`);
      if (world.submitsLost) throw new Error('network');
      const picture = pictureOf(world.previewDraft[body.preview_id]);
      if (world.inFlight.has(actionInstanceId)) {
        world.inFlight.delete(actionInstanceId);
        if (world.resentRefusal) {
          world.paid.delete(actionInstanceId);
          return problem(world.resentRefusal);
        }
        world.pictures[picture] = (world.pictures[picture] ?? 0) + 1;
        return accepted({ operation_id: 'op' });
      }
      world.paid.add(actionInstanceId);
      if (world.loseFirstSubmit) {
        // Taken, still being worked on, and the answer never arrives.
        world.loseFirstSubmit = false;
        world.inFlight.add(actionInstanceId);
        throw new Error('network');
      }
      world.pictures[picture] = (world.pictures[picture] ?? 0) + 1;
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
    world.checked = true;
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

type Result = { current: ReturnType<typeof useLadderMake> };

/** Lets the ideas and both quotes be read, and waits until the quotes answer the page now. */
async function settle(result: Result) {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500);
    });
  }
  await waitFor(() => {
    const { zero, quote } = result.current;
    expect(zero.kind === 'ok' && zero.current).toBe(true);
    expect(quote.kind === 'ok' && quote.current).toBe(true);
  });
}

/** Starts a pass of `count` and lets the clock run until it ends. */
async function pass(result: Result, count: number) {
  let finished = false;
  await act(async () => {
    const running = result.current.run(count).then(() => {
      finished = true;
    });
    for (let i = 0; i < 100 && !finished; i += 1) {
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    }
    await running;
  });
}

const quoteReads = () =>
  mockGateway.getMarketingLadderGenerationQuote.mock.calls.length;

describe('useLadderMake', () => {
  it('drafts new ways of telling, makes every picture and starts the checks', async () => {
    const { result } = setup('expressions', null, 2);
    await settle(result);
    expect(result.current.claimName).toBe('Charge faster');
    expect(result.current.stage).toBe('idle');
    expect(result.current.ready).toBe(true);
    const asks = mockGateway.getMarketingLadderGenerationQuote.mock.calls.map(
      ([arg]) => arg.answers
    );
    expect(asks).toEqual(
      expect.arrayContaining([
        { kind: 'expressions', count: '0' },
        { kind: 'expressions', count: '2' },
      ])
    );

    await pass(result, 2);

    expect(world.calls).toEqual([
      'capabilities',
      'planning',
      'prepare',
      'draft:d_1',
      'preview:d_1',
      'submit:p_1',
      'draft:d_1',
      'preview:d_1',
      'submit:p_2',
      'draft:d_2',
      'preview:d_2',
      'submit:p_3',
      'draft:d_2',
      'preview:d_2',
      'submit:p_4',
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
      body: { preview_id: 'p_1', preview_hash: 'ph_1' },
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
    expect(world.paid.size).toBe(4);
  });

  it('gives each repeat of one draft its own preview identity', async () => {
    const { result } = setup('expressions', null, 2);
    await settle(result);
    await pass(result, 2);
    const previews = mockGateway.createGenerationPreview.mock.calls.map(
      ([arg]) => arg.actionInstanceId
    );
    expect(new Set(previews).size).toBe(4);
  });

  it('compares elements: versions are drafted, only missing originals are made', async () => {
    world.kind = 'elements';
    world.pictures['cv_1:av_1'] = 1;
    const { result } = setup('elements', 'scene', 2);
    await settle(result);
    await pass(result, 2);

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
    expect(world.calls.filter((call) => call.startsWith('preview:'))).toEqual([
      'preview:d_b',
    ]);
    expect(result.current.stage).toBe('done');
    expect(result.current.made).toEqual({ done: 1, total: 1 });
  });

  it('a pass of the count 0 button makes only what is missing, without drafting', async () => {
    world.drafted = true;
    const { result } = setup('expressions', null, 2);
    await settle(result);
    expect(result.current.work).toEqual({ images: 4, checks: 4 });

    await pass(result, 0);

    expect(world.calls).not.toContain('planning');
    expect(world.calls).not.toContain('capabilities');
    expect(world.calls[0]).toBe('prepare');
    expect(world.calls).toContain('checksStart');
    expect(world.paid.size).toBe(4);
    expect(result.current.stage).toBe('done');
  });

  it('the drafting button drafts even when the claim already has new ways of telling (P1)', async () => {
    world.unusedWay = true;
    const { result } = setup('expressions', null, 2);
    await settle(result);
    expect(result.current.work).toEqual({ images: 2, checks: 2 });

    await pass(result, 2);

    expect(world.calls.slice(0, 3)).toEqual([
      'capabilities',
      'planning',
      'prepare',
    ]);
    // The way the latest round did not use is made too: 2 + 2 + 2 pictures.
    expect(world.paid.size).toBe(6);
    expect(world.pictures).toMatchObject({ c_9: 2, c_1: 2, c_2: 2 });
    expect(result.current.stage).toBe('done');
  });

  it('a pass with nothing to make prepares no drafts and only starts the checks (M3)', async () => {
    world.drafted = true;
    world.pictures = { c_0: 2, c_1: 2, c_2: 2 };
    const { result } = setup('expressions', null, 2);
    await settle(result);
    expect(result.current.work).toEqual({ images: 0, checks: 4 });
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue(
      problem('ideas_drafts_already_prepared')
    );

    await pass(result, 0);

    expect(world.calls).not.toContain('prepare');
    expect(mockGateway.prepareMarketingIdeasGeneration).not.toHaveBeenCalled();
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    expect(world.calls).toEqual(['checksQuote', 'checksStart']);
    expect(result.current.stage).toBe('done');
    expect(result.current.problem).toBeNull();
  });

  it('uses mock for every call in Controlled Mock and never says byok', async () => {
    world.mode = 'mock';
    const { result } = setup('expressions', null, 2, ladderOf('mock'));
    await settle(result);
    await pass(result, 2);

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
    await settle(result);
    await pass(result, 2);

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
    await settle(result);
    await pass(result, 2);

    expect(result.current.stage).toBe('stopped');
    expect(result.current.problem?.code).toBe('planning_in_progress');
    expect(world.calls).not.toContain('prepare');
  });

  it('takes missing from the final quote only: a failed pending item with a clean quote is done', async () => {
    const take = mockGateway.submitGenerationRun.getMockImplementation()!;
    mockGateway.submitGenerationRun.mockImplementation(async (arg) => {
      const answer = await take(arg);
      if (world.paid.size >= 4)
        world.pending = [{ combination_id: 'c_2', state: 'failed' }];
      return answer;
    });
    const { result } = setup('expressions', null, 2);
    await settle(result);
    await pass(result, 2);

    expect(result.current.stage).toBe('done');
    expect(result.current.missing).toBe(0);
    expect(
      world.calls.filter((call) => call.startsWith('submit:'))
    ).toHaveLength(4);
    expect(world.calls.filter((call) => call === 'prepare')).toHaveLength(1);
  });

  it('ignores a failed pending item left from an earlier pass', async () => {
    world.drafted = true;
    world.pending = [{ combination_id: 'c_1', state: 'failed' }];
    const { result } = setup('expressions', null, 2);
    await settle(result);
    await pass(result, 0);

    expect(result.current.stage).toBe('done');
    expect(result.current.missing).toBe(0);
  });

  it('reports what the count 0 quote still misses after the pass', async () => {
    world.most.c_1 = 1;
    const { result } = setup('expressions', null, 2);
    await settle(result);
    await pass(result, 2);

    expect(result.current.stage).toBe('stopped');
    expect(result.current.missing).toBe(1);
  });

  it('stops on ideas_drafts_already_prepared', async () => {
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue(
      problem('ideas_drafts_already_prepared')
    );
    const { result } = setup('expressions', null, 2);
    await settle(result);
    await pass(result, 2);

    expect(result.current.stage).toBe('stopped');
    expect(result.current.problem?.code).toBe('ideas_drafts_already_prepared');
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
  });

  it('ignores a second click while a pass is running', async () => {
    const { result } = setup('expressions', null, 2);
    await settle(result);
    let finished = 0;
    await act(async () => {
      const first = result.current.run(2).then(() => {
        finished += 1;
      });
      const second = result.current.run(0).then(() => {
        finished += 1;
      });
      for (let i = 0; i < 100 && finished < 2; i += 1) {
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
      }
      await Promise.all([first, second]);
    });
    expect(mockGateway.getMarketingCapabilities).toHaveBeenCalledTimes(1);
    expect(mockGateway.startMarketingIdeasPlanning).toHaveBeenCalledTimes(1);
    expect(world.paid.size).toBe(4);
  });

  describe('a submit whose answer was lost (I2)', () => {
    async function lostOnce() {
      world.loseFirstSubmit = true;
      const view = setup('expressions', null, 2);
      await settle(view.result);
      await pass(view.result, 2);
      expect(view.result.current.stage).toBe('stopped');
      expect(view.result.current.uncertain).toBe(true);
      const lost = mockGateway.submitGenerationRun.mock.calls[0][0];
      world.calls = [];
      await settle(view.result);
      return { ...view, lost };
    }

    it('is sent again first, with the same preview and action id, and that picture is not paid twice', async () => {
      const { result, lost } = await lostOnce();
      // The server has not counted it yet: the quote still misses all 4.
      expect(result.current.work?.images).toBe(4);

      await pass(result, 0);

      expect(world.calls[0]).toBe(`submit:${lost.body.preview_id}`);
      expect(mockGateway.submitGenerationRun.mock.calls[1][0]).toEqual(lost);
      // Then the count 0 quote: one more of the first way, two of the
      // second; one paid run per picture, the lost one included.
      expect(world.calls.indexOf('prepare')).toBeGreaterThan(0);
      expect(world.paid.size).toBe(4);
      expect(world.pictures).toMatchObject({ c_1: 2, c_2: 2 });
      expect(
        world.calls.filter((call) => call.startsWith('submit:'))
      ).toHaveLength(4);
      expect(result.current.stage).toBe('done');
      expect(result.current.uncertain).toBe(false);
    });

    it('is sent again before drafting when the drafting button is clicked', async () => {
      const { result, lost } = await lostOnce();
      mockGateway.startMarketingIdeasPlanning.mockClear();
      await pass(result, 2);
      expect(world.calls[0]).toBe(`submit:${lost.body.preview_id}`);
      expect(mockGateway.submitGenerationRun.mock.calls[1][0]).toEqual(lost);
    });

    it('stops again, still uncertain and keeping it, when it gets no answer again', async () => {
      const { result, lost } = await lostOnce();
      world.submitsLost = true;
      await pass(result, 0);
      expect(world.calls).toEqual([`submit:${lost.body.preview_id}`]);
      expect(result.current.stage).toBe('stopped');
      expect(result.current.uncertain).toBe(true);

      world.submitsLost = false;
      world.calls = [];
      await pass(result, 0);
      expect(world.calls[0]).toBe(`submit:${lost.body.preview_id}`);
      const ids = mockGateway.submitGenerationRun.mock.calls
        .slice(0, 3)
        .map(([arg]) => arg.actionInstanceId);
      expect(new Set(ids)).toEqual(new Set([lost.actionInstanceId]));
      expect(world.paid.size).toBe(4);
      expect(result.current.stage).toBe('done');
    });

    it('is dropped when refused, and the pass goes on from the count 0 quote', async () => {
      const { result, lost } = await lostOnce();
      world.resentRefusal = 'preview_expired';
      await pass(result, 0);
      expect(world.calls[0]).toBe(`submit:${lost.body.preview_id}`);
      expect(world.calls[1]).toBe('prepare');
      expect(world.pictures).toMatchObject({ c_1: 2, c_2: 2 });
      expect(result.current.stage).toBe('done');
      expect(result.current.problem).toBeNull();

      // Answered: never sent again.
      world.calls = [];
      world.pictures.c_2 = 1;
      await settle(result);
      await pass(result, 0);
      expect(world.calls).not.toContain(`submit:${lost.body.preview_id}`);
    });
  });

  it('stops reading the ideas when the page is left while waiting', async () => {
    world.callStuck = true;
    const { result, unmount } = setup('expressions', null, 2);
    await settle(result);
    await act(async () => {
      void result.current.run(2);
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
    world.drafted = true;
    const { result, unmount } = setup('expressions', null, 2);
    await settle(result);
    await act(async () => {
      void result.current.run(0);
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

  it('keeps waiting for a picture with an unknown outcome, as it did when that read as running (#377)', async () => {
    world.pending = [{ combination_id: 'c_1', state: 'uncertain' }];
    world.drafted = true;
    const { result, unmount } = setup('expressions', null, 2);
    await settle(result);
    await act(async () => {
      void result.current.run(0);
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 4);
    });
    expect(result.current.stage).toBe('waiting');
    unmount();
  });

  it('keeps the clicked quote and reads no quote of its own while a pass runs; after, it follows the ideas again (I1)', async () => {
    world.callStuck = true;
    const { result } = setup('expressions', null, 2);
    await settle(result);
    const clicked =
      result.current.quote.kind === 'ok' ? result.current.quote.data : null;
    expect(clicked?.maximum_cost).toBe('1.45');
    const before = quoteReads();

    let finished = false;
    let running: Promise<void> = Promise.resolve();
    await act(async () => {
      running = result.current.run(2).then(() => {
        finished = true;
      });
      for (let i = 0; i < 4; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });
    expect(result.current.stage).toBe('drafting');
    expect(result.current.clicked).toEqual({ count: 2, quote: clicked });
    // The ideas changed (the drafting call runs) and no quote was read again.
    expect(quoteReads()).toBe(before);

    world.callStuck = false;
    await act(async () => {
      for (let i = 0; i < 100 && !finished; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
      await running;
    });
    expect(result.current.stage).toBe('done');
    expect(result.current.clicked).toBeNull();
    await settle(result);
    // Read again after the pass: the count 0 quote has the new ways.
    const { zero } = result.current;
    expect(zero.kind === 'ok' && zero.data.ways_of_telling.length).toBe(3);
    expect(result.current.newPictures).toBe(true);
    expect(result.current.work).toBeNull();
  });

  it('starts afresh when the element changes, keeping nothing of the last one (M2)', async () => {
    world.kind = 'elements';
    const ladder = ladderOf();
    const { result, rerender } = renderHook(
      ({ element }: { element: LadderElement }) =>
        useLadderMake(ladder, 'elements', element, 2),
      { wrapper: Fresh, initialProps: { element: 'scene' } }
    );
    await settle(result);
    await pass(result, 2);
    expect(result.current.stage).toBe('done');
    expect(result.current.made).toEqual({ done: 2, total: 2 });

    rerender({ element: 'person' });
    expect(result.current.stage).toBe('idle');
    expect(result.current.made).toEqual({ done: 0, total: 0 });
    expect(result.current.missing).toBe(0);
    expect(result.current.problem).toBeNull();
    expect(result.current.uncertain).toBe(false);
  });

  it('never sends a lost submit of one element in a pass of another (M2)', async () => {
    world.kind = 'elements';
    world.loseFirstSubmit = true;
    const ladder = ladderOf();
    const { result, rerender } = renderHook(
      ({ element }: { element: LadderElement }) =>
        useLadderMake(ladder, 'elements', element, 2),
      { wrapper: Fresh, initialProps: { element: 'scene' } }
    );
    await settle(result);
    await pass(result, 2);
    expect(result.current.uncertain).toBe(true);
    const lost = mockGateway.submitGenerationRun.mock.calls[0][0];

    rerender({ element: 'person' });
    world.calls = [];
    await settle(result);
    await pass(result, 0);
    expect(world.calls).not.toContain(`submit:${lost.body.preview_id}`);
  });

  describe('the ideas revision (M4)', () => {
    it('reads the ideas again after drafting was refused as stale, so the next click uses the new revision', async () => {
      const { result } = setup('expressions', null, 2);
      await settle(result);
      world.elsewhere = 1;
      mockGateway.startMarketingIdeasPlanning.mockResolvedValueOnce(
        problem('stale_marketing_revision')
      );
      await pass(result, 2);
      expect(result.current.stage).toBe('stopped');
      expect(result.current.problem?.code).toBe('stale_marketing_revision');
      expect(result.current.uncertain).toBe(false);

      await settle(result);
      await pass(result, 2);
      const revisions = mockGateway.startMarketingIdeasPlanning.mock.calls.map(
        ([arg]) => arg.expectedRevision
      );
      expect(revisions).toEqual([3, 4]);
    });

    it('reads the ideas again after preparing was refused as stale', async () => {
      world.drafted = true;
      const { result } = setup('expressions', null, 2);
      await settle(result);
      mockGateway.prepareMarketingIdeasGeneration.mockImplementationOnce(
        async () => {
          world.elsewhere = 1;
          return problem('stale_marketing_revision');
        }
      );
      const reads = mockGateway.getMarketingIdeas.mock.calls.length;
      await pass(result, 0);
      expect(result.current.problem?.code).toBe('stale_marketing_revision');
      // One read before preparing, one after the refusal.
      expect(mockGateway.getMarketingIdeas.mock.calls.length).toBe(reads + 2);
    });

    it('does nothing, and is not ready, until the ideas are read', async () => {
      mockGateway.getMarketingIdeas.mockImplementation(
        () => new Promise(() => undefined)
      );
      const { result } = setup('expressions', null, 2);
      for (let i = 0; i < 3; i += 1) {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(500);
        });
      }
      await waitFor(() => expect(result.current.quote.kind).toBe('ok'));
      expect(result.current.ready).toBe(false);
      await act(async () => {
        await result.current.run(2);
      });
      expect(result.current.stage).toBe('idle');
      expect(result.current.uncertain).toBe(false);
      expect(mockGateway.getMarketingCapabilities).not.toHaveBeenCalled();
      expect(mockGateway.startMarketingIdeasPlanning).not.toHaveBeenCalled();
    });
  });
});

describe('the card with the real pass', () => {
  function renderCard() {
    return render(
      <LadderMakeCard
        ladder={ladderOf()}
        kind="expressions"
        element={null}
        onElement={jest.fn()}
        ideasHref="/w/acme/p/prod_home/ideas"
      />,
      { wrapper: Fresh }
    );
  }
  async function shown(name: string | RegExp) {
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
    }
    const button = await screen.findByRole('button', { name });
    await waitFor(() => expect(button).toBeEnabled());
    return button;
  }

  it('keeps the clicked cost on the disabled button while drafting, with only the progress line (I1)', async () => {
    world.callStuck = true;
    renderCard();
    const button = await shown(
      'Think of 2 more ways of telling “Charge faster” and make 2 ads of each · at most $1.45'
    );

    await act(async () => {
      fireEvent.click(button);
      for (let i = 0; i < 4; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });

    expect(screen.getByRole('status')).toHaveTextContent(
      'Writing the new ways of telling…'
    );
    expect(
      screen.getByRole('button', {
        name: 'Think of 2 more ways of telling “Charge faster” and make 2 ads of each · at most $1.45',
      })
    ).toBeDisabled();
    expect(screen.queryByText(/\$0\.00/)).toBeNull();
    expect(screen.queryByText(/AI is working/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers the missing pictures first and still drafts more ways of telling (P1, run 6)', async () => {
    world.unusedWay = true;
    renderCard();
    const missing = await shown('Make the 2 missing ads · at most $0.70');
    const more = await shown(
      'Think of 2 more ways of telling “Charge faster” and make 2 ads of each · at most $2.15'
    );
    expect(
      missing.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      screen.getByRole('radiogroup', { name: 'How many new ways of telling?' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'With the 2 you have, round 2 compares 4 ways of telling.'
      )
    ).toBeInTheDocument();

    let calls = 0;
    await act(async () => {
      fireEvent.click(missing);
      for (let i = 0; i < 20; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
      calls = world.calls.length;
    });
    expect(calls).toBeGreaterThan(0);
    expect(world.calls).not.toContain('planning');
    expect(world.pictures.c_9).toBe(2);
  });
});
