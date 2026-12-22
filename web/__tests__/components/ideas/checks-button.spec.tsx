/**
 * @jest-environment jsdom
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { SWRConfig } from 'swr';
import { ChecksButton } from '@/components/ideas/ChecksButton';
import { useIdeasCommands } from '@/hooks/ideas/useIdeasCommands';
import { useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import env from '@/lib/env';
import { LadderServer } from '../../hooks/tests/ladder-server';

/**
 * "Check N ads" once the answer of an earlier check was lost (#383): that one
 * may have been taken, and may even have failed since. The button, its hooks
 * and the gateway are real; `LadderServer` stands behind them, whose quote
 * changes with every check an ad had.
 */
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
let mockServer: LadderServer;
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockServer.gateway,
}));

const PROJECT = 'mp_secret';
const CHANGED =
  'What checking costs has changed. The button now shows the new maximum; click it again to go ahead.';
const UNSURE = /^Couldn't confirm whether that went through\./;

let cache: Map<string, unknown>;
let commands: ReturnType<typeof useIdeasCommands>;
function Page() {
  const { detail } = useIdeasProject(PROJECT);
  commands = useIdeasCommands(PROJECT, detail);
  return detail ? (
    <ChecksButton projectId={PROJECT} detail={detail} commands={commands} />
  ) : null;
}

/** Lets every answer that is on its way arrive, and what it asks for in turn. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

/** With the app's own setting two reads close together may be one. */
async function open(
  swr: { dedupingInterval?: number } = { dedupingInterval: 0 }
) {
  render(
    <SWRConfig value={{ provider: () => cache as never, ...swr }}>
      <Page />
    </SWRConfig>
  );
  await settle();
}

/** Clicks the button, and says what it asked the server for. */
async function click(name = 'Check 1 ad · up to $0.10') {
  const button = await waitFor(() => {
    const found = screen.getByRole('button', { name });
    expect(found).toBeEnabled();
    return found;
  });
  const before = mockServer.asked.length;
  await act(async () => {
    fireEvent.click(button);
  });
  await settle();
  return mockServer.asked
    .slice(before)
    .map((request) => request.replace(`marketing/ideas/${PROJECT}`, ''));
}
const IDEAS = 'GET ';
const QUOTE = 'GET /checks/quote?execution_mode=byok';
const START = 'POST /checks';

const checks = () => mockServer.starts;
let ad: string;

beforeEach(() => {
  env.passIsCheckEnabled = true;
  cache = new Map();
  mockServer = new LadderServer();
  // Nothing goes on by itself, so every request here is the button's.
  mockServer.works = false;
  ad = mockServer.addUnchecked('c1');
});
afterEach(() => {
  env.passIsCheckEnabled = false;
});

/** The start is lost; the server took it, or it never arrived. */
async function lose(admitted: boolean, swr?: { dedupingInterval?: number }) {
  mockServer.losses.push({ answer: 504, admitted });
  mockServer.slow = 'checks';
  await open(swr);
  await click();
  expect(screen.getByRole('alert')).toHaveTextContent(UNSURE);
  expect(checks()).toHaveLength(1);
}

it('starts with one click and one request when nothing was lost', async () => {
  await open();
  expect((await click())[0]).toBe(START);
  expect(checks()).toHaveLength(1);
  expect(mockServer.spent).toEqual(['checks']);
});

it('reads the ideas and the quote again after a lost check, and starts at the same quote', async () => {
  await lose(false);
  expect((await click()).slice(0, 3)).toEqual([IDEAS, QUOTE, START]);
  expect(checks()[1]).toEqual(checks()[0]);
  expect(mockServer.spent).toEqual(['checks']);
});

it('shows another quote and waits, then goes ahead with it', async () => {
  await lose(true);
  // It was taken after all, and failed.
  mockServer.catchUp();
  mockServer.failChecks();
  expect(await click()).not.toContain(START);
  expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
  expect(mockServer.spent).toEqual(['checks']);

  // As it says: the next click goes ahead, with what it shows.
  await click();
  expect(checks()).toHaveLength(2);
  expect(checks()[1].intent).not.toBe(checks()[0].intent);
  expect(checks()[1].body.quote_hash).toBe(`${ad}/qc_2`);
  expect(mockServer.spent).toEqual(['checks', 'checks']);
  expect(screen.queryByRole('alert')).toBeNull();
});

it("reads both again at the app's own SWR setting, however soon the next click comes", async () => {
  await lose(true, {});
  mockServer.catchUp();
  mockServer.failChecks();
  const asked = await click();
  expect(asked.slice(0, 2)).toEqual([IDEAS, QUOTE]);
  expect(asked).not.toContain(START);
  expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
  expect(mockServer.spent).toEqual(['checks']);
  // The next one is about the check that failed.
  await click();
  expect(checks()[1].body.quote_hash).toBe(`${ad}/qc_2`);
  expect(mockServer.spent).toEqual(['checks', 'checks']);
});

describe('what it says about another quote', () => {
  /** One more ad is there to check, and the page has read it. */
  async function oneMore() {
    mockServer.addUnchecked('c1');
    await act(async () => {
      await commands.refresh();
    });
    await settle();
  }

  it('is over once the quote is yet another one', async () => {
    await lose(false);
    mockServer.addUnchecked('c1');
    await click();
    expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
    await oneMore();
    expect(
      screen.getByRole('button', { name: 'Check 3 ads · up to $0.30' })
    ).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is over then too when the server had refused the start', async () => {
    await open();
    mockServer.addUnchecked('c1');
    await click();
    expect(checks()).toHaveLength(1);
    expect(mockServer.spent).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
    await oneMore();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stays while the switch is off, as before', async () => {
    env.passIsCheckEnabled = false;
    await open();
    mockServer.addUnchecked('c1');
    await click();
    expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
    await oneMore();
    expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
  });
});

it('shows the number of more ads before it checks them', async () => {
  await lose(false);
  mockServer.addUnchecked('c1');
  await click();
  expect(checks()).toHaveLength(1);
  expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
  await click('Check 2 ads · up to $0.20');
  expect(mockServer.spent).toEqual(['checks']);
  expect(mockServer.cost).toBeCloseTo(0.2);
});

it('starts nothing when that check is still on its way', async () => {
  await lose(true);
  mockServer.catchUp();
  expect(await click()).not.toContain(START);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText(CHANGED)).toBeNull();
  expect(mockServer.spent).toEqual(['checks']);
});

it('also after a check of one ad alone, as its card starts it', async () => {
  await open();
  mockServer.losses.push({ answer: 'network', admitted: true });
  mockServer.slow = 'checks';
  await act(async () => {
    await commands.startChecks(`${ad}/`, {
      assetVersionId: ad,
      executionMode: 'byok',
    });
  });
  mockServer.catchUp();
  mockServer.failChecks();
  expect(await click()).not.toContain(START);
  expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
  expect(mockServer.spent).toEqual(['checks']);
});

it('asks for nothing more once the page has shown what became of it', async () => {
  await lose(true);
  mockServer.catchUp();
  mockServer.failChecks();
  await act(async () => {
    await commands.refresh();
  });
  await settle();
  expect((await click())[0]).toBe(START);
});

it('starts nothing when it cannot be read again', async () => {
  await lose(false);
  const { gateway } = mockServer;
  const quote = gateway.getMarketingIdeasChecksQuote.bind(gateway);
  gateway.getMarketingIdeasChecksQuote = async () => {
    throw new TypeError('Failed to fetch');
  };
  expect(await click()).not.toContain(START);
  expect(screen.getByRole('alert')).toHaveTextContent(UNSURE);
  gateway.getMarketingIdeasChecksQuote = quote;
  await click();
  expect(checks()[1]).toEqual(checks()[0]);
  expect(mockServer.spent).toEqual(['checks']);
});

it('sends the lost one again at once while the switch is off', async () => {
  env.passIsCheckEnabled = false;
  await lose(false);
  expect((await click())[0]).toBe(START);
  expect(checks()[1]).toEqual(checks()[0]);
});

describe('an ad whose check was ordered with its image', () => {
  const NAME = 'Check 2 ads · up to $0.20';
  /** The page has shown one on its way; then it could not start. */
  async function couldNotStart() {
    mockServer.addOrdered('c1');
    await open();
    expect(
      screen.getByRole('button', { name: 'Check 1 ad · up to $0.10' })
    ).toBeEnabled();
    mockServer.orders.push('refused');
    mockServer.finish();
    await act(async () => {
      await commands.refresh();
    });
    await settle();
  }

  it('is counted by the button once that check could not start', async () => {
    await couldNotStart();
    expect(screen.getByRole('button', { name: NAME })).toBeEnabled();
  });

  it('is asked about no more often while the switch is off', async () => {
    env.passIsCheckEnabled = false;
    await couldNotStart();
    expect(screen.queryByRole('button', { name: NAME })).toBeNull();
    expect(
      mockServer.asked.filter((request) => request.includes('/checks/quote'))
    ).toHaveLength(1);
  });
});

it('shows the new number under the refusal, though the first reading of it is lost', async () => {
  await open();
  mockServer.addUnchecked('c1');
  const { gateway } = mockServer;
  const quote = gateway.getMarketingIdeasChecksQuote.bind(gateway);
  let lost = 0;
  gateway.getMarketingIdeasChecksQuote = async (params) => {
    if (lost > 0) return quote(params);
    lost += 1;
    throw new TypeError('Failed to fetch');
  };
  await click();
  expect(lost).toBe(1);
  expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
  expect(
    screen.getByRole('button', { name: 'Check 2 ads · up to $0.20' })
  ).toBeEnabled();
  expect(mockServer.spent).toEqual([]);
});
