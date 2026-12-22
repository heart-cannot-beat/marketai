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
import env from '@/lib/env';
import type { LadderElement, NextKind } from '@/lib/tests/ladder-next';
import { LadderServer } from './ladder-server';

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
/** Stands behind a real gateway instead, where a test needs money and checks. */
let mockServer: LadderServer | null = null;
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockServer?.gateway ?? mockGateway,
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

  it("keeps today's order of calls while the switch is off", async () => {
    const { result } = setup('expressions', null, 1);
    await settle(result);
    const calls = () =>
      Object.entries(mockGateway)
        .flatMap(([name, { mock }]) =>
          mock.invocationCallOrder.map((order) => ({ name, order }))
        )
        .sort((a, b) => a.order - b.order)
        .map(({ name }) => name);
    const before = calls().length;
    // The pass alone: the page's own reads are over, and its quotes wait.
    let during: string[] = [];
    mockGateway.getMarketingLadderGenerationQuote.mockImplementation(
      async ({ answers }: { answers: { count: string } }) => {
        if (world.checked && during.length === 0)
          during = calls().slice(before);
        return ok(genQuote(Number(answers.count)));
      }
    );
    await pass(result, 1);

    const picture = [
      'getGenerationDraft',
      'createGenerationPreview',
      'submitGenerationRun',
    ];
    expect(during).toEqual([
      'getMarketingCapabilities',
      'startMarketingIdeasPlanning',
      'getMarketingIdeas',
      'getMarketingIdeas',
      'getMarketingIdeas',
      'getMarketingLadderGenerationQuote',
      'getMarketingIdeas',
      'prepareMarketingIdeasGeneration',
      ...Array(4).fill(picture).flat(),
      'getMarketingIdeas',
      'getMarketingIdeasChecksQuote',
      'startMarketingIdeasChecks',
      'getMarketingLadderGenerationQuote',
    ]);
    expect(result.current.stage).toBe('done');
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

  it('is no error that no picture is left to check, when it made some and all have to be made again (#401)', async () => {
    // Their own generation stopped them: they do not count, and no check would help.
    world.most = { c_1: 0, c_2: 0 };
    mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
      ok({
        available: false,
        unavailable_reason: 'nothing_to_check',
        execution_mode: 'byok',
        quantity: 0,
        maximum_cost: '0',
        quote_hash: 'ck_none',
      })
    );
    const { result } = setup('expressions', null, 2);
    await settle(result);
    await pass(result, 2);

    expect(world.calls).not.toContain('checksStart');
    expect(result.current).toMatchObject({
      stage: 'stopped',
      problem: null,
      missing: 4,
    });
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

/** A picture is confirmed together with its check (design 2026-12-18 §5.8). */
describe('while passing is checking (#383)', () => {
  let server: LadderServer;
  beforeEach(() => {
    env.passIsCheckEnabled = true;
    server = mockServer = new LadderServer();
  });
  afterEach(() => {
    env.passIsCheckEnabled = false;
    mockServer = null;
  });

  async function open(kind: Kind = 'expressions') {
    const element = kind === 'elements' ? 'scene' : null;
    const view = setup(kind, element, 1);
    await settle(view.result);
    return view;
  }
  /** Whatever happens in between, a click costs no more than its button said. */
  async function click(result: Result, count: number) {
    const state = count === 0 ? result.current.zero : result.current.quote;
    const quoted = state.kind === 'ok' ? state.data : null;
    expect(quoted).toMatchObject({ available: true, count });
    const before = server.cost;
    await pass(result, count);
    expect(server.cost - before).toBeLessThanOrEqual(
      Number(quoted!.maximum_cost) + 1e-9
    );
    await settle(result);
  }
  const asked = (what: RegExp) =>
    server.asked.filter((request) => what.test(request));
  const started = (operation: 'image' | 'checks') =>
    server.starts.filter((start) => start.operation === operation);
  const adOf = (id: string) =>
    server.detail.ads.find((item) => item.asset_version_id === id)!;
  const CHECKS_QUOTE = /\/checks\/quote/;
  const IMAGE_QUOTE = /\/image-quotes\//;
  const RUN_ITEMS = /\/items/;
  /** Runs `now` before each start of this kind reaches the server. */
  function beforeEachStart(
    start: 'startMarketingIdeasImage' | 'startMarketingIdeasChecks',
    now: (nth: number) => void
  ) {
    const { gateway } = server;
    const send = gateway[start].bind(gateway) as (params: never) => never;
    let nth = 0;
    gateway[start] = ((params: never) => {
      nth += 1;
      now(nth);
      return send(params);
    }) as never;
  }

  it('starts no check for pictures whose check was ordered', async () => {
    const { result } = await open();
    await click(result, 1);

    expect(result.current).toMatchObject({
      stage: 'done',
      problem: null,
      missing: 0,
      made: { done: 2, total: 2 },
    });
    expect(server.spent).toEqual(['planning', 'image', 'image']);
    expect(server.orderedChecks).toEqual(['av_3', 'av_4']);
    expect(started('image')).toEqual(
      [1, 2].map((n) =>
        expect.objectContaining({
          path: 'marketing/ideas/ip_1/image-runs',
          ifMatch: '1',
          body: {
            preview_id: `gp/${server.drafted[0]}/${n}`,
            preview_hash: `h${n}`,
            quote_hash: expect.stringContaining(`/${n}:0.25:0.10`),
          },
        })
      )
    );
    // Nothing was left to check, so nobody had to be asked whose it is.
    expect(asked(CHECKS_QUOTE)).toHaveLength(1);
    expect(asked(RUN_ITEMS)).toEqual([]);
    expect(result.current.work).toBeNull();
    expect(result.current.newPictures).toBe(true);
  });

  it('starts the checks of the pictures whose ordered check could not start, once the server says so', async () => {
    server.orders.push('refused', 'refused');
    server.orderTakes = 4;
    const { result } = await open();
    let finished = false;
    await act(async () => {
      void result.current.run(1).then(() => {
        finished = true;
      });
      for (let i = 0; i < 40 && server.orderTakes === 4; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });
    // The pictures are out, their checks are on their way: nothing is asked.
    expect(server.detail.pending).toEqual([]);
    expect(result.current.stage).toBe('checking');
    expect(asked(CHECKS_QUOTE)).toEqual([]);
    await act(async () => {
      for (let i = 0; i < 40 && !finished; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });
    // They are all there is to check, so they start under one quote.
    expect(started('checks').map((start) => start.body)).toEqual([
      { execution_mode: 'byok', quote_hash: 'av_3/,av_4/' },
    ]);
    expect(result.current.stage).toBe('done');
    expect(server.cost).toBeCloseTo(0.05 + 2 * 0.25 + 2 * 0.1);
  });

  it('is over once every picture has its check, not once those are over', async () => {
    server.checkTakes = 1000;
    const { result } = await open();
    await click(result, 1);
    expect(result.current).toMatchObject({
      stage: 'done',
      problem: null,
      newPictures: true,
    });
    expect(result.current.work).toBeNull();
    for (const id of ['av_3', 'av_4'])
      expect(adOf(id).check?.state).toBe('queued');
    expect(started('checks')).toEqual([]);
  });

  describe('while the pass waits', () => {
    /** The ideas are not read so many times, from when these are drafted on. */
    async function unread(times: number, answer: 'lost' | 504 | 403) {
      const { result } = await open();
      const { gateway } = server;
      const read = gateway.getMarketingIdeas.bind(gateway);
      let left = times;
      gateway.getMarketingIdeas = async (params) => {
        if (left === 0 || started('image').length < 2) return read(params);
        left -= 1;
        if (answer === 'lost') throw new TypeError('Failed to fetch');
        return problem('gateway_timeout', answer) as never;
      };
      await click(result, 1);
      return result;
    }

    it.each(['lost', 504] as const)(
      'three reads in a row without an answer (%s) do not end it',
      async (answer) => {
        const result = await unread(3, answer);
        expect(result.current).toMatchObject({ stage: 'done', problem: null });
        expect(server.orderedChecks).toHaveLength(2);
      }
    );

    it('nor do more than that, when one in between is answered', async () => {
      server.orderTakes = 1000;
      const { result } = await open();
      const { gateway } = server;
      const read = gateway.getMarketingIdeas.bind(gateway);
      let reads = 0;
      gateway.getMarketingIdeas = async (params) => {
        if (started('image').length < 2) return read(params);
        reads += 1;
        if (reads > 8) server.orderTakes = 0;
        if (reads > 8 || reads % 4 === 0) return read(params);
        throw new TypeError('Failed to fetch');
      };
      await click(result, 1);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
    });

    it('a fourth does', async () => {
      const result = await unread(4, 'lost');
      expect(result.current).toMatchObject({
        stage: 'stopped',
        uncertain: true,
      });
    });

    it('a refusal does', async () => {
      const result = await unread(1, 403);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        uncertain: false,
        problem: { code: 'gateway_timeout' },
      });
    });

    it('one does while the switch is off, as before', async () => {
      env.passIsCheckEnabled = false;
      const { result } = await open();
      const { gateway } = server;
      const read = gateway.getMarketingIdeas.bind(gateway);
      let lost = false;
      gateway.getMarketingIdeas = async (params) => {
        if (lost || started('image').length < 2) return read(params);
        lost = true;
        throw new TypeError('Failed to fetch');
      };
      await click(result, 1);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        uncertain: true,
      });
    });
  });

  describe('drafting is held against what the button said', () => {
    it('and not started when it costs more', async () => {
      server.units.planning = 9.5;
      server.planningMaximum = '10.00';
      const { result } = await open();
      await click(result, 1);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        uncertain: false,
        // As the server refuses a planner quote that changed.
        problem: { code: 'planner_unavailable' },
      });
      expect(server.starts).toEqual([]);
    });

    it('and started at the very same number, or less', async () => {
      server.planningMaximum = '0.050';
      const { result } = await open();
      await click(result, 1);
      expect(result.current.stage).toBe('done');
    });

    it('also for versions of the original', async () => {
      server = mockServer = new LadderServer('elements');
      server.planningMaximum = '0.06';
      const { result } = await open('elements');
      await click(result, 1);
      expect(result.current.problem?.code).toBe('planner_unavailable');
      expect(server.starts).toEqual([]);
    });

    it('but not while the switch is off', async () => {
      env.passIsCheckEnabled = false;
      server.planningMaximum = '0.06';
      const { result } = await open();
      await click(result, 1);
      expect(server.count('planning')).toBe(1);
    });
  });

  it('stops waiting for an ordered check when the page is left', async () => {
    server.orderTakes = 1000;
    const { result, unmount } = await open();
    await act(async () => {
      void result.current.run(1);
      for (let i = 0; i < 15; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });
    expect(result.current.stage).toBe('checking');
    const shown = result.current;
    unmount();
    const before = server.asked.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 10);
    });
    expect(server.asked).toHaveLength(before);
    expect(result.current).toBe(shown);
    expect(server.spent).toEqual(['planning', 'image', 'image']);
  });

  it("the button's number is the ladder quote's, unchanged", async () => {
    server.orderTakes = 1000;
    render(
      <LadderMakeCard
        ladder={ladderOf()}
        kind="expressions"
        element={null}
        onElement={jest.fn()}
        ideasHref="/w/acme/p/prod_home/ideas"
      />,
      { wrapper: Fresh }
    );
    for (let i = 0; i < 3; i += 1)
      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
    // One drafting, four pictures and four checks, each counted once.
    const name = /^Think of 2 more ways of telling .* · at most \$1\.45$/;
    const button = await screen.findByRole('button', { name });
    await waitFor(() => expect(button).toBeEnabled());
    expect(asked(IMAGE_QUOTE)).toEqual([]);
    await act(async () => {
      fireEvent.click(button);
      for (let i = 0; i < 15; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });
    expect(server.count('image')).toBe(4);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The ads are made and being checked.'
    );
    expect(screen.getByRole('button', { name })).toBeDisabled();
  });

  it('uses mock for every call in Controlled Mock', async () => {
    server = mockServer = new LadderServer('expressions', 'mock');
    server.orders.push('refused', 'refused');
    const { result } = await open();
    await click(result, 1);
    expect(result.current.stage).toBe('done');
    expect(started('image')[0].path).toMatch(/image-runs$/);
    expect(server.count('checks')).toBe(1);
    expect(JSON.stringify([server.asked, server.starts])).not.toContain('byok');
  });

  it('makes the versions of the original the same way', async () => {
    server = mockServer = new LadderServer('elements');
    const { result } = await open('elements');
    await click(result, 1);
    expect(result.current.stage).toBe('done');
    expect(started('image')).toHaveLength(2);
    for (const start of started('image'))
      expect(start.path).toBe('marketing/ideas/ip_1/image-runs');
    expect(server.spent).toEqual(['planning', 'image', 'image']);
    expect(server.orderedChecks).toHaveLength(2);
  });

  describe('a picture is held against what the button said', () => {
    it.each([
      ['the image', 'imageMaximum', 'image'],
      ['its check', 'checkMaximum', 'check'],
    ] as const)('and not started when %s costs more', async (_, now, step) => {
      // As numbers: "10.00" is more than "9.50".
      server.units[step] = 9.5;
      server[now] = '10.00';
      const { result } = await open();
      await click(result, 1);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        uncertain: false,
        problem: { code: 'image_quote_changed' },
      });
      expect(started('image')).toEqual([]);
      expect(server.spent).toEqual(['planning']);
      expect(asked(CHECKS_QUOTE)).toEqual([]);
    });

    it('and started at the very same number, however it is written', async () => {
      server.imageMaximum = '0.250000';
      server.checkMaximum = '0.1';
      const { result } = await open();
      await click(result, 1);
      expect(server.count('image')).toBe(2);
      expect(result.current.stage).toBe('done');
    });

    it('so that no more pictures are made than it counted', async () => {
      const { result } = await open();
      // Somebody else adds a way of telling while this one is being drafted.
      const { gateway } = server;
      const draft = gateway.startMarketingIdeasPlanning.bind(gateway);
      gateway.startMarketingIdeasPlanning = (params) => {
        const ideas = server.detail.ideas!;
        server.detail = {
          ...server.detail,
          ideas: {
            ...ideas,
            combinations: [
              ...ideas.combinations,
              { ...ideas.combinations[0], id: 'c_other' },
            ],
          },
        };
        return draft(params);
      };
      await click(result, 1);
      expect(server.count('image')).toBe(2);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        problem: { code: 'image_quote_changed' },
      });
      // The rest is another click, at its own number, once these are done.
      for (let i = 0; i < 4; i += 1) server.finish();
      expect(result.current.work?.images).toBe(2);
      await click(result, 0);
      expect(server.count('image')).toBe(4);
      expect(result.current.stage).toBe('done');
    });

    it('and so that no more checks are ordered than it counted, however cheap the images', async () => {
      const { result } = await open();
      // While this is drafted, images get cheaper and somebody else adds a
      // way of telling: four of them would fit what two were to cost.
      const { gateway } = server;
      const draft = gateway.startMarketingIdeasPlanning.bind(gateway);
      gateway.startMarketingIdeasPlanning = (params) => {
        const ideas = server.detail.ideas!;
        const other = { ...ideas.combinations[0], id: 'c_other' };
        server.imageMaximum = '0.12';
        server.detail = {
          ...server.detail,
          ideas: { ...ideas, combinations: [...ideas.combinations, other] },
        };
        return draft(params);
      };
      await click(result, 1);
      expect(server.count('image')).toBe(2);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        problem: { code: 'image_quote_changed' },
      });
    });

    it('and none is made that cannot be checked', async () => {
      server.noCheck = 'budget_exceeded';
      const { result } = await open();
      await click(result, 1);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        uncertain: false,
        problem: { code: 'budget_exceeded' },
      });
      expect(started('image')).toEqual([]);
      expect(server.spent).toEqual(['planning']);
    });

    it('and none is started when its quote does not come', async () => {
      server.quoteFails.push([0, '']);
      const { result } = await open();
      await click(result, 1);
      expect(result.current).toMatchObject({ stage: 'stopped', problem: null });
      expect(result.current.uncertain).toBe(true);
      expect(started('image')).toEqual([]);
      await click(result, 0);
      expect(server.count('image')).toBe(2);
      expect(result.current.stage).toBe('done');
    });
  });

  describe('a picture whose quote changed under it', () => {
    it('is quoted once more, for the same preview, and made', async () => {
      const { result } = await open();
      beforeEachStart('startMarketingIdeasImage', (nth) => {
        if (nth === 1) server.checkMaximum = '0.08';
      });
      await click(result, 1);
      const [refused, first, second] = started('image');
      expect(first.body).toEqual({
        ...refused.body,
        quote_hash: expect.stringContaining(':0.08'),
      });
      expect(first.intent).not.toBe(refused.intent);
      expect(second.body.preview_id).not.toBe(first.body.preview_id);
      expect(asked(IMAGE_QUOTE)).toHaveLength(3);
      expect(asked(/\/previews$/)).toHaveLength(2);
      expect(server.count('image')).toBe(2);
      expect(result.current.stage).toBe('done');
    });

    it('is not made at more than the button said', async () => {
      const { result } = await open();
      beforeEachStart('startMarketingIdeasImage', () => {
        server.imageMaximum = '0.26';
      });
      await click(result, 1);
      expect(started('image')).toHaveLength(1);
      expect(server.spent).toEqual(['planning']);
      expect(result.current.problem?.code).toBe('image_quote_changed');
    });

    it('twice stops the pass', async () => {
      const { result } = await open();
      beforeEachStart('startMarketingIdeasImage', (nth) => {
        server.imageMaximum = `0.2${4 - nth}`;
      });
      await click(result, 1);
      expect(started('image')).toHaveLength(2);
      expect(server.spent).toEqual(['planning']);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        problem: { code: 'image_quote_changed' },
      });
    });
  });

  describe('the checks that are left', () => {
    const one = (id: string, after = '') => ({
      execution_mode: 'byok',
      quote_hash: `${id}/${after}`,
      asset_version_id: id,
    });

    it('are those the button counted, but not of a picture whose own check failed', async () => {
      const counted = server.addUnchecked('c1');
      server.orders.push('failed');
      const { result } = await open();
      await click(result, 1);
      expect(started('checks').map((start) => start.body)).toEqual([
        one(counted),
      ]);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
      // That one is offered, at its own number.
      expect(adOf('av_4').check?.state).toBe('failed');
      expect(result.current.work).toEqual({ images: 0, checks: 1 });
      await click(result, 0);
      expect(started('checks')).toHaveLength(2);
    });

    it('are followed by the page after the pass', async () => {
      const counted = server.addUnchecked('c1');
      const { result } = await open();
      server.checkTakes = 1000;
      await click(result, 0);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
      expect(started('checks')).toHaveLength(1);

      // Nobody has to come back to the page for it to hear that this failed.
      server.works = false;
      server.failChecks();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 2);
      });
      await settle(result);
      expect(adOf(counted).check?.state).toBe('failed');
      expect(result.current.work).toEqual({ images: 0, checks: 1 });
    });

    it('are started, whether or not the ideas can be read once more', async () => {
      server.addUnchecked('c1');
      const { result } = await open();
      beforeEachStart('startMarketingIdeasChecks', () => {
        server.readFails = 1;
      });
      await click(result, 0);
      expect(server.readFails).toBe(0);
      expect(result.current).toMatchObject({
        stage: 'done',
        problem: null,
        uncertain: false,
      });
    });

    it('are counted by the button once an ordered one fails after the pass', async () => {
      server.orders.push('failed');
      const { result } = await open();
      beforeEachStart('startMarketingIdeasImage', (nth) => {
        if (nth === 2) server.imageMaximum = '0.26';
      });
      await click(result, 1);
      expect(result.current.stage).toBe('stopped');
      server.works = false;
      // The page goes on reading what the pass has started.
      const look = async () => {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 2);
        });
        await settle(result);
      };
      while (!adOf('av_3')?.check) server.finish();
      await look();
      expect(result.current.work).toEqual({ images: 1, checks: 1 });
      server.finish();
      expect(adOf('av_3').check?.state).toBe('failed');
      await look();
      // The check of the picture that is missing, and one more of this one.
      expect(result.current.work).toEqual({ images: 1, checks: 2 });
    });

    it('leave alone what somebody else added since the click', async () => {
      const { result } = await open();
      let other = '';
      beforeEachStart('startMarketingIdeasImage', (nth) => {
        // Of the same way of telling, so its picture looks like this pass's.
        if (nth === 2) other = server.addUnchecked(server.drafted[0]);
      });
      await click(result, 1);
      expect(started('checks')).toEqual([]);
      expect(adOf(other).check).toBeUndefined();
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
      expect(result.current.work).toEqual({ images: 0, checks: 1 });
    });

    it('leave alone one whose ordered check the button still waited for', async () => {
      server.works = false;
      const waiting = server.addOrdered('c1');
      const counted = server.addUnchecked('c1');
      const { result } = await open();
      expect(result.current.work).toEqual({ images: 0, checks: 1 });
      server.orders.push('refused');
      server.finish();
      await click(result, 0);
      expect(started('checks').map((start) => start.body)).toEqual([
        one(counted),
      ]);
      expect(adOf(waiting).check).toBeUndefined();
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
    });

    it('tell a picture of this pass from one somebody else added', async () => {
      server.orders.push('refused');
      const { result } = await open();
      let other = '';
      beforeEachStart('startMarketingIdeasImage', (nth) => {
        if (nth === 2) other = server.addUnchecked(server.drafted[0]);
      });
      await click(result, 1);
      const [checked] = started('checks').map(
        (start) => start.body.asset_version_id
      );
      expect(started('checks')).toHaveLength(1);
      expect(checked).not.toBe(other);
      expect(server.orderedChecks).not.toContain(checked);
      expect(adOf(other).check).toBeUndefined();
      expect(result.current.stage).toBe('done');
    });

    /** Two ads the button counts, checked one by one: the failed one is not. */
    async function twoAlone() {
      const [first, second] = ['c1', 'c1'].map((id) => server.addUnchecked(id));
      server.orders.push('failed');
      const { result } = await open();
      return { first, second, result };
    }

    it.each(['its quote is read', 'the other one is started'])(
      'leave alone one that was checked elsewhere, and failed, while %s',
      async (when) => {
        const { first, second, result } = await twoAlone();
        if (when === 'the other one is started')
          beforeEachStart('startMarketingIdeasChecks', (nth) => {
            if (nth === 1) server.failCheckOf(second);
          });
        else {
          const { gateway } = server;
          const quote = gateway.getMarketingIdeasChecksQuote.bind(gateway);
          gateway.getMarketingIdeasChecksQuote = (params) => {
            if (params.assetVersionId === second) server.failCheckOf(second);
            return quote(params);
          };
        }
        await click(result, 1);
        expect(started('checks')[0].body.asset_version_id).toBe(first);
        expect(adOf(second).check?.id).toBe(`qc_since_${second}`);
        expect(server.count('checks')).toBe(1);
        expect(result.current).toMatchObject({ stage: 'done', problem: null });
      }
    );

    it('are started one by one though all of them at once would be over the limit', async () => {
      const { first, second, result } = await twoAlone();
      const { gateway } = server;
      const quote = gateway.getMarketingIdeasChecksQuote.bind(gateway);
      gateway.getMarketingIdeasChecksQuote = async (params) => {
        const answer = await quote(params);
        if (answer.kind !== 'ok' || params.assetVersionId) return answer;
        const over = {
          available: false,
          unavailable_reason: 'budget_exceeded',
        };
        return { ...answer, data: { ...answer.data, ...over } };
      };
      await click(result, 1);
      expect(
        started('checks').map((start) => start.body.asset_version_id)
      ).toEqual([first, second]);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
    });

    it('do not check again what was checked elsewhere since the page showed it', async () => {
      const counted = server.addUnchecked('c1');
      const { result } = await open();
      expect(result.current.work).toEqual({ images: 0, checks: 1 });
      server.failCheckOf(counted);
      await click(result, 0);
      expect(started('checks')).toEqual([]);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
      // The page knows now; the next click is about that failed check.
      await click(result, 0);
      expect(server.count('checks')).toBe(1);
    });

    it('are none when they are on their way already, which is no error', async () => {
      const counted = server.addUnchecked('c1');
      const { result } = await open();
      server.checkTakes = 1000;
      server.checkElsewhere(counted);
      await click(result, 0);
      expect(started('checks')).toEqual([]);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
    });

    it('are none, and the pass says so, when it did nothing at all', async () => {
      server.addUnchecked('c1');
      const { result } = await open();
      server.checkAll();
      await click(result, 0);
      expect(server.starts).toEqual([]);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        uncertain: false,
        problem: { code: 'nothing_to_check' },
      });
      // The page has read what became of it.
      expect(result.current.work).toBeNull();
    });

    it('are none, which it says too, when the start finds that out', async () => {
      server.addUnchecked('c1');
      const { result } = await open();
      const refused = problem('checks_unavailable');
      const params = { reason: 'nothing_to_check' };
      server.gateway.startMarketingIdeasChecks = async () =>
        ({ ...refused, problem: { ...refused.problem, params } }) as never;
      await click(result, 0);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        problem: { code: 'nothing_to_check' },
      });
    });

    it('are none after the first of them, when somebody else saw to the rest, which is no error', async () => {
      const first = server.addUnchecked('c1');
      server.addUnchecked('c1');
      const { result } = await open();
      // One more since the click, so they are started one by one.
      server.addUnchecked('c1');
      beforeEachStart('startMarketingIdeasChecks', (nth) => {
        if (nth !== 2) return;
        server.finish();
        server.checkAll();
      });
      await click(result, 0);
      expect(started('checks')[0].body.asset_version_id).toBe(first);
      expect(server.count('checks')).toBe(1);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
    });

    it('that somebody else started a moment before are no error either', async () => {
      server.addUnchecked('c1');
      const { result } = await open();
      const refused = problem('checks_unavailable');
      const params = { reason: 'checks_in_progress' };
      server.gateway.startMarketingIdeasChecks = async () =>
        ({ ...refused, problem: { ...refused.problem, params } }) as never;
      await click(result, 0);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
    });

    it('say why when none can be started', async () => {
      server.addUnchecked('c1');
      const { result } = await open();
      const { gateway } = server;
      const quote = gateway.getMarketingIdeasChecksQuote.bind(gateway);
      gateway.getMarketingIdeasChecksQuote = async (params) => {
        const answer = await quote(params);
        return answer.kind === 'ok'
          ? {
              ...answer,
              data: {
                ...answer.data,
                available: false,
                unavailable_reason: 'credential_required',
              },
            }
          : answer;
      };
      await click(result, 0);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        problem: { code: 'credential_required' },
      });
      expect(started('checks')).toEqual([]);
    });
  });

  describe('reads the checks quote again once when it changed under it', () => {
    async function checksOnly(prices: string[]) {
      server.addUnchecked('c1');
      const view = await open();
      beforeEachStart('startMarketingIdeasChecks', (nth) => {
        server.checkMaximum = prices[nth - 1] ?? server.checkMaximum;
      });
      await click(view.result, 0);
      return view.result;
    }

    it('and starts within the clicked amount', async () => {
      const result = await checksOnly(['0.09']);
      expect(started('checks').map((start) => start.body.quote_hash)).toEqual([
        'av_3/',
        'av_3/@0.09',
      ]);
      expect(asked(CHECKS_QUOTE)).toHaveLength(2);
      expect(server.spent).toEqual(['checks']);
      expect(result.current).toMatchObject({ stage: 'done', problem: null });
    });

    it.each([
      ['more than the clicked amount', ['0.11'], 1],
      ['a second refusal', ['0.09', '0.08'], 2],
    ])('and stops at %s', async (_, prices, starts) => {
      const result = await checksOnly(prices);
      expect(started('checks')).toHaveLength(starts);
      expect(server.spent).toEqual([]);
      expect(result.current).toMatchObject({
        stage: 'stopped',
        uncertain: false,
        problem: { code: 'checks_quote_changed' },
      });
    });

    it('also for the check of one ad, without starting another one twice', async () => {
      const first = server.addUnchecked('c1');
      const second = server.addUnchecked('c1');
      server.orders.push('failed');
      const { result } = await open();
      beforeEachStart('startMarketingIdeasChecks', (nth) => {
        if (nth === 2) server.checkMaximum = '0.09';
      });
      await click(result, 1);
      expect(
        started('checks').map((start) => start.body.asset_version_id)
      ).toEqual([first, second, second]);
      expect(server.count('checks')).toBe(2);
      expect(result.current.stage).toBe('done');
    });

    it('counting what the ordered checks of this pass have taken already', async () => {
      const counted = server.addUnchecked('c1');
      const { result } = await open();
      // The button said three checks at $0.10; two are taken when it rises.
      const { gateway } = server;
      const quote = gateway.getMarketingIdeasChecksQuote.bind(gateway);
      gateway.getMarketingIdeasChecksQuote = (params) => {
        server.checkMaximum = '0.15';
        return quote(params);
      };
      await click(result, 1);
      expect(started('checks')).toEqual([]);
      expect(result.current.problem?.code).toBe('checks_quote_changed');
      expect(adOf(counted).check).toBeUndefined();
    });
  });
});
