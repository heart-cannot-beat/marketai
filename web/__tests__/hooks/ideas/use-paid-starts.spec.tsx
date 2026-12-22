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
import env from '@/lib/env';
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

/** The number of the button has the automatic check in it (design 2026-12-18 §5.8). */
describe('an image while passing is checking (#383)', () => {
  const DRAFT = 'gd/c6/3';
  const cost = async (send: ReturnType<typeof mount>['send']) => {
    const outcome = await send((commands) => commands.quoteDraft(DRAFT));
    if (outcome.kind !== 'done') throw new Error(outcome.kind);
    return outcome;
  };
  const confirm =
    ({ data, quote }: Awaited<ReturnType<typeof cost>>) =>
    (commands: IdeasCommands) =>
      commands.submitPreview(data, quote);

  beforeEach(() => {
    env.passIsCheckEnabled = true;
  });
  afterEach(() => {
    env.passIsCheckEnabled = false;
  });

  it("is quoted with its check, and confirmed with that quote's hash", async () => {
    const { send } = mount();
    const quoted = await cost(send);
    expect(quoted.quote).toMatchObject({
      preview_id: quoted.data.id,
      check_included: true,
      maximum_cost: '0.06',
    });
    expect(await send(confirm(quoted))).toMatchObject({
      kind: 'done',
      data: { generation_run_id: 'gr_1', checked: true },
    });
    expect(mockServer.starts).toEqual([
      expect.objectContaining({
        operation: 'image',
        path: `marketing/ideas/${PROJECT}/image-runs`,
        ifMatch: '1',
        body: {
          preview_id: quoted.data.id,
          preview_hash: quoted.data.preview_hash,
          quote_hash: quoted.quote!.quote_hash,
        },
      }),
    ]);
  });

  it.each([
    [409, 'refused'],
    [0, 'uncertain'],
  ])(
    'whose quote does not come (%s) has no number, and can be asked for again',
    async (status, kind) => {
      mockServer.quoteFails.push([status, 'pass_is_check_off']);
      const { send } = mount();
      const outcome = await send((commands) => commands.quoteDraft(DRAFT));
      expect(outcome.kind).toBe(kind);
      expect((await cost(send)).quote).toMatchObject({ maximum_cost: '0.06' });
      expect(mockServer.starts).toEqual([]);
    }
  );

  it('that got no answer keeps its number and its hash, though the price changed since', async () => {
    mockServer.losses.push({ answer: 504, admitted: true });
    mockServer.showsRuns = false;
    const { send } = mount();
    const quoted = await cost(send);
    await send(confirm(quoted));
    mockServer.checkMaximum = '0.09';
    // The server has the first one, so sent again it gets the first answer.
    expect(await send(confirm(quoted))).toMatchObject({
      kind: 'done',
      data: { checked: true },
    });
    const [first, ...later] = mockServer.starts;
    expect(later).toEqual([first]);
    expect(mockServer.spent).toEqual(['image']);
  });

  it('that did not arrive before the price changed is quoted again for the same preview', async () => {
    mockServer.losses.push({ answer: 504, admitted: false });
    const { send } = mount();
    const quoted = await cost(send);
    await send(confirm(quoted));
    mockServer.checkMaximum = '0.09';

    // Asked for again, after a cancel or from another screen.
    const kept = await cost(send);
    expect(kept).toEqual({ ...quoted, asked: 'unanswered' });
    expect(await send(confirm(kept))).toMatchObject({
      kind: 'refused',
      problem: { code: 'image_quote_changed' },
    });
    const now = await send((commands) => commands.quoteImage(kept.data));
    expect(now).toMatchObject({
      kind: 'done',
      data: { preview_id: quoted.data.id, maximum_cost: '0.13' },
    });
    if (now.kind !== 'done') return;
    expect((await send(confirm({ ...kept, quote: now.data }))).kind).toBe(
      'done'
    );

    const [first, again, next] = mockServer.starts;
    expect(again).toEqual(first);
    expect(next.intent).not.toBe(first.intent);
    expect(next.body).toEqual({
      ...first.body,
      quote_hash: now.data.quote_hash,
    });
    expect(mockServer.spent).toEqual(['image']);
  });

  it.each([null, 'credential_required'])(
    'that is on its way says whether its check was ordered (no check: %s)',
    async (reason) => {
      mockServer.noCheck = reason;
      const checked = reason === null;
      // Its answer was lost: what it was confirmed with says so.
      mockServer.losses.push({ answer: 504, admitted: true });
      mockServer.showsRuns = false;
      const lost = mount();
      await lost.send(confirm(await cost(lost.send)));
      expect(await cost(lost.send)).toMatchObject({ asked: 'taken', checked });

      // Its answer is at hand, and the page still waits to be read.
      const other = 'gd/c5/3';
      const quoted = await lost.send((commands) => commands.quoteDraft(other));
      if (quoted.kind !== 'done') throw new Error(quoted.kind);
      await lost.send(confirm(quoted));
      const now = await lost.send((commands) => commands.quoteDraft(other));
      expect(now).toMatchObject({ asked: 'taken', checked });
    }
  );

  it('is not started without a quote of both', async () => {
    const { send } = mount();
    const { data } = await cost(send);
    for (const quote of [undefined, null])
      expect(
        await send((commands) => commands.submitPreview(data, quote))
      ).toMatchObject({
        kind: 'refused',
        problem: { code: 'preview_expired' },
      });
    expect(mockServer.starts).toEqual([]);
  });

  it('is quoted and submitted as before while the switch is off', async () => {
    env.passIsCheckEnabled = false;
    mockServer.quoteFails.push([500, 'internal_error']);
    const { send } = mount();
    const quoted = await cost(send);
    expect(quoted.quote ?? null).toBeNull();
    expect((await send(confirm(quoted))).kind).toBe('done');
    // Nobody asked for a quote.
    expect(mockServer.quoteFails).toHaveLength(1);
    expect(mockServer.starts).toEqual([
      expect.objectContaining({
        path: 'generation/runs',
        body: {
          preview_id: quoted.data.id,
          preview_hash: quoted.data.preview_hash,
        },
      }),
    ]);
  });
});
