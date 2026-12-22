/**
 * @jest-environment jsdom
 */
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { SWRConfig, useSWRConfig } from 'swr';
import { LadderNextRound } from '@/components/tests/LadderNextRound';
import { useNamedAds } from '@/hooks/tests/useNamedAds';
import { IDEAS_POLL_MS, ideasProjectKey } from '@/hooks/ideas/useIdeasProject';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import type { TestInProgress } from '@/hooks/tests/useTestInProgress';
import env from '@/lib/env';
import type { NextKind, RoundQuote } from '@/lib/tests/ladder-next';
import { ad, ideasDetail, photo } from '../ideas/fixtures';

/**
 * The ads that keep a later round from starting (#383), with the real hooks:
 * the card above the start reads the same ideas as the list does, so what one
 * of them reads the other shows. SWR is set as the workspace pages set it.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({
    pathname: '/w/[slug]/p/[productId]/tests/[testId]',
    asPath: '/w/acme/p/prod_home/tests/mt_1',
    query: {},
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'OWNER' },
  }),
}));
const mockGateway = {
  getMarketingIdeas: jest.fn(),
  getMarketingLadderRoundQuote: jest.fn(),
  getMarketingLadderGenerationQuote: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));
jest.mock('@/components/workspace/useMarketingImageSource', () => ({
  useMarketingImageSource: (id: string) => ({
    imageUrl: `blob:image-${id}`,
    imageFailed: false,
    onImageError: jest.fn(),
  }),
}));

type Refused = RoundQuote['not_exportable'][number];
type Code = Refused['reasons'][number]['code'];
/** The ads that are held back, with why; every other one may leave. */
type Held = Record<string, Code[]>;
type Extra = Parameters<typeof ideasDetail>[0];

const ok = (data: unknown) => ({ kind: 'ok' as const, data });
const refused = (code: string) => ({
  kind: 'problem' as const,
  problem: {
    type: 'about:blank',
    title: code,
    status: 503,
    detail: '',
    instance: '',
    code,
    trace_id: 't',
    retryable: false,
    field_errors: [],
  },
});
const because = (codes: Code[]) => codes.map((code) => ({ code }));

const ideasWith = (held: Held, extra: Extra = {}) =>
  ideasDetail({
    ads: ['av_1', 'av_2', 'av_3'].map((id, at) =>
      ad(id, `c${at + 1}`, {
        status: held[id] ? 'draft' : 'exportable',
        reasons: because(held[id] ?? []),
        photo_ids: id === 'av_1' ? ['ph_1'] : [],
      })
    ),
    pending: [],
    ...extra,
  });
const quoteWith = (held: Held) => {
  const ads = Object.entries(held);
  return {
    available: ads.length === 0,
    unavailable_reason: ads.length > 0 ? 'ads_not_exportable' : null,
    plan_error: null,
    not_exportable: ads.map(([id, codes]) => ({
      asset_version_id: id,
      status: 'draft',
      reasons: because(codes),
    })),
    not_passed: [],
    ordinal: 2,
    metric: 'cost_per_add_to_cart',
    limitations: [],
    subjects: [],
    currency: 'USD',
    duration_days: 7,
    tier: null,
    cap: { remaining_budget: '600.00', remaining_rounds: 2 },
    conclusion_date: '2026-12-29',
    checks: {
      available: true,
      unavailable_reason: null,
      quantity: 3,
      maximum_cost: '0.30',
      currency: 'USD',
    },
    quote_hash: 'hash_1',
  } as unknown as RoundQuote;
};
/** What the server says from now on: of the ideas, and in the quote. */
const serveIdeas = (held: Held, extra?: Extra) =>
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(ideasWith(held, extra)));
const serveQuote = (held: Held) =>
  mockGateway.getMarketingLadderRoundQuote.mockImplementation(async () =>
    ok(quoteWith(held))
  );

const expired = photo('ph_1', {
  status: 'unavailable',
  unavailable_reason: 'expired',
  asset_version_ids: ['av_1'],
});
const LADDER = {
  test_id: 'mt_1',
  revision: 7,
  product_id: 'prod_home',
  source_project_id: 'mp_ideas',
  currency: 'USD',
  rounds: [
    {
      id: 'r_1',
      ordinal: 1,
      compares: 'claims',
      top_two: ['g_a', 'g_b'],
      groups: [
        { id: 'g_a', label: 'Plug in at night', combination_ids: ['c1'] },
        { id: 'g_b', label: 'Safe outside', combination_ids: ['c3'] },
        { id: 'g_c', label: 'No tripped breakers', combination_ids: ['c5'] },
      ],
    },
  ],
} as unknown as MarketingLadder;
const IDEAS = '/w/acme/p/prod_home/ideas';

/** Reads the ideas again, as the pictures card does every few seconds. */
let readIdeas: () => Promise<unknown>;
function Reader() {
  const { mutate } = useSWRConfig();
  readIdeas = () => mutate(ideasProjectKey('ws_1', 'mp_ideas'));
  return null;
}
async function open(step: NextKind) {
  render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        revalidateOnFocus: false,
        errorRetryInterval: 10,
      }}
    >
      <Reader />
      <LadderNextRound
        ladder={LADDER}
        step={step}
        run={{ refresh: jest.fn() } as unknown as TestInProgress}
        takeHref="/w/acme/p/prod_home/take-to-test"
        ideasHref={IDEAS}
      />
    </SWRConfig>
  );
  await settle();
  fireEvent.change(screen.getByLabelText('This round’s budget'), {
    target: { value: '300' },
  });
  await waitFor(() => expect(quotes()).toBe(1));
  await settle();
}
/** Long enough for what a reading or an answer sets off to be asked for. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
const again = async () => {
  await act(async () => {
    await readIdeas();
  });
  await settle();
};
const comeBack = async () => {
  fireEvent.focus(window);
  await settle();
};
const quotes = () => mockGateway.getMarketingLadderRoundQuote.mock.calls.length;
const reads = () => mockGateway.getMarketingIdeas.mock.calls.length;
const rows = () =>
  within(screen.getByTestId('ladder-left-out'))
    .getAllByRole('listitem')
    .map((row) => [
      within(row).getByRole('img').getAttribute('aria-label'),
      row.textContent,
    ]);
const startButton = () => screen.getByTestId('take-start');

const PHOTO =
  "It uses a product photo that isn't confirmed or has expired: confirm the photo, or reject it";
const REDO =
  "It can't be used any more: reject it, and make a new one if you still want this ad";
const RUNNING = 'Its check is still running: wait for the result';

beforeEach(() => {
  jest.clearAllMocks();
  env.testLadderEnabled = true;
  env.passIsCheckEnabled = true;
  mockGateway.getMarketingLadderGenerationQuote.mockResolvedValue(
    refused('internal_error')
  );
});
afterEach(() => {
  env.testLadderEnabled = false;
  env.passIsCheckEnabled = false;
});

describe('a reading of the ideas that is refused', () => {
  it.each(['new_claims', 'expressions', 'rerun_top_two'] as const)(
    'leaves what the list says of an ad as it was (%s)',
    async (step) => {
      serveIdeas({ av_1: ['photo_unavailable'] }, { photos: [expired] });
      serveQuote({ av_1: ['photo_unavailable'] });
      await open(step);
      const says = step === 'rerun_top_two' ? PHOTO.split(',')[0] : PHOTO;
      expect(rows()).toEqual([['Plug in. Go to bed.', says]]);

      mockGateway.getMarketingIdeas.mockResolvedValue(
        refused('internal_error')
      );
      serveQuote({ av_1: ['photo_unavailable'], av_2: ['check_missing'] });
      const before = reads();
      await comeBack();
      expect(reads()).toBeGreaterThan(before);
      expect(rows()).toEqual([
        ['Set it once.', expect.stringMatching(/^No check result yet/)],
        ['Plug in. Go to bed.', says],
      ]);
      expect(
        screen.getByRole('link', { name: 'Confirm the photo' })
      ).toBeInTheDocument();
      // An old reading is no news: it asks for no quote.
      expect(quotes()).toBe(2);
    }
  );

  it('keeps the claims that can be added back', async () => {
    serveIdeas({});
    serveQuote({});
    await open('new_claims');
    expect(screen.getByLabelText('No tripped breakers')).toBeInTheDocument();
    mockGateway.getMarketingIdeas.mockResolvedValue(refused('internal_error'));
    await again();
    expect(screen.getByLabelText('No tripped breakers')).toBeInTheDocument();
  });

  it('takes the claims away while the switch is off, as before', async () => {
    env.passIsCheckEnabled = false;
    serveIdeas({});
    serveQuote({});
    await open('new_claims');
    expect(screen.getByLabelText('No tripped breakers')).toBeInTheDocument();
    mockGateway.getMarketingIdeas.mockResolvedValue(refused('internal_error'));
    await again();
    expect(screen.queryByLabelText('No tripped breakers')).toBeNull();
  });
});

it('leaves the refused reading of the pictures card alone while the switch is off', async () => {
  env.passIsCheckEnabled = false;
  serveIdeas({});
  serveQuote({});
  await open('expressions');
  mockGateway.getMarketingIdeas.mockResolvedValue(refused('internal_error'));
  const before = reads();
  await again();
  // Not tried again by itself.
  expect(reads()).toBe(before + 1);
});

describe('an ad the quote names that changes in the ideas (U112)', () => {
  it.each(['expressions', 'rerun_top_two'] as const)(
    'asks for one new quote once its check has finished (%s)',
    async (step) => {
      serveIdeas({ av_1: ['check_in_progress'] });
      serveQuote({ av_1: ['check_in_progress'] });
      await open(step);
      expect(rows()).toEqual([['Plug in. Go to bed.', RUNNING]]);
      expect(quotes()).toBe(1);

      serveIdeas({});
      serveQuote({});
      await again();
      expect(quotes()).toBe(2);
      expect(screen.queryByTestId('ladder-left-out')).toBeNull();
      expect(startButton()).toBeEnabled();
    }
  );

  it('notices by itself that the check has finished', async () => {
    // Nothing else on this card reads the ideas.
    serveIdeas({ av_1: ['check_in_progress'] });
    serveQuote({ av_1: ['check_in_progress'] });
    await open('rerun_top_two');
    serveIdeas({});
    serveQuote({});
    await waitFor(() => expect(startButton()).toBeEnabled(), {
      timeout: IDEAS_POLL_MS + 1_500,
    });
    expect(quotes()).toBe(2);
  }, 10_000);

  it('asks for no second quote while one is on its way', async () => {
    serveIdeas({ av_1: ['check_in_progress'] });
    serveQuote({ av_1: ['check_in_progress'] });
    await open('expressions');
    serveIdeas({});
    mockGateway.getMarketingLadderRoundQuote.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return ok(quoteWith({}));
    });
    fireEvent.focus(window);
    await again();
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(quotes()).toBe(2);
  });

  it('asks again though the ideas were read before the quote came', async () => {
    serveIdeas({});
    mockGateway.getMarketingLadderRoundQuote.mockResolvedValueOnce(
      ok(quoteWith({ av_1: ['check_in_progress'] }))
    );
    serveQuote({});
    await open('expressions');
    await settle();
    expect(quotes()).toBe(2);
    expect(startButton()).toBeEnabled();
  });

  it('asks once, not on and on, when the quote does not agree with the ideas', async () => {
    serveIdeas({});
    serveQuote({ av_1: ['check_in_progress'] });
    await open('expressions');
    await settle();
    await settle();
    expect(quotes()).toBe(2);
    await again();
    expect(quotes()).toBe(2);
  });

  it('asks for nothing when another ad changes, or none', async () => {
    serveIdeas({ av_1: ['pass_outdated'] });
    serveQuote({ av_1: ['pass_outdated'] });
    await open('expressions');
    await again();
    serveIdeas({ av_1: ['pass_outdated'], av_3: ['check_missing'] });
    await again();
    expect(quotes()).toBe(1);
  });

  it('asks for one quote when the user comes back to a change', async () => {
    serveIdeas({ av_1: ['pass_outdated'], av_2: ['pass_outdated'] });
    serveQuote({ av_1: ['pass_outdated'], av_2: ['pass_outdated'] });
    await open('rerun_top_two');
    serveIdeas({ av_2: ['pass_outdated'] });
    serveQuote({ av_2: ['pass_outdated'] });
    await comeBack();
    await settle();
    expect(quotes()).toBe(2);
    expect(rows()).toHaveLength(1);
  });

  it('asks for nothing while the switch is off', async () => {
    env.passIsCheckEnabled = false;
    serveIdeas({ av_1: ['check_in_progress'] });
    serveQuote({ av_1: ['check_in_progress'] });
    await open('new_claims');
    expect(screen.getByTestId('test-unavailable')).toBeInTheDocument();
    expect(reads()).toBe(1);
    serveIdeas({});
    await again();
    expect(quotes()).toBe(1);
  });
});

it('reads the ideas again with a new quote that names the same ads for the same reasons', async () => {
  serveIdeas({ av_1: ['photo_unavailable'] }, { photos: [expired] });
  serveQuote({ av_1: ['photo_unavailable'] });
  await open('new_claims');
  expect(rows()).toEqual([['Plug in. Go to bed.', PHOTO]]);
  // The photo was rejected elsewhere: renewing it is no longer a way.
  serveIdeas(
    { av_1: ['photo_unavailable'] },
    { photos: [{ ...expired, status: 'rejected', unavailable_reason: null }] }
  );
  await comeBack();
  expect(rows()).toEqual([['Plug in. Go to bed.', REDO]]);
  expect(quotes()).toBe(2);
});

it('goes by the newest list, though the ideas read for an older one come last', async () => {
  const named = (held: Held) => quoteWith(held).not_exportable;
  const onChanged = jest.fn();
  serveIdeas({ av_1: ['check_missing'] });
  const { rerender } = renderHook(
    ({ ads }) => useNamedAds('mp_ideas', ads, onChanged),
    {
      initialProps: { ads: named({ av_1: ['check_missing'] }) },
      wrapper: ({ children }) => (
        <SWRConfig value={{ provider: () => new Map() }}>
          <Reader />
          {children}
        </SWRConfig>
      ),
    }
  );
  await settle();

  let arrives: () => void = () => undefined;
  mockGateway.getMarketingIdeas.mockReturnValueOnce(
    new Promise((resolve) => {
      arrives = () => resolve(ok(ideasWith({ av_2: ['check_in_progress'] })));
    })
  );
  rerender({ ads: named({ av_2: ['check_in_progress'] }) });
  await settle();
  serveIdeas({ av_3: ['check_in_progress'] });
  rerender({ ads: named({ av_3: ['check_in_progress'] }) });
  await settle();
  await act(async () => arrives());
  await settle();
  expect(onChanged).not.toHaveBeenCalled();

  // The check of the ad it names now is over, which it has to hear.
  serveIdeas({});
  await again();
  expect(onChanged).toHaveBeenCalledTimes(1);
});
