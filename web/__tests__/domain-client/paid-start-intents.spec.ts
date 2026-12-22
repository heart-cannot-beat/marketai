import { DefaultDomainGateway } from '../../lib/domain-client/gateway';
import { CsrfTokenManager } from '../../lib/domain-client/csrf';
import { IntentTracker } from '../../lib/domain-client/intent';

/**
 * Which answers to a paid start end its intent (#393). The BFF makes the
 * `Idempotency-Key` of `X-Intent-Id`, so a start sent again under the same
 * one is paid for once, and under another one maybe twice.
 */
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

type Sent = 'network' | 'unreadable' | number;

/** A gateway whose next answers are `answers`, and the intents it sent. */
function setup(...answers: Sent[]) {
  const intents: string[] = [];
  const csrf = { down: false };
  const gateway = new DefaultDomainGateway({
    csrfTokenManager: new CsrfTokenManager({
      ttlMs: 0,
      fetchFn: async () => {
        if (csrf.down) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, json: async () => ({ token: 't' }) };
      },
    }),
    intentTracker: new IntentTracker({ storage: memoryStorage() }),
    fetchFn: (async (_: string, init: RequestInit) => {
      intents.push((init.headers as Record<string, string>)['X-Intent-Id']);
      const answer = answers.shift()!;
      if (answer === 'network') throw new TypeError('Failed to fetch');
      if (answer === 'unreadable')
        return new Response('<html>Bad gateway</html>', { status: 502 });
      return new Response(
        JSON.stringify({ code: `code_${answer}`, status: answer }),
        { status: answer }
      );
    }) as unknown as typeof fetch,
  });
  return { gateway, intents, csrf };
}

type Send = (gateway: DefaultDomainGateway) => Promise<unknown>;

const PAID: Record<string, Send> = {
  start_marketing_ideas_checks: (gateway) =>
    gateway.startMarketingIdeasChecks({
      workspaceSlug: 'acme',
      actionInstanceId: 'action_1',
      projectId: 'mkt_1',
      body: { execution_mode: 'byok', quote_hash: 'h' },
    }),
  start_marketing_ideas_image: (gateway) =>
    gateway.startMarketingIdeasImage({
      workspaceSlug: 'acme',
      actionInstanceId: 'action_1',
      ifMatch: 1,
      projectId: 'mkt_1',
      body: { preview_id: 'gp_1', preview_hash: 'h', quote_hash: 'q' },
    }),
  start_marketing_ideas_planning: (gateway) =>
    gateway.startMarketingIdeasPlanning({
      workspaceSlug: 'acme',
      actionInstanceId: 'action_1',
      expectedRevision: 3,
      projectId: 'mkt_1',
      body: {
        kind: 'ideas',
        strategy_language: 'en-US',
        execution_mode: 'byok',
        quote_hash: 'h',
      },
    }),
  start_marketing_ladder: (gateway) =>
    gateway.startMarketingLadder({
      workspaceSlug: 'acme',
      actionInstanceId: 'action_1',
      expectedRevision: 3,
      projectId: 'mkt_1',
      body: { quote_hash: 'h', asset_version_ids: ['av_1'] } as never,
    }),
  start_marketing_ladder_round: (gateway) =>
    gateway.startMarketingLadderRound({
      workspaceSlug: 'acme',
      actionInstanceId: 'action_1',
      expectedRevision: 3,
      testId: 'mt_1',
      body: { quote_hash: 'h', asset_version_ids: ['av_1'] } as never,
    }),
  start_marketing_test: (gateway) =>
    gateway.startMarketingTest({
      workspaceSlug: 'acme',
      actionInstanceId: 'action_1',
      expectedRevision: 3,
      projectId: 'mkt_1',
      body: { quote_hash: 'h', asset_version_ids: ['av_1'] } as never,
    }),
  submit_generation_run: (gateway) =>
    gateway.submitGenerationRun({
      workspaceSlug: 'acme',
      actionInstanceId: 'action_1',
      ifMatch: 1,
      body: { preview_id: 'gp_1', preview_hash: 'h' },
    }),
};

const quietly = (sent: Promise<unknown>) => sent.catch(() => undefined);

describe.each(Object.entries(PAID))('%s', (_, send) => {
  it.each<Sent>([500, 502, 503, 504, 'network', 'unreadable'])(
    'keeps its intent when it is not known whether it was taken (%s)',
    async (answer) => {
      const { gateway, intents } = setup(answer, 202);
      await quietly(send(gateway));
      await send(gateway);
      expect(intents[1]).toBe(intents[0]);
    }
  );

  it.each<Sent>([400, 401, 403, 404, 409, 422, 423, 429])(
    'ends its intent when it was refused (%s)',
    async (answer) => {
      const { gateway, intents } = setup(answer, 202);
      await send(gateway);
      await send(gateway);
      expect(intents[1]).not.toBe(intents[0]);
    }
  );

  it('ends its intent once it was taken', async () => {
    const { gateway, intents } = setup(202, 202);
    await send(gateway);
    await send(gateway);
    expect(intents[1]).not.toBe(intents[0]);
  });

  it.each<Sent>([504, 'network', 'unreadable'])(
    'sent again after a lost answer (%s), a refusal given before the server looks for it says nothing about the first',
    async (lost) => {
      const refusals = [401, 403, 408, 423, 425, 429];
      const { gateway, intents } = setup(lost, ...refusals, 202);
      await quietly(send(gateway));
      for (const refusal of refusals)
        expect(await send(gateway)).toMatchObject({
          kind: 'problem',
          status: refusal,
        });
      await send(gateway);
      expect(new Set(intents).size).toBe(1);
      expect(intents).toHaveLength(refusals.length + 2);
    }
  );

  it.each<Sent>([400, 404, 409, 422])(
    'sent again after a lost answer, a refusal of the start itself ends it (%s)',
    async (refusal) => {
      const { gateway, intents } = setup(504, refusal, 202);
      await send(gateway);
      await send(gateway);
      await send(gateway);
      expect(intents[1]).toBe(intents[0]);
      expect(intents[2]).not.toBe(intents[0]);
    }
  );

  it('keeps its intent when the next try does not get as far as the server', async () => {
    const { gateway, intents, csrf } = setup(504, 202);
    await send(gateway);
    csrf.down = true;
    await expect(send(gateway)).rejects.toThrow();
    csrf.down = false;
    await send(gateway);
    expect(intents).toHaveLength(2);
    expect(intents[1]).toBe(intents[0]);
  });
});

it('a command that is not paid for ends its intent with every answer, as before', async () => {
  const { gateway, intents } = setup(504, 200);
  const keep = () =>
    gateway.setMarketingAdKept({
      workspaceSlug: 'acme',
      actionInstanceId: 'action_1',
      projectId: 'mkt_1',
      assetVersionId: 'av_1',
      body: { kept: true },
    });
  await keep();
  await keep();
  expect(intents[1]).not.toBe(intents[0]);
});
