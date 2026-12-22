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
import { CheckOne } from '@/components/ideas/CheckOne';
import { LadderMake as LadderMakeCard } from '@/components/tests/LadderMake';
import { IDEAS_POLL_MS, useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import { useIdeasCommands } from '@/hooks/ideas/useIdeasCommands';
import { usePaidStarts } from '@/hooks/ideas/usePaidStarts';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import { useLadderMake } from '@/hooks/tests/useLadderMake';
import env from '@/lib/env';
import type { LadderElement } from '@/lib/tests/ladder-next';
import type { Loss, PaidStart } from '../ideas/paid-server';
import { LadderServer } from './ladder-server';

/**
 * The paid starts of the test ladder when an answer is lost (#395): the next
 * click sends the same start again, or none, and never costs more than its
 * button says. The pass, the page's cache and the gateway are real;
 * `LadderServer` stands behind them.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({
    asPath: '/w/acme/p/prod_home/tests/mt_1',
    query: {},
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));
let mockCurrent = { slug: 'acme', workspaceId: 'ws_1', role: 'MEMBER' };
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: mockCurrent }),
}));
let mockServer: LadderServer;
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockServer.gateway,
}));

const PROJECT = 'mp_secret';
const LADDER = {
  test_id: 'mt_1',
  source_project_id: PROJECT,
  execution_mode: 'byok',
  revision: 5,
  rounds: [{ id: 'r_1' }],
} as unknown as MarketingLadder;

let cache: Map<string, unknown>;
/** As the workspace pages are: looking at the tab again reads nothing. */
const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig
    value={{
      provider: () => cache as never,
      dedupingInterval: 0,
      revalidateOnFocus: false,
    }}
  >
    {children}
  </SWRConfig>
);

async function tick(times = 3, ms = 500) {
  for (let i = 0; i < times; i += 1)
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
}

/** The page of the ladder, opened or come back to. */
async function open(element: LadderElement | null = null) {
  const view = renderHook(
    ({ chosen }: { chosen: LadderElement | null }) =>
      useLadderMake(LADDER, chosen ? 'elements' : 'expressions', chosen, 1),
    { wrapper, initialProps: { chosen: element } }
  );
  const make = () => view.result.current;
  const settle = async () => {
    await tick();
    await waitFor(() => {
      const { zero, quote } = make();
      expect(zero.kind === 'ok' && zero.current).toBe(true);
      expect(quote.kind === 'ok' && quote.current).toBe(true);
    });
  };
  /**
   * Clicks the button of `count`, which the page must offer, and lets the pass
   * end. Whatever happened before, it costs no more than the button said.
   */
  const click = async (count: number) => {
    const state = count === 0 ? make().zero : make().quote;
    const quoted = state.kind === 'ok' ? state.data : null;
    expect(quoted).toMatchObject({ available: true, count });
    if (count === 0) expect(make().work).not.toBeNull();
    const before = mockServer.cost;
    let over = false;
    await act(async () => {
      void make()
        .run(count)
        .then(() => {
          over = true;
        });
      for (let i = 0; i < 60 && !over; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });
    expect(over).toBe(true);
    expect(mockServer.cost - before).toBeLessThanOrEqual(
      Number(quoted!.maximum_cost) + 1e-9
    );
    await settle();
  };
  await settle();
  return { ...view, make, settle, click };
}

beforeEach(() => {
  jest.useFakeTimers();
  cache = new Map();
  mockCurrent = { slug: 'acme', workspaceId: 'ws_1', role: 'MEMBER' };
  mockServer = new LadderServer();
});
afterEach(() => {
  jest.useRealTimers();
});

const LOST: Array<Loss['answer']> = [502, 503, 504, 'network'];
const EVERYTHING = ['planning', 'image', 'image', 'checks'];

/** One paid start of a pass that drafts, makes two pictures and checks them. */
interface Command {
  operation: PaidStart['operation'];
  /** Which paid start of the pass it is. */
  nth: number;
  /** The button that goes on after it was lost. */
  again: number;
}
const COMMANDS: Record<string, Command> = {
  drafting: { operation: 'planning', nth: 1, again: 1 },
  'the first picture': { operation: 'image', nth: 2, again: 0 },
  'the second picture': { operation: 'image', nth: 3, again: 0 },
  'the checks': { operation: 'checks', nth: 4, again: 0 },
};

/** The nth paid start from now on gets `loss` for an answer. */
const lose = (nth: number, loss: Loss) =>
  mockServer.losses.push(...Array<null>(nth - 1).fill(null), loss);
/** The starts of one kind, as they were sent. */
const sent = (operation: PaidStart['operation']) =>
  mockServer.starts.filter((start) => start.operation === operation);

it('one click drafts, makes two pictures of one draft and checks them, each its own start', async () => {
  const page = await open();
  await page.click(1);
  expect(page.make()).toMatchObject({ stage: 'done', uncertain: false });
  expect(mockServer.spent).toEqual(EVERYTHING);
  expect(new Set(mockServer.starts.map((start) => start.intent)).size).toBe(4);
});

describe.each(Object.entries(COMMANDS))('%s', (_, command) => {
  const { operation, nth, again } = command;

  it.each(LOST)(
    'whose start did not arrive (%s) is sent again as the same command',
    async (answer) => {
      lose(nth, { answer, admitted: false });
      const page = await open();
      await page.click(1);
      expect(page.make()).toMatchObject({
        stage: 'stopped',
        uncertain: true,
        problem: null,
      });
      const lost = mockServer.starts[nth - 1];
      expect(mockServer.starts).toHaveLength(nth);

      await page.click(again);
      expect(mockServer.starts[nth]).toEqual(lost);
      expect(page.make()).toMatchObject({ stage: 'done', uncertain: false });
      expect(mockServer.spent).toEqual(EVERYTHING);
    }
  );

  it.each(LOST)(
    'whose answer was lost (%s) is paid for once, and the pass is finished',
    async (answer) => {
      lose(nth, { answer, admitted: true });
      const page = await open();
      await page.click(1);
      expect(page.make()).toMatchObject({ stage: 'stopped', uncertain: true });
      // Nothing is left to click once the checks were taken.
      if (operation === 'checks') expect(page.make().work).toBeNull();
      else await page.click(again);
      expect(mockServer.spent).toEqual(EVERYTHING);
      expect(page.make().work).toBeNull();
      expect(page.make().newPictures).toBe(true);
    }
  );

  it.each(LOST)(
    'whose answer was lost (%s) is paid for once when the page was left',
    async (answer) => {
      lose(nth, { answer, admitted: false });
      const page = await open();
      await page.click(1);
      const lost = mockServer.starts[nth - 1];
      page.unmount();

      const back = await open();
      await back.click(again);
      expect(mockServer.starts[nth]).toEqual(lost);
      expect(mockServer.spent).toEqual(EVERYTHING);
    }
  );

  it('that is on its way when the page is left is not started again', async () => {
    let giveUp!: () => void;
    const after = new Promise<void>((resolve) => {
      giveUp = resolve;
    });
    lose(nth, { answer: 504, admitted: true, after });
    mockServer.slow = operation;
    const page = await open();
    await act(async () => {
      void page.make().run(1);
      for (let i = 0; i < 20 && mockServer.starts.length < nth; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });
    expect(mockServer.starts).toHaveLength(nth);
    page.unmount();
    await act(async () => giveUp());

    // The server is still at it, so the page come back to cannot know.
    const back = await open();
    mockServer.catchUp();
    await back.click(again);
    expect(mockServer.starts[nth]).toEqual(mockServer.starts[nth - 1]);
    expect(mockServer.spent).toEqual(EVERYTHING);
    expect(back.make()).toMatchObject({ stage: 'done', problem: null });
  });

  it('refused for a reason is over: the next click is a new command', async () => {
    mockServer.refusals.push(...Array<null>(nth - 1).fill(null), [
      409,
      'guardrail_exceeded',
    ]);
    const page = await open();
    await page.click(1);
    expect(page.make()).toMatchObject({
      stage: 'stopped',
      uncertain: false,
      problem: { code: 'guardrail_exceeded' },
    });
    await page.click(again);
    const refused = mockServer.starts[nth - 1];
    expect(mockServer.starts[nth].operation).toBe(operation);
    expect(mockServer.starts[nth].intent).not.toBe(refused.intent);
    expect(mockServer.spent).toEqual(EVERYTHING);
  });

  it.each([401, 403, 423, 429])(
    'whose next try is turned away at the door (%s) says why, and stays the same command',
    async (status) => {
      lose(nth, { answer: 504, admitted: false });
      const page = await open();
      await page.click(1);
      mockServer.refusals.push([status, 'workspace_suspended']);
      await page.click(again);
      expect(page.make()).toMatchObject({
        stage: 'stopped',
        uncertain: false,
        problem: { code: 'workspace_suspended' },
      });
      await page.click(again);
      const [lost, ...later] = mockServer.starts.slice(nth - 1, nth + 2);
      expect(later).toEqual([lost, lost]);
      expect(mockServer.spent).toEqual(EVERYTHING);
    }
  );

  it.each<Loss['answer']>([502, 504, 'network'])(
    'whose answer was lost (%s) is not carried over to another Workspace',
    async (answer) => {
      lose(nth, { answer, admitted: false });
      const page = await open();
      await page.click(1);
      page.unmount();
      const first = mockServer;
      const lost = first.starts[nth - 1];

      mockServer = new LadderServer();
      mockCurrent = { ...mockCurrent, slug: 'northpeak', workspaceId: 'ws_2' };
      const other = await open();
      await other.click(1);
      expect(first.starts).toHaveLength(nth);
      expect(mockServer.spent).toEqual(EVERYTHING);
      for (const start of mockServer.starts) {
        expect(start.slug).toBe('northpeak');
        expect(start.intent).not.toBe(lost.intent);
      }
      other.unmount();

      // Back where it was lost, it is still the same command.
      mockServer = first;
      mockCurrent = { ...mockCurrent, slug: 'acme', workspaceId: 'ws_1' };
      const back = await open();
      await back.click(again);
      expect(first.starts[nth]).toEqual(lost);
      expect(first.spent).toEqual(EVERYTHING);
    }
  );
});

describe('a picture whose answer was lost', () => {
  it.each(LOST)(
    'while the server is still at it (%s) is not made a second time',
    async (answer) => {
      lose(2, { answer, admitted: true });
      mockServer.slow = 'image';
      const page = await open();
      await page.click(1);
      // The page cannot see it: both pictures seem to be missing.
      expect(page.make().work?.images).toBe(2);
      const catchUp = mockServer.gateway.submitGenerationRun.bind(
        mockServer.gateway
      );
      mockServer.gateway.submitGenerationRun = (params) => {
        mockServer.catchUp();
        return catchUp(params);
      };
      await page.click(0);
      expect(mockServer.spent).toEqual(EVERYTHING);
      expect(sent('image')[1]).toEqual(sent('image')[0]);
    }
  );

  it('is waited for before the checks start', async () => {
    lose(3, { answer: 504, admitted: true });
    mockServer.slow = 'image';
    const page = await open();
    await page.click(1);
    const submit = mockServer.gateway.submitGenerationRun.bind(
      mockServer.gateway
    );
    mockServer.gateway.submitGenerationRun = (params) => {
      mockServer.catchUp();
      return submit(params);
    };
    await page.click(0);
    // Both pictures came out and are checked together.
    expect(mockServer.spent).toEqual(EVERYTHING);
    expect(page.make().work).toBeNull();
    expect(page.make()).toMatchObject({ stage: 'done', problem: null });
  });

  it('and that was made and checked since is no error', async () => {
    lose(3, { answer: 504, admitted: true });
    mockServer.slow = 'image';
    const page = await open();
    await page.click(1);
    // The page read its button before the server was done with them.
    expect(page.make().work?.images).toBe(2);
    mockServer.catchUp();
    mockServer.finish();
    mockServer.checkAll();
    await page.click(0);
    expect(sent('image')[2]).toEqual(sent('image')[1]);
    expect(mockServer.spent).toEqual(['planning', 'image', 'image']);
    expect(page.make()).toMatchObject({ stage: 'done', problem: null });
    expect(page.make().work).toBeNull();
  });

  it('is left alone once another one has taken its place', async () => {
    lose(3, { answer: 504, admitted: false });
    const page = await open();
    await page.click(1);
    mockServer.addPicture(mockServer.drafted[0]);
    page.unmount();
    const back = await open();
    // The button is only about the checks now, and so is its maximum.
    expect(back.make().work).toEqual({ images: 0, checks: 1 });
    await back.click(0);
    expect(mockServer.count('image')).toBe(1);
    expect(back.make().stage).toBe('done');
  });

  it('is not made by a model the button no longer names', async () => {
    lose(3, { answer: 504, admitted: false });
    const page = await open();
    await page.click(1);
    page.unmount();
    mockServer.imageModel = 'cheaper-model';
    const back = await open();
    await back.click(0);
    const [, lost, made] = sent('image');
    expect(made.intent).not.toBe(lost.intent);
    expect(mockServer.spent).toEqual(EVERYTHING);
  });

  it('is sent again only for the element it is of', async () => {
    mockServer = new LadderServer('elements');
    lose(2, { answer: 504, admitted: false });
    const page = await open('scene');
    await page.click(1);
    const lost = sent('image')[0];

    page.rerender({ chosen: 'person' });
    await page.settle();
    expect(page.make()).toMatchObject({ stage: 'idle', uncertain: false });
    await page.click(1);
    expect(
      sent('image').filter((start) => start.intent === lost.intent)
    ).toEqual([lost]);

    page.rerender({ chosen: 'scene' });
    await page.settle();
    await page.click(0);
    expect(
      sent('image').filter((start) => start.intent === lost.intent)
    ).toEqual([lost, lost]);
    expect(mockServer.count('image')).toBe(4);
    expect(page.make().stage).toBe('done');
  });
});

describe('drafting whose answer was lost', () => {
  it('and that failed says so, and the next click drafts anew', async () => {
    lose(1, { answer: 504, admitted: true });
    const page = await open();
    mockServer.works = false;
    await page.click(1).catch(() => undefined);
    mockServer.failDraft('planner_output_invalid');
    page.unmount();
    mockServer.works = true;
    const back = await open();
    await back.click(1);
    expect(back.make().problem?.code).toBe('planner_output_invalid');
    expect(mockServer.spent).toEqual(['planning']);
    await back.click(1);
    expect(mockServer.count('planning')).toBe(2);
    expect(back.make().stage).toBe('done');
  });

  it('is over though another drafting came after it', async () => {
    lose(1, { answer: 504, admitted: true });
    const page = await open();
    await page.click(1);
    mockServer.detail = {
      ...mockServer.detail,
      latest_call: { ...mockServer.detail.latest_call!, id: 'pc_other' },
    };
    await page.click(1);
    expect(mockServer.spent).toEqual(EVERYTHING);
    expect(page.make().stage).toBe('done');
  });

  it('and whose pictures were made since costs nothing more, and is no error', async () => {
    lose(1, { answer: 504, admitted: true });
    const page = await open();
    await page.click(1);
    await page.click(0);
    expect(mockServer.spent).toEqual(EVERYTHING);

    await page.click(1);
    expect(mockServer.spent).toEqual(EVERYTHING);
    expect(page.make()).toMatchObject({ stage: 'done', problem: null });
    // That settled it: one more click is one more way of telling.
    await page.click(1);
    expect(mockServer.spent).toEqual([...EVERYTHING, ...EVERYTHING]);
  });

  it('of another number is another drafting', async () => {
    lose(1, { answer: 504, admitted: false });
    const page = await open();
    await page.click(1);
    page.unmount();
    const two = renderHook(
      () => useLadderMake(LADDER, 'expressions', null, 2),
      { wrapper }
    );
    await tick();
    await waitFor(() => expect(two.result.current.quote.kind).toBe('ok'));
    await act(async () => {
      void two.result.current.run(2);
      await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS * 20);
    });
    const [one, other] = sent('planning');
    expect(other.intent).not.toBe(one.intent);
    expect(other.body.addition).toMatchObject({ count: 2 });
    expect(mockServer.count('planning')).toBe(1);
  });
});

describe('checks whose answer was lost', () => {
  /** The ideas page of the same product, in the same tab. */
  const ideasPage = () =>
    renderHook(() => useIdeasCommands(PROJECT, mockServer.detail), { wrapper });
  const CHECK_HASH = 'k'.repeat(64);

  /** The checks were taken, their answer was lost, and the page was left. */
  async function lostChecks() {
    lose(4, { answer: 504, admitted: true });
    mockServer.slow = 'checks';
    const page = await open();
    await page.click(1);
    page.unmount();
    mockServer.catchUp();
  }

  it('and that failed are sent again, and asked for anew by the same click', async () => {
    await lostChecks();
    mockServer.failChecks();
    const back = await open();
    await back.click(0);
    const [lost, again, anew] = sent('checks');
    expect(again).toEqual(lost);
    expect(anew.intent).not.toBe(lost.intent);
    expect(mockServer.count('checks')).toBe(2);
    expect(back.make()).toMatchObject({ stage: 'done', problem: null });
  });

  it('and that are over leave the click to what is unchecked since', async () => {
    await lostChecks();
    mockServer.finish();
    mockServer.detail = {
      ...mockServer.detail,
      pending: [{ combination_id: 'c1', state: 'queued' }],
    };
    mockServer.finish();
    const back = await open();
    expect(back.make().work).toEqual({ images: 0, checks: 1 });
    await back.click(0);
    expect(mockServer.count('checks')).toBe(2);
    expect(back.make().work).toBeNull();
  });

  it('and that are over with nothing left are no error', async () => {
    lose(4, { answer: 504, admitted: true });
    mockServer.slow = 'checks';
    const page = await open();
    await page.click(1);
    // The page read its button before the server was done with them.
    mockServer.catchUp();
    mockServer.finish();
    await page.click(0);
    expect(mockServer.count('checks')).toBe(1);
    expect(page.make()).toMatchObject({ stage: 'done', problem: null });
  });

  it('and that are taken only now are not paid for twice, also when they fail at once', async () => {
    lose(4, { answer: 504, admitted: false });
    const page = await open();
    await page.click(1);
    const { gateway } = mockServer;
    const start = gateway.startMarketingIdeasChecks.bind(gateway);
    gateway.startMarketingIdeasChecks = async (params) => {
      const answer = await start(params);
      mockServer.failChecks();
      return answer;
    };
    await page.click(0);
    expect(mockServer.count('checks')).toBe(1);
    expect(page.make().stage).toBe('done');
  });

  it('on the ladder are the same start on the ideas page', async () => {
    lose(4, { answer: 504, admitted: false });
    const page = await open();
    await page.click(1);
    page.unmount();
    const { result } = ideasPage();
    const before = mockServer.cost;
    await act(async () => {
      await result.current.startChecks(CHECK_HASH);
    });
    const [lost, again] = sent('checks');
    expect(again).toEqual(lost);
    // Two pictures, as its own button would have said.
    expect(mockServer.cost - before).toBeCloseTo(0.2);
    expect(mockServer.count('checks')).toBe(1);
  });

  it('on the ladder cost nothing on the ideas page once there is more to check', async () => {
    lose(4, { answer: 504, admitted: false });
    const page = await open();
    await page.click(1);
    page.unmount();
    mockServer.detail = {
      ...mockServer.detail,
      pending: [{ combination_id: 'c1', state: 'queued' }],
    };
    mockServer.finish();
    const { result } = ideasPage();
    const before = mockServer.cost;
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.startChecks(CHECK_HASH);
    });
    expect(outcome).toMatchObject({
      kind: 'refused',
      problem: { code: 'checks_quote_changed' },
    });
    expect(mockServer.cost).toBe(before);
  });

  it('on the ideas page are the same start on the ladder', async () => {
    const page = await open();
    lose(3, { answer: 504, admitted: false });
    await page.click(1);
    page.unmount();
    // One picture is there and unchecked: the ideas page starts its check.
    const hash = `${mockServer.detail.ads[2].asset_version_id}/`;
    const { result, unmount } = ideasPage();
    lose(1, { answer: 504, admitted: true });
    mockServer.slow = 'checks';
    await act(async () => {
      await result.current.startChecks(hash);
    });
    unmount();
    mockServer.catchUp();
    const back = await open();
    await back.click(0);
    // Sent again first, then the picture that came out since is checked.
    const [lost, again, next] = sent('checks');
    expect(again).toEqual(lost);
    expect(next.intent).not.toBe(lost.intent);
    expect(mockServer.cost).toBeCloseTo(0.05 + 2 * 0.25 + 2 * 0.1);
    expect(back.make().work).toBeNull();
  });

  it('of a Controlled Mock ladder are never sent from a real button, nor the other way round', async () => {
    mockServer = new LadderServer('expressions', 'mock');
    lose(4, { answer: 504, admitted: false });
    const mock = await open();
    await mock.click(1);
    mock.unmount();
    const { result, unmount } = ideasPage();
    lose(1, { answer: 504, admitted: false });
    await act(async () => {
      await result.current.startChecks(CHECK_HASH);
    });
    unmount();
    const back = await open();
    await back.click(0);
    const [fromMock, real, again] = sent('checks');
    expect(real.body.execution_mode).toBe('byok');
    expect(real.intent).not.toBe(fromMock.intent);
    expect(again).toEqual(fromMock);
    expect(fromMock.body.execution_mode).toBe('mock');
  });
});

it('a start the server no longer remembers does not block its button', async () => {
  lose(1, { answer: 504, admitted: false });
  const page = await open();
  await page.click(1);
  // The gateway stops repeating a command after a day.
  jest.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  await page.click(1);
  expect(page.make()).toMatchObject({ stage: 'stopped', uncertain: true });
  expect(mockServer.starts).toHaveLength(1);
  await page.click(1);
  expect(page.make().stage).toBe('done');
  expect(mockServer.spent).toEqual(EVERYTHING);
});

it('reads the ideas again after a lost answer, so the page goes on by itself', async () => {
  lose(1, { answer: 504, admitted: true });
  const page = await open();
  await page.click(1);
  await tick(4, IDEAS_POLL_MS);
  // The way of telling that was drafted is there, with its pictures to make.
  expect(page.make().work?.images).toBe(2);
  expect(page.make().uncertain).toBe(true);
});

it('an image the ideas page started is accounted for once a pass has read the ideas', async () => {
  const { result } = renderHook(() => usePaidStarts(PROJECT), { wrapper });
  const page = await open();
  // The ideas page remembers a taken image until a later read shows it (#393).
  await result.current.start(
    'image:gd_1',
    async () => ({ kind: 'accepted', data: {} }),
    { id: 'gp_1' } as never
  );
  expect(result.current.get('image:gd_1')?.taken).toBe(true);
  await act(async () => {
    void page.make().run(1);
    await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS / 2);
  });
  expect(mockServer.starts).toHaveLength(1);
  expect(result.current.get('image:gd_1')).toBeUndefined();
});

it('leaves the page as it is when the ideas cannot be read again either', async () => {
  lose(1, { answer: 504, admitted: false });
  const page = await open();
  mockServer.readFails = 1;
  await page.click(1);
  expect(mockServer.readFails).toBe(0);
  expect(page.make()).toMatchObject({ ready: true, uncertain: true });
  await page.click(1);
  expect(mockServer.spent).toEqual(EVERYTHING);
});

it('the card says no answer came, and its button goes on with the same start', async () => {
  lose(1, { answer: 504, admitted: false });
  render(
    <LadderMakeCard
      ladder={LADDER}
      kind="expressions"
      element={null}
      onElement={jest.fn()}
      ideasHref="/w/acme/p/prod_home/ideas"
    />,
    { wrapper }
  );
  const click = async () => {
    await tick();
    const button = await screen.findByRole('button', {
      name: /^Think of 2 more ways of telling/,
    });
    await waitFor(() => expect(button).toBeEnabled());
    await act(async () => {
      fireEvent.click(button);
      for (let i = 0; i < 20; i += 1)
        await jest.advanceTimersByTimeAsync(IDEAS_POLL_MS);
    });
  };
  await click();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'No answer came. Try again; it will not be done twice.'
  );
  await click();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(mockServer.starts[1]).toEqual(mockServer.starts[0]);
  expect(mockServer.count('planning')).toBe(1);
});

/** A picture and its check are one start, and one number (design 2026-12-18 §5.8). */
describe('while passing is checking (#383)', () => {
  const PICTURES = ['planning', 'image', 'image'];
  beforeEach(() => {
    env.passIsCheckEnabled = true;
  });
  afterEach(() => {
    env.passIsCheckEnabled = false;
  });
  const BOTH = LOST.flatMap((answer) => [
    { answer, admitted: true },
    { answer, admitted: false },
  ]);

  it.each(BOTH)(
    'a picture nobody answered for ($answer, taken: $admitted) is sent again as it was, and made and checked once',
    async (loss) => {
      lose(2, loss);
      const page = await open();
      await page.click(1);
      expect(page.make()).toMatchObject({ stage: 'stopped', uncertain: true });
      expect(mockServer.starts).toHaveLength(2);
      const lost = mockServer.starts[1];
      expect(lost.path).toMatch(/\/image-runs$/);

      await page.click(0);
      expect(mockServer.starts[2]).toEqual(lost);
      expect(sent('image')).toHaveLength(3);
      expect(mockServer.spent).toEqual(PICTURES);
      expect(mockServer.orderedChecks).toHaveLength(2);
      expect(page.make()).toMatchObject({ stage: 'done', problem: null });
      expect(page.make().work).toBeNull();
    }
  );

  it('a picture the server is still at is not made a second time', async () => {
    lose(3, { answer: 504, admitted: true });
    mockServer.slow = 'image';
    const page = await open();
    await page.click(1);
    // The page cannot see either of them.
    expect(page.make().work?.images).toBe(2);
    const { gateway } = mockServer;
    const start = gateway.startMarketingIdeasImage.bind(gateway);
    gateway.startMarketingIdeasImage = (params) => {
      mockServer.catchUp();
      return start(params);
    };
    await page.click(0);
    expect(sent('image')[2]).toEqual(sent('image')[1]);
    expect(mockServer.spent).toEqual(PICTURES);
    expect(mockServer.orderedChecks).toHaveLength(2);
    expect(page.make().stage).toBe('done');
  });

  it.each([
    ['a way of telling', null],
    ['a version of the original', 'scene' as const],
  ])(
    'a picture of %s that is only made now counts among what the button said',
    async (_, element) => {
      mockServer = new LadderServer(element ? 'elements' : 'expressions');
      lose(2, { answer: 504, admitted: false });
      const page = await open(element);
      await page.click(1);
      expect(page.make().work?.images).toBe(2);
      // While it is sent again, somebody else adds more to make pictures of.
      const { gateway } = mockServer;
      const start = gateway.startMarketingIdeasImage.bind(gateway);
      let added = false;
      gateway.startMarketingIdeasImage = (params) => {
        const ideas = mockServer.detail.ideas!;
        const combinations = [...ideas.combinations];
        if (!added)
          combinations.push({ ...combinations.at(-1)!, id: 'c_other' });
        added = true;
        mockServer.detail = {
          ...mockServer.detail,
          ideas: { ...ideas, combinations },
        };
        return start(params);
      };
      await page.click(0);
      expect(mockServer.spent).toEqual(PICTURES);
      expect(page.make()).toMatchObject({
        stage: 'stopped',
        problem: { code: 'image_quote_changed' },
      });
    }
  );

  it('a picture sent again is something done, though the quote is late to know it', async () => {
    lose(3, { answer: 504, admitted: true });
    mockServer.slow = 'image';
    const page = await open();
    await page.click(1);
    expect(page.make().work?.images).toBe(2);
    const { gateway } = mockServer;
    const quote = gateway.getMarketingLadderGenerationQuote.bind(gateway);
    gateway.getMarketingLadderGenerationQuote = async (params) => {
      const answer = await quote(params);
      if (sent('image').length === 3 && mockServer.slow) {
        mockServer.catchUp();
        mockServer.finish();
        mockServer.checkAll();
      }
      return answer;
    };
    await page.click(0);
    expect(sent('image')[2]).toEqual(sent('image')[1]);
    expect(mockServer.count('image')).toBe(2);
    expect(sent('checks')).toEqual([]);
    expect(page.make()).toMatchObject({ stage: 'done', problem: null });
  });

  it('a picture sent again is shown though the pass stops right after it', async () => {
    lose(2, { answer: 504, admitted: false });
    const page = await open();
    await page.click(1);
    const { gateway } = mockServer;
    const quote = gateway.getMarketingLadderGenerationQuote.bind(gateway);
    let refused = false;
    gateway.getMarketingLadderGenerationQuote = async (params) => {
      if (refused || sent('image').length < 2) return quote(params);
      refused = true;
      return {
        kind: 'problem',
        status: 403,
        problem: { code: 'image_run_forbidden' },
      } as never;
    };
    const reads = () =>
      mockServer.asked.filter((one) =>
        /^GET marketing\/ideas\/[^/]+$/.test(one)
      );
    const before = reads().length;
    await page.click(0);
    expect(page.make().problem?.code).toBe('image_run_forbidden');
    // It was taken, so the page looks at the ideas from here on.
    expect(mockServer.spent).toEqual(['planning', 'image']);
    expect(reads().length).toBeGreaterThan(before);
  });

  it('a picture that did not arrive before its price changed is quoted anew', async () => {
    lose(2, { answer: 504, admitted: false });
    const page = await open();
    await page.click(1);
    mockServer.checkMaximum = '0.08';
    await page.click(0);
    const [lost, again, anew] = sent('image');
    expect(again).toEqual(lost);
    expect(anew.intent).not.toBe(lost.intent);
    expect(anew.body.quote_hash).toMatch(/:0\.08$/);
    expect(mockServer.spent).toEqual(PICTURES);
    expect(page.make().stage).toBe('done');
  });

  it.each(LOST)(
    'checks of all that is left nobody answered for (%s) are sent again as they were',
    async (answer) => {
      mockServer.orders.push('refused', 'refused');
      lose(4, { answer, admitted: false });
      const page = await open();
      await page.click(1);
      expect(page.make()).toMatchObject({ stage: 'stopped', uncertain: true });
      await page.click(0);
      const [lost, again, ...more] = sent('checks');
      expect(lost.body).not.toHaveProperty('asset_version_id');
      expect(again).toEqual(lost);
      expect(more).toEqual([]);
      expect(mockServer.count('checks')).toBe(1);
      expect(page.make()).toMatchObject({ stage: 'done', problem: null });
    }
  );

  it('lost checks are not sent again at more than the button says now', async () => {
    mockServer.orders.push('refused', 'refused');
    lose(4, { answer: 504, admitted: false });
    const { gateway } = mockServer;
    const start = gateway.startMarketingIdeasChecks.bind(gateway);
    gateway.startMarketingIdeasChecks = (params) =>
      start(params).finally(() => {
        // Cheaper for a while, which is when the button is read.
        mockServer.units.check = 0.08;
      });
    const page = await open();
    await page.click(1);
    expect(page.make().zero).toMatchObject({ data: { maximum_cost: '0.16' } });
    gateway.startMarketingIdeasChecks = start;
    mockServer.units.check = 0.1;
    await page.click(0);
    expect(sent('checks')).toHaveLength(1);
    expect(page.make()).toMatchObject({
      stage: 'stopped',
      problem: { code: 'checks_quote_changed' },
    });
    await page.click(0);
    expect(sent('checks')[1]).toEqual(sent('checks')[0]);
    expect(mockServer.count('checks')).toBe(1);
  });

  it('checks that were taken and failed since are only paid for again once the button counts them', async () => {
    mockServer.orders.push('refused', 'refused');
    lose(4, { answer: 504, admitted: true });
    mockServer.slow = 'checks';
    const page = await open();
    await page.click(1);
    // The page read its button before the server was done with them.
    expect(page.make().work).toEqual({ images: 0, checks: 2 });
    mockServer.catchUp();
    mockServer.failChecks();
    await page.click(0);
    expect(mockServer.count('checks')).toBe(1);
    expect(page.make()).toMatchObject({ stage: 'done', problem: null });
    // Now it is about the failed ones, and says so to the server.
    await page.click(0);
    expect(mockServer.count('checks')).toBe(2);
  });

  it.each(BOTH)(
    'the check of one ad nobody answered for ($answer, taken: $admitted) is not paid for twice',
    async (loss) => {
      const counted = mockServer.addUnchecked('c1');
      mockServer.orders.push('failed');
      lose(4, loss);
      const page = await open();
      await page.click(1);
      expect(page.make()).toMatchObject({ stage: 'stopped', uncertain: true });
      const [lost] = sent('checks');
      expect(lost.body.asset_version_id).toBe(counted);

      // The next click is about the picture whose own check failed, too.
      await page.click(0);
      const later = sent('checks').slice(1);
      if (loss.admitted) expect(later).toHaveLength(1);
      else {
        expect(later).toHaveLength(2);
        expect(later[0]).toEqual(lost);
      }
      expect(mockServer.count('checks')).toBe(2);
      const states = mockServer.detail.ads.map((item) => item.check?.state);
      expect(states).not.toContain('failed');
      expect(page.make().stage).toBe('done');
    }
  );

  describe('a card of the ideas page', () => {
    /** One ad's "Check", as its card offers it, in the same tab. */
    function Card({ id }: { id: string }) {
      const { detail } = useIdeasProject(PROJECT);
      const commands = useIdeasCommands(PROJECT, detail);
      const { lostChecks } = usePaidStarts(PROJECT);
      const item = detail?.ads.find((one) => one.asset_version_id === id);
      return item ? (
        <CheckOne
          one={{ assetVersionId: id, executionMode: 'byok' }}
          again={false}
          uncharged={false}
          last={item.check?.id ?? null}
          price={{
            available: true,
            unavailable_reason: null,
            maximum_cost: '0.10',
          }}
          commands={commands}
          lostChecks={lostChecks}
          readNow={commands.refresh}
        />
      ) : null;
    }
    async function press() {
      const button = await screen.findByRole('button', { name: /^Check · / });
      await waitFor(() => expect(button).toBeEnabled());
      await act(async () => {
        fireEvent.click(button);
      });
      await tick();
    }

    it.each([
      ['of all that is left', false],
      ['of one ad', true],
    ])(
      'asks before a second check, once one %s was lost on the ladder',
      async (_, alone) => {
        const id = alone ? mockServer.addUnchecked('c1') : 'av_3';
        mockServer.orders.push(
          ...(alone
            ? ['failed' as const]
            : ['refused' as const, 'refused' as const])
        );
        lose(4, { answer: 504, admitted: true });
        mockServer.slow = 'checks';
        const page = await open();
        await page.click(1);
        expect(sent('checks')).toHaveLength(1);
        page.unmount();
        render(<Card id={id} />, { wrapper });
        await tick();
        // It was taken after all, and failed, and the card does not know yet.
        mockServer.catchUp();
        mockServer.failChecks();
        await press();
        expect(sent('checks')).toHaveLength(1);
        // It has read what became of that one, and the next press is about it.
        await press();
        expect(mockServer.count('checks')).toBe(2);
      }
    );

    it('sends the check of its ad again as the ladder sent it', async () => {
      const id = mockServer.addUnchecked('c1');
      mockServer.orders.push('failed');
      lose(4, { answer: 504, admitted: false });
      const page = await open();
      await page.click(1);
      page.unmount();
      render(<Card id={id} />, { wrapper });
      await tick();
      await press();
      const [lost, again] = sent('checks');
      expect(again).toEqual(lost);
      expect(mockServer.count('checks')).toBe(1);
    });
  });
});
