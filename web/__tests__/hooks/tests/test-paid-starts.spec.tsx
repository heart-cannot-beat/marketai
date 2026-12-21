/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react';
import { useLadderRoundStart } from '@/hooks/tests/useLadderNext';
import {
  useLadderStart,
  useTestStart,
  type TestCommandOutcome,
} from '@/hooks/tests/useTestStart';
import type { Loss } from '../ideas/paid-server';
import { LadderServer } from './ladder-server';

/**
 * Starting a test, a ladder or its next round when the answer is lost (#395):
 * the next click sends the same start again. A second one would be refused by
 * the server, so these are kept by the screen only.
 */
let mockCurrent = { slug: 'acme', workspaceId: 'ws_1' };
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: mockCurrent }),
}));
let mockServer: LadderServer;
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockServer.gateway,
}));

const quote = {
  quote_hash: 'h_1',
  ideas_revision: 5,
  test_revision: 6,
  subjects: [{ asset_version_ids: ['av_2', 'av_1'] }],
};
type Start = () => Promise<TestCommandOutcome<{ id: string }>>;

/** The hook of a screen, its one start, and how the server refuses a second one. */
const SCREENS: Record<string, { use: () => Start; second: string }> = {
  'a test': {
    use: () => {
      const { start } = useTestStart('mkt_1');
      const assetVersionIds = ['av_2', 'av_1'];
      return () =>
        start({ quote, query: {}, assetVersionIds } as never) as never;
    },
    second: 'test_in_progress',
  },
  'a ladder': {
    use: () => {
      const { start } = useLadderStart('mkt_1');
      return () => start({ quote, query: {} } as never) as never;
    },
    second: 'test_in_progress',
  },
  'the next round': {
    use: () => {
      const { start } = useLadderRoundStart('mt_1');
      return () => start({ quote, answers: {} } as never) as never;
    },
    second: 'stale_marketing_revision',
  },
};
const LOST: Array<Loss['answer']> = [502, 503, 504, 'network'];

beforeEach(() => {
  mockCurrent = { slug: 'acme', workspaceId: 'ws_1' };
  mockServer = new LadderServer();
});

describe.each(Object.entries(SCREENS))('%s', (_, screen) => {
  function open() {
    const view = renderHook(() => screen.use());
    const click = async () => {
      let outcome!: Awaited<ReturnType<Start>>;
      await act(async () => {
        outcome = await view.result.current();
      });
      return outcome;
    };
    return { ...view, click };
  }

  it.each(LOST.flatMap((answer) => [true, false].map((it) => [answer, it])))(
    'whose answer was lost (%s, taken: %s) is sent again as the same command',
    async (answer, admitted) => {
      mockServer.losses.push({ answer, admitted } as Loss);
      const page = open();
      expect(await page.click()).toEqual({ kind: 'uncertain' });
      expect(await page.click()).toMatchObject({ kind: 'done' });
      const [first, again] = mockServer.starts;
      expect(again).toEqual(first);
      expect(mockServer.spent).toEqual(['test']);
    }
  );

  it('refused for a reason is over: the next click is a new command', async () => {
    mockServer.refusals.push([409, 'guardrail_exceeded']);
    const page = open();
    expect(await page.click()).toMatchObject({
      kind: 'refused',
      problem: { code: 'guardrail_exceeded' },
    });
    expect(await page.click()).toMatchObject({ kind: 'done' });
    const [first, next] = mockServer.starts;
    expect(next.intent).not.toBe(first.intent);
  });

  it.each([401, 403, 423, 429])(
    'whose next try is turned away at the door (%s) stays the same command',
    async (status) => {
      mockServer.losses.push({ answer: 504, admitted: true });
      const page = open();
      await page.click();
      mockServer.refusals.push([status, 'workspace_suspended']);
      expect(await page.click()).toMatchObject({ kind: 'refused' });
      expect(await page.click()).toMatchObject({ kind: 'done' });
      expect(new Set(mockServer.starts.map((start) => start.intent)).size).toBe(
        1
      );
      expect(mockServer.spent).toEqual(['test']);
    }
  );

  it('whose answer was lost is refused by the server when the screen was left', async () => {
    mockServer.losses.push({ answer: 504, admitted: true });
    const page = open();
    await page.click();
    page.unmount();
    expect(await open().click()).toMatchObject({
      kind: 'refused',
      problem: { code: screen.second },
    });
    expect(mockServer.spent).toEqual(['test']);
  });

  it('whose answer was lost is not carried over to another Workspace', async () => {
    mockServer.losses.push({ answer: 504, admitted: false });
    const page = open();
    await page.click();
    const first = mockServer;
    mockServer = new LadderServer();
    mockCurrent = { slug: 'northpeak', workspaceId: 'ws_2' };
    page.rerender();
    expect(await page.click()).toMatchObject({ kind: 'done' });
    expect(first.starts).toHaveLength(1);
    expect(mockServer.starts[0].slug).toBe('northpeak');
    expect(mockServer.starts[0].intent).not.toBe(first.starts[0].intent);
  });
});

it('a test that was cancelled since is not the answer to the next start', async () => {
  mockServer.losses.push({ answer: 504, admitted: true });
  const page = renderHook(() => SCREENS['a test'].use());
  await act(async () => {
    await page.result.current();
  });
  page.unmount();
  mockServer.running = null;
  const back = renderHook(() => SCREENS['a test'].use());
  let outcome: unknown;
  await act(async () => {
    outcome = await back.result.current();
  });
  expect(outcome).toMatchObject({ kind: 'done', data: { id: 'mt_2' } });
});
