/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { SWRConfig } from 'swr';
import { IdeasPage } from '@/components/ideas/IdeasPage';
import env from '@/lib/env';
import { PaidServer, type Loss } from '../../hooks/ideas/paid-server';
import { ad, ideasDetail, product } from './fixtures';

/**
 * A paid start the server may have taken, but whose answer was lost, is not
 * read as refused: the next click sends the same command again, or none. The
 * page, its hooks and the gateway are real; `PaidServer` stands behind them.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({ asPath: '/w/acme/p/prod_home/ideas', query: {} }),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
let mockServer: PaidServer;
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockServer.gateway,
}));
jest.mock('@/components/workspace/useMarketingImageSource', () => ({
  useMarketingImageSource: (id: string) => ({
    imageUrl: `blob:image-${id}`,
    imageFailed: false,
    preview: { error: null, mutate: jest.fn() },
    onImageError: jest.fn(),
  }),
}));
jest.mock('@/lib/domain-client/upload-deps', () => ({
  useBlobTransferClient: () => ({ downloadBlob: jest.fn() }),
}));
jest.mock('@/hooks/products/useWorkspaceProducts', () => ({
  useWorkspaceProducts: () => ({ refresh: jest.fn() }),
}));
jest.mock('@/hooks/external-creatives/useExternalCreatives', () => ({
  useExternalCreatives: () => ({ phase: 'idle', creatives: [] }),
}));

const UNSURE = /^Couldn't confirm whether that (went through|started)\./;
const STARTED = /^Started\. The new image/;

let cache: Map<string, unknown>;
function Page({ children }: { children?: ReactNode }) {
  return (
    <SWRConfig
      value={{
        provider: () => cache as never,
        dedupingInterval: 0,
        focusThrottleInterval: 0,
      }}
    >
      {children ?? <IdeasPage product={product()} />}
    </SWRConfig>
  );
}

/** As opened, or as come back to from another page of the product. */
async function open() {
  const view = render(<Page />);
  await screen.findByRole('heading', { level: 2, name: /claims/ });
  return view;
}

const claim = (number: number) =>
  screen.getByRole('region', { name: new RegExp(`^Claim ${number}`) });
/** Opens the edit screen of the first ad. */
const edit = () =>
  press('Edit', () => within(claim(1)).getAllByTestId('ad-card')[0]);
/** The place of the ad that was not made (`c6`). */
const failedAd = () => within(claim(3)).getAllByTestId('ad-card')[1];

async function press(name: string | RegExp, where = () => document.body) {
  const button = await waitFor(() => {
    const found = within(where()).getByRole('button', { name });
    expect(found).toBeEnabled();
    return found;
  });
  await act(async () => {
    fireEvent.click(button);
  });
}

/** Lets every answer that is on its way arrive, and what it asks for in turn. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

/** The page reads the ideas again, as it does when its tab is looked at. */
async function lookAgain() {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await settle();
}

interface Command {
  operation: 'checks' | 'planning' | 'image';
  /** Every click it takes to start it, from the page as it is opened. */
  start: () => Promise<void>;
  /** The click that sends it, where the page stands after a lost answer. */
  again: () => Promise<void>;
}

const COMMANDS: Record<string, Command> = {
  'checking the ads': {
    operation: 'checks',
    start: () => press('Check 2 ads · up to $0.04'),
    again: () => press('Check 2 ads · up to $0.04'),
  },
  'another claim': {
    operation: 'planning',
    start: () => press('Think of another claim · up to $0.08'),
    again: () => press('Think of another claim · up to $0.08'),
  },
  'another way of telling': {
    operation: 'planning',
    start: () => press('Another way of telling · up to $0.08', () => claim(1)),
    again: () => press('Another way of telling · up to $0.08', () => claim(1)),
  },
  'an image': {
    operation: 'image',
    start: async () => {
      await press('Try again', failedAd);
      await press('Try again · up to $0.04', failedAd);
    },
    again: () => press('Try again · up to $0.04', failedAd),
  },
};

beforeEach(() => {
  window.scrollTo = jest.fn();
  cache = new Map();
  mockServer = new PaidServer(
    ideasDetail({
      ads: [
        ad('av_1', 'c1', {
          reasons: [{ code: 'check_missing', fact_ids: [], finding_ids: [] }],
        }),
        ad('av_2', 'c2', {
          reasons: [{ code: 'check_missing', fact_ids: [], finding_ids: [] }],
        }),
      ],
      pending: [{ combination_id: 'c6', state: 'failed' }],
    })
  );
});

const LOST: Array<Loss['answer']> = [502, 503, 504, 'network'];

describe.each(Object.entries(COMMANDS))('%s', (_, command) => {
  const { operation } = command;
  const sent = () =>
    waitFor(() => expect(mockServer.starts).not.toHaveLength(0));

  it.each(LOST)(
    'whose start did not arrive (%s) is sent again as the same command',
    async (answer) => {
      mockServer.losses.push({ answer, admitted: false });
      await open();
      await command.start();
      expect(await screen.findByText(UNSURE)).toBeInTheDocument();
      expect(mockServer.spent).toEqual([]);

      await command.again();
      await waitFor(() => expect(mockServer.spent).toEqual([operation]));
      const [first, second, ...more] = mockServer.starts;
      expect(second).toEqual(first);
      expect(more).toEqual([]);
    }
  );

  it.each(LOST)(
    'whose answer was lost (%s) shows as on its way, and is not paid for twice',
    async (answer) => {
      mockServer.losses.push({ answer, admitted: true });
      await open();
      await command.start();
      await sent();
      // Read again without being asked: the page shows it on its way.
      const shown = {
        checks: () => within(claim(1)).findAllByText('Still being checked…'),
        planning: () => screen.findByText(/^An idea is still being drafted\./),
        image: () => within(claim(3)).findByText('Making this ad…'),
      };
      expect(await shown[operation]()).toBeTruthy();
      expect(mockServer.spent).toEqual([operation]);
    }
  );

  it('refused for a reason is over: the next click is a new command', async () => {
    mockServer.refusals.push([409, 'guardrail_exceeded']);
    await open();
    await command.start();
    await sent();
    expect(screen.queryByText(UNSURE)).toBeNull();
    await command.start();
    await waitFor(() => expect(mockServer.spent).toEqual([operation]));
    const [refused, next] = mockServer.intents(operation);
    expect(next).not.toBe(refused);
  });
});

/** Taken by the server, which was still at it when the page read the ideas again. */
const lose = (admitted = true) => {
  mockServer.losses.push({ answer: 504, admitted });
  mockServer.showsRuns = false;
};

describe('an image whose answer was lost', () => {
  const MAKE = 'Try again · up to $0.04';
  const AGAIN = 'Make it again · up to $0.04';

  async function loseImage(admitted = true) {
    lose(admitted);
    await open();
    await press('Try again', failedAd);
    await press(MAKE, failedAd);
    await screen.findByText(UNSURE);
  }

  /** Each way back to the first button after the answer was lost. */
  const BACK: Record<string, () => Promise<void>> = {
    'a cancel': async () => {
      await loseImage();
      await press('Cancel', failedAd);
      await press('Try again', failedAd);
    },
    'leaving the page': async () => {
      await loseImage();
      cleanup();
      await open();
      await press('Try again', failedAd);
    },
    'leaving the edit screen': async () => {
      lose();
      await open();
      await edit();
      await press('Make it again as it is');
      await press(AGAIN);
      await screen.findByText(UNSURE);
      await press('← Back to the ad ideas');
      await edit();
      await press('Make it again as it is');
    },
  };
  it.each(Object.entries(BACK))(
    'though it was started, says so when it is asked for again after %s',
    async (_, back) => {
      await back();
      expect(await screen.findByText(STARTED)).toBeInTheDocument();
      expect(screen.queryByText(/^Nothing is spent until/)).toBeNull();
      expect(mockServer.starts).toHaveLength(1);
      expect(mockServer.spent).toEqual(['image']);
    }
  );

  it('that came out before the page was read again is shown, not made again', async () => {
    await loseImage();
    await press('Cancel', failedAd);
    mockServer.finishImages();
    mockServer.showsRuns = true;
    await press('Try again', failedAd);
    // Its place is no longer the one of an ad that was not made.
    await waitFor(() =>
      expect(within(claim(3)).queryByText(/Try again/)).toBeNull()
    );
    expect(mockServer.starts).toHaveLength(1);
  });

  it('that has come out and been shown can be made again, as a new image', async () => {
    lose();
    await open();
    await edit();
    await press('Make it again as it is');
    await press(AGAIN);
    await screen.findByText(UNSURE);
    mockServer.finishImages();
    mockServer.showsRuns = true;
    await lookAgain();
    await press('← Back to the ad ideas');
    await edit();
    await press('Make it again as it is');
    expect(
      await screen.findByText(/^Nothing is spent until you click\./)
    ).toBeInTheDocument();
    await press(AGAIN);
    await waitFor(() => expect(mockServer.spent).toEqual(['image', 'image']));
    expect(new Set(mockServer.intents('image')).size).toBe(2);
  });

  it('and that did not arrive is sent again as the same start after a cancel', async () => {
    await loseImage(false);
    await press('Cancel', failedAd);
    await press('Try again', failedAd);
    // The page says so before the click, and the click repeats the first one.
    expect(await screen.findByText(UNSURE)).toBeInTheDocument();
    await press(MAKE, failedAd);
    await waitFor(() => expect(mockServer.spent).toEqual(['image']));
    const [first, ...later] = mockServer.starts;
    expect(later).toEqual([first]);
  });

  it('leaves the page as it is when the ideas cannot be read again either', async () => {
    mockServer.losses.push({ answer: 504, admitted: true });
    await open();
    await press('Try again', failedAd);
    mockServer.readFails = 1;
    await press(MAKE, failedAd);
    expect(await screen.findByText(UNSURE)).toBeInTheDocument();
    await settle();
    expect(screen.queryByText("Couldn't load the ad ideas.")).toBeNull();
    await press(MAKE, failedAd);
    expect(
      await within(claim(3)).findByText('Making this ad…')
    ).toBeInTheDocument();
    expect(mockServer.spent).toEqual(['image']);
    const [first, ...later] = mockServer.starts;
    expect(later).toEqual([first]);
  });

  it('that did not come out can be made again, as a new image', async () => {
    await loseImage();
    await press('Cancel', failedAd);
    mockServer.showsRuns = true;
    mockServer.failImages();
    await lookAgain();
    await press('Try again', failedAd);
    expect(
      await screen.findByText(/^Nothing is spent until you click\./)
    ).toBeInTheDocument();
    await press(MAKE, failedAd);
    await waitFor(() => expect(mockServer.spent).toEqual(['image', 'image']));
    expect(new Set(mockServer.intents('image')).size).toBe(2);
  });
});

it('an image that was started is not started again while the page still waits to be read', async () => {
  await open();
  await edit();
  await press('Make it again as it is');
  let read = () => {};
  mockServer.slowRead = new Promise<void>((resolve) => (read = resolve));
  await press('Make it again · up to $0.04');
  await waitFor(() => expect(mockServer.spent).toEqual(['image']));

  await press('← Back to the ad ideas');
  await edit();
  await press('Make it again as it is');
  expect(await screen.findByText(STARTED)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Make it again/ })).toBeNull();
  expect(mockServer.starts).toHaveLength(1);

  // Read by now: asking once more is asking for one more image.
  mockServer.slowRead = null;
  read();
  await settle();
  await press('← Back to the ad ideas');
  await edit();
  await press('Make it again as it is');
  await press('Make it again · up to $0.04');
  await waitFor(() => expect(mockServer.spent).toEqual(['image', 'image']));
  expect(new Set(mockServer.intents('image')).size).toBe(2);
});

it('a claim is drafted once, though it was finished before the next click', async () => {
  lose();
  await open();
  const add = () => press('Think of another claim · up to $0.08');
  await add();
  await screen.findByText(UNSURE);
  mockServer.showsRuns = true;
  mockServer.finishDraft();
  await lookAgain();
  await add();
  await waitFor(() => expect(mockServer.starts).toHaveLength(2));
  expect(mockServer.starts[1]).toEqual(mockServer.starts[0]);
  expect(mockServer.spent).toEqual(['planning']);
  // That settled it: one more click is one more claim.
  await add();
  await waitFor(() =>
    expect(mockServer.spent).toEqual(['planning', 'planning'])
  );
});

it('the ads are checked once, though the check had failed before the next click', async () => {
  lose();
  await open();
  const check = () => press('Check 2 ads · up to $0.04');
  await check();
  await screen.findByText(UNSURE);
  mockServer.showsRuns = true;
  mockServer.failChecks();
  await lookAgain();
  await check();
  await waitFor(() => expect(mockServer.starts).toHaveLength(2));
  expect(mockServer.starts[1]).toEqual(mockServer.starts[0]);
  expect(mockServer.spent).toEqual(['checks']);
  // That settled it, and the page shows what the check came to, not the
  // answer the first click would have got.
  await settle();
  expect(screen.queryByText('Still being checked…')).toBeNull();
  await check();
  await waitFor(() => expect(mockServer.spent).toEqual(['checks', 'checks']));
});

/** The number of an image has its automatic check in it (design 2026-12-18 §5.8). */
describe('an image while passing is checking (#383)', () => {
  const MAKE = 'Try again · up to $0.06 (check included)';
  const DEARER = 'Try again · up to $0.13 (check included)';
  const CHECKED = /^Started\. The new image is checked automatically/;
  const CHANGED = /^The cost or the automatic check changed\./;
  const paths = () => mockServer.starts.map((start) => start.path);

  beforeEach(() => {
    env.testLadderEnabled = true;
    env.passIsCheckEnabled = true;
  });
  afterEach(() => {
    env.testLadderEnabled = false;
    env.passIsCheckEnabled = false;
  });

  async function quote() {
    await open();
    await press('Try again', failedAd);
    await within(failedAd()).findByRole('button', { name: MAKE });
  }
  /** Started, and nobody answered; the server was still at it, or never got it. */
  async function loseImage(admitted: boolean) {
    lose(admitted);
    await quote();
    await press(MAKE, failedAd);
    await screen.findByText(UNSURE);
  }
  /** Leaves the page and comes back to the same button. */
  async function comeBack() {
    cleanup();
    await open();
    await press('Try again', failedAd);
  }

  it('is started once, under the quote its button shows', async () => {
    await quote();
    expect(mockServer.starts).toEqual([]);
    const [button] = within(failedAd()).getAllByRole('button', { name: MAKE });
    // A double click.
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(
      await within(claim(3)).findByText('Making this ad…')
    ).toBeInTheDocument();
    expect(mockServer.spent).toEqual(['image']);
    expect(paths()).toEqual(['marketing/ideas/mp_secret/image-runs']);
  });

  it.each(LOST)(
    'whose answer was lost (%s) is sent again as the same command',
    async (answer) => {
      mockServer.losses.push({ answer, admitted: false });
      await quote();
      await press(MAKE, failedAd);
      await screen.findByText(UNSURE);
      await lookAgain();
      await press(MAKE, failedAd);
      await waitFor(() => expect(mockServer.spent).toEqual(['image']));
      const [first, ...later] = mockServer.starts;
      expect(later).toEqual([first]);
    }
  );

  it('that the server took is not paid for twice, though the price changed before the next click', async () => {
    await loseImage(true);
    mockServer.checkMaximum = '0.09';
    await lookAgain();
    await press(MAKE, failedAd);
    expect(await screen.findByText(CHECKED)).toBeInTheDocument();
    const [first, ...later] = mockServer.starts;
    expect(later).toEqual([first]);
    expect(mockServer.spent).toEqual(['image']);
  });

  it('says so when it is asked for again from the page as it was left', async () => {
    await loseImage(true);
    mockServer.checkMaximum = '0.09';
    await comeBack();
    expect(await screen.findByText(CHECKED)).toBeInTheDocument();
    expect(mockServer.starts).toHaveLength(1);
  });

  it('that did not arrive shows its own number again, and then the new one', async () => {
    await loseImage(false);
    mockServer.checkMaximum = '0.09';
    await comeBack();
    // What was confirmed, and may be on its way: the click repeats that.
    expect(await screen.findByText(UNSURE)).toBeInTheDocument();
    await press(MAKE, failedAd);
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(mockServer.spent).toEqual([]);

    await press(DEARER, failedAd);
    expect(await screen.findByText(CHECKED)).toBeInTheDocument();
    const [first, again, next] = mockServer.starts;
    expect(again).toEqual(first);
    expect(next.intent).not.toBe(first.intent);
    expect(next.body.preview_id).toBe(first.body.preview_id);
    expect(next.body.quote_hash).not.toBe(first.body.quote_hash);
    expect(mockServer.spent).toEqual(['image']);
    expect(mockServer.starts).toHaveLength(3);
  });

  it('says that nothing was started when the new number does not come', async () => {
    await quote();
    mockServer.checkMaximum = '0.09';
    mockServer.quoteFails.push([0, '']);
    await press(MAKE, failedAd);
    expect(await within(failedAd()).findByRole('alert')).toHaveTextContent(
      /^The cost or the automatic check changed, so nothing was started\. Try again\.$/
    );
    expect(screen.queryByText(UNSURE)).toBeNull();
    expect(mockServer.spent).toEqual([]);
    await press('Try again', failedAd);
    await press(DEARER, failedAd);
    await waitFor(() => expect(mockServer.spent).toEqual(['image']));
  });

  it('is still made when its check became impossible, once the user has seen why', async () => {
    await quote();
    mockServer.noCheck = 'credential_required';
    await press(MAKE, failedAd);
    await screen.findByText(CHANGED);
    expect(
      screen.getByText(/^This image can't be checked automatically: Checking/)
    ).toBeInTheDocument();
    expect(mockServer.spent).toEqual([]);
    mockServer.showsRuns = false;
    await press('Try again · up to $0.04', failedAd);
    expect(await screen.findByText(STARTED)).toHaveTextContent(
      'as a draft that needs checking'
    );
    expect(mockServer.spent).toEqual(['image']);
  });

  it.each([
    [409, 'pass_is_check_off', /^This can't be done right now\./],
    [504, 'gateway_timeout', /^The service took too long to answer\./],
    [0, '', /^Couldn't confirm whether that went through\./],
  ])(
    'whose quote does not come (%s) costs nothing, and can be asked for again',
    async (status, code, says) => {
      mockServer.quoteFails.push([status, code]);
      await open();
      await press('Try again', failedAd);
      expect(await within(failedAd()).findByRole('alert')).toHaveTextContent(
        says
      );
      expect(
        within(failedAd()).queryByRole('button', { name: /up to/ })
      ).toBeNull();
      await press('Try again', failedAd);
      await within(failedAd()).findByRole('button', { name: MAKE });
      expect(mockServer.starts).toEqual([]);
    }
  );
});
