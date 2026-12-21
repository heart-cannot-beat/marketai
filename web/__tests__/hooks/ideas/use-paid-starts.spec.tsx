/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { SWRConfig } from 'swr';
import {
  useIdeasCommands,
  type CommandOutcome,
  type GenerationPreview,
  type IdeasCommands,
} from '@/hooks/ideas/useIdeasCommands';
import { ideasDetail } from '../../components/ideas/fixtures';
import { PaidServer, type Loss, type PaidStart } from './paid-server';

/**
 * The paid starts of the ideas page, one command at a time, through a real
 * gateway (#393): what the next one sends after an answer was lost.
 */
let mockCurrent = { slug: 'acme', workspaceId: 'ws_1' };
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: mockCurrent }),
}));
let mockServer: PaidServer;
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockServer.gateway,
}));

const PROJECT = 'mkt_1';
const preview = (id: string, draft = 'gd/c6/3') =>
  ({
    id,
    draft_id: draft,
    draft_revision: 1,
    preview_hash: `h_${id}`,
  }) as unknown as GenerationPreview;

type Start = (commands: IdeasCommands) => Promise<CommandOutcome<unknown>>;
const STARTS: Record<Exclude<PaidStart['operation'], 'test'>, Start> = {
  checks: (commands) => commands.startChecks('1'.repeat(64)),
  planning: (commands) =>
    commands.addIdeas(
      { kind: 'angle', count: 1, executions: 1, guiding_answers: [] } as never,
      'q'.repeat(64)
    ),
  image: (commands) => commands.submitPreview(preview('gp/c6/1')),
};

let cache: Map<string, unknown>;
const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig value={{ provider: () => cache as never, dedupingInterval: 0 }}>
    {children}
  </SWRConfig>
);

/** The commands as a mounted page holds them, showing the ideas as they are now. */
function mount() {
  const { detail } = mockServer;
  const view = renderHook(() => useIdeasCommands(PROJECT, detail), {
    wrapper,
  });
  const send = async <T,>(start: (commands: IdeasCommands) => Promise<T>) => {
    let outcome!: T;
    await act(async () => {
      outcome = await start(view.result.current);
    });
    return outcome;
  };
  return { ...view, send };
}

beforeEach(() => {
  cache = new Map();
  mockCurrent = { slug: 'acme', workspaceId: 'ws_1' };
  mockServer = new PaidServer(ideasDetail());
});

const LOST: Array<Loss['answer']> = [502, 504, 'network'];

describe.each(Object.entries(STARTS))('%s', (_, start) => {
  it.each(LOST)(
    'whose answer was lost (%s) is not carried over to another Workspace',
    async (answer) => {
      mockServer.losses.push({ answer, admitted: false });
      const { send, rerender } = mount();
      expect(await send(start)).toEqual({ kind: 'uncertain' });

      mockCurrent = { slug: 'northpeak', workspaceId: 'ws_2' };
      rerender();
      expect((await send(start)).kind).toBe('done');
      const [first, other] = mockServer.starts;
      expect(other.slug).toBe('northpeak');
      expect(other.intent).not.toBe(first.intent);

      // Back where it was lost, it is still the same command.
      mockCurrent = { slug: 'acme', workspaceId: 'ws_1' };
      rerender();
      await send(start);
      expect(mockServer.starts[2]).toEqual(first);
    }
  );

  it.each([401, 403, 423, 429])(
    'whose next try is turned away at the door (%s) says why, and stays the same command',
    async (status) => {
      mockServer.losses.push({ answer: 504, admitted: false });
      const { send } = mount();
      await send(start);
      mockServer.refusals.push([status, 'workspace_suspended']);
      expect(await send(start)).toMatchObject({
        kind: 'refused',
        problem: { code: 'workspace_suspended' },
      });
      expect((await send(start)).kind).toBe('done');
      const [first, ...later] = mockServer.starts;
      expect(later).toEqual([first, first]);
    }
  );

  it('stays the same command when the next try does not get as far as the server', async () => {
    mockServer.losses.push({ answer: 504, admitted: false });
    const { send } = mount();
    await send(start);
    mockServer.csrfDown = true;
    expect(await send(start)).toEqual({ kind: 'uncertain' });
    mockServer.csrfDown = false;
    expect((await send(start)).kind).toBe('done');
    const [first, ...later] = mockServer.starts;
    expect(later).toEqual([first]);
  });

  it('refused for a reason after a lost answer is over', async () => {
    mockServer.losses.push({ answer: 504, admitted: false });
    const { send } = mount();
    await send(start);
    mockServer.refusals.push([409, 'guardrail_exceeded']);
    expect((await send(start)).kind).toBe('refused');
    expect((await send(start)).kind).toBe('done');
    const [first, second, third] = mockServer.starts;
    expect(second).toEqual(first);
    expect(third.intent).not.toBe(first.intent);
  });
});

describe('the cost of an image whose start got no answer', () => {
  const quote: (
    commands: IdeasCommands
  ) => ReturnType<IdeasCommands['quoteDraft']> = (commands) =>
    commands.quoteDraft('gd/c6/3');
  const submit: Start = (commands) =>
    commands.submitPreview(preview('gp/c6/1'));

  it.each([
    [false, 'unanswered'],
    [true, 'taken'],
  ])(
    'is the one already confirmed, for the same draft (taken: %s)',
    async (admitted, asked) => {
      mockServer.losses.push({ answer: 504, admitted });
      const { send } = mount();
      await send(submit);
      expect(await send(quote)).toEqual({
        kind: 'done',
        data: preview('gp/c6/1'),
        asked,
      });
    }
  );

  it('is worked out as ever for another draft', async () => {
    mockServer.losses.push({ answer: 504, admitted: true });
    const { send } = mount();
    await send(submit);
    const other = await send((commands) => commands.quoteDraft('gd/c5/3'));
    expect(other).toMatchObject({ kind: 'done', data: { id: 'gp/c5/1' } });
    expect(other).not.toHaveProperty('asked');
  });

  it('is worked out anew once that image has come out and been read', async () => {
    mockServer.losses.push({ answer: 504, admitted: true });
    const { send } = mount();
    await send(submit);
    mockServer.finishImages();
    // The page did not hold it yet: this click shows it.
    expect(await send(quote)).toMatchObject({ asked: 'taken' });
    expect(await send(quote)).not.toHaveProperty('asked');
  });

  it('is not worked out anew while the ideas cannot be read', async () => {
    mockServer.losses.push({ answer: 504, admitted: true });
    const { send } = mount();
    await send(submit);
    mockServer.finishImages();
    mockServer.readFails = 2;
    expect(await send(quote)).toMatchObject({ asked: 'taken' });
    expect(await send(quote)).toMatchObject({ asked: 'taken' });
  });

  it('is worked out anew once that image was not made', async () => {
    mockServer.losses.push({ answer: 504, admitted: true });
    const { send } = mount();
    await send(submit);
    mockServer.failImages();
    const next = await send(quote);
    expect(next).toMatchObject({ kind: 'done', data: { draft_id: 'gd/c6/3' } });
    expect(next).not.toHaveProperty('asked');
  });
});
