/**
 * @jest-environment jsdom
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { LadderCap } from '@/components/tests/LadderCap';
import { LadderRoundStart } from '@/components/tests/LadderRoundStart';
import { QuotePanelShell } from '@/components/tests/TestQuotePanel';
import env from '@/lib/env';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import type { QuoteState } from '@/hooks/tests/useTestQuote';
import type { TestInProgress } from '@/hooks/tests/useTestInProgress';
import type { RoundAnswers, RoundQuote } from '@/lib/tests/ladder-next';
import { ad, ideasDetail, photo } from '../ideas/fixtures';
import { readNamespace } from '../../locales/locale-files';

/**
 * The card that starts round N and the one that raises the cap (test ladder
 * design §5.9-§5.11, F4.4): both read what the hooks return, so the hooks are
 * driven from here.
 */
const mockPush = jest.fn();
jest.mock('next/router', () => ({
  useRouter: () => ({
    asPath: '/w/acme/p/prod_home/tests/mt_1',
    query: {},
    push: mockPush,
    replace: jest.fn(),
  }),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'OWNER' },
  }),
}));
const mockMutate = jest.fn(async () => undefined);
jest.mock('swr', () => ({
  ...jest.requireActual('swr'),
  useSWRConfig: () => ({ mutate: mockMutate }),
}));
const mockQuote = jest.fn();
jest.mock('@/hooks/tests/useTestQuote', () => ({
  ...jest.requireActual('@/hooks/tests/useTestQuote'),
  useLadderRoundQuote: (...args: unknown[]) => mockQuote(...args),
}));
const mockStart = jest.fn();
const mockRaise = jest.fn();
jest.mock('@/hooks/tests/useLadderNext', () => ({
  ...jest.requireActual('@/hooks/tests/useLadderNext'),
  useLadderRoundStart: () => ({ start: mockStart }),
  useRaiseCap: () => ({ raise: mockRaise }),
}));

const mockIdeas = jest.fn();
jest.mock('@/hooks/ideas/useIdeasProject', () => ({
  useIdeasProject: (...args: unknown[]) => mockIdeas(...args),
}));
let mockImageFailed = false;
jest.mock('@/components/workspace/useMarketingImageSource', () => ({
  useMarketingImageSource: (id: string) => ({
    imageUrl: `blob:image-${id}`,
    imageFailed: mockImageFailed,
    onImageError: jest.fn(),
  }),
}));

const IDEAS = '/w/acme/p/prod_home/ideas';
const TAKE = '/w/acme/p/prod_home/take-to-test';
const LADDER = {
  test_id: 'mt_1',
  revision: 7,
  currency: 'USD',
  rounds: [{ id: 'r_1' }],
} as unknown as MarketingLadder;

function roundQuote(over: Partial<RoundQuote> = {}): RoundQuote {
  return {
    available: true,
    unavailable_reason: null,
    plan_error: null,
    not_exportable: [],
    not_passed: [],
    test_revision: 7,
    ideas_revision: 3,
    ordinal: 2,
    kind: 'expressions',
    element: null,
    compares: 'expressions',
    metric: 'cost_per_add_to_cart',
    attribution_window: '1d_click',
    attribution_lag_days: 1,
    execution_mode: 'byok',
    question: null,
    limitations: ['Adds to cart are not orders.'],
    subjects: [
      {
        title: 'Charges in 20 minutes',
        angle_id: 'a_1',
        expression_id: 'e_1',
        combination_ids: ['c_1'],
        asset_version_ids: ['av_2', 'av_1'],
        budget: '150.00',
        expected: 12,
      },
      {
        title: 'Works with every phone',
        angle_id: 'a_1',
        expression_id: 'e_2',
        combination_ids: ['c_2'],
        asset_version_ids: ['av_3'],
        budget: '150.00',
        expected: 9,
      },
    ],
    target_cost: '8.00',
    round_budget: '300.00',
    currency: 'USD',
    duration_days: 7,
    min_adds_to_cart: 30,
    min_purchases: null,
    estimated_cost: '300.00',
    estimate_source: 'last_round',
    tier: 'enough',
    needed_budget: null,
    suggested_subjects: null,
    cap: {
      media_budget: '1200.00',
      max_small_rounds: 4,
      spent: '600.00',
      remaining_budget: '600.00',
      rounds_used: 2,
      remaining_rounds: 2,
    },
    start_date: '2026-12-14',
    end_date: '2026-12-20',
    conclusion_date: '2026-12-22',
    account_timezone: 'UTC',
    checks: {
      available: true,
      unavailable_reason: null,
      quantity: 3,
      maximum_cost: '0.30',
      currency: 'USD',
    },
    quote_hash: 'hash_1',
    ...over,
  } as unknown as RoundQuote;
}

const refresh = jest.fn(async () => undefined);
function ok(data: RoundQuote, current = true): QuoteState<RoundQuote> {
  return { kind: 'ok', data, current, refresh };
}
/** The quote hook answers like the real one: nothing to ask without answers. */
function serve(data: RoundQuote | ((a: RoundAnswers) => RoundQuote)) {
  mockQuote.mockImplementation((_id: string, answers: RoundAnswers | null) =>
    answers === null
      ? { kind: 'idle' }
      : ok(typeof data === 'function' ? data(answers) : data)
  );
}
function problemOf(code: string, params?: Record<string, unknown>) {
  return {
    type: 'about:blank',
    title: code,
    status: 409,
    detail: '',
    instance: '',
    code,
    params,
    trace_id: 't',
    retryable: false,
    field_errors: [],
  };
}
const runner = () =>
  ({ refresh: jest.fn(async () => undefined) }) as unknown as TestInProgress;

function renderStart(
  over: Partial<React.ComponentProps<typeof LadderRoundStart>> = {}
) {
  const run = runner();
  const view = render(
    <LadderRoundStart
      ladder={LADDER}
      kind="expressions"
      element={null}
      run={run}
      takeHref={TAKE}
      ideasHref={IDEAS}
      {...over}
    />
  );
  return { ...view, run };
}
const fill = (budget = '300') =>
  fireEvent.change(screen.getByLabelText('This round’s budget'), {
    target: { value: budget },
  });

beforeEach(() => {
  mockQuote.mockReset();
  mockStart.mockReset();
  mockRaise.mockReset();
  mockPush.mockReset();
  mockMutate.mockClear();
  refresh.mockClear();
});

describe('the questions', () => {
  it('is titled by the next ordinal and asks only the budget and the days', () => {
    serve(roundQuote());
    renderStart();
    expect(
      screen.getByRole('heading', { name: 'Start round 2' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('This round’s budget')).toBeInTheDocument();
    // 7 days is the default and nothing asks for a start date.
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.queryByText(/start date/i)).not.toBeInTheDocument();
  });

  it('says what is missing and asks nothing until the budget is filled', () => {
    serve(roundQuote());
    renderStart();
    expect(
      screen.getByText('Enter this round’s budget and days to see the quote.')
    ).toBeInTheDocument();
    expect(mockQuote).toHaveBeenLastCalledWith('mt_1', null, '7:0');
    expect(screen.getByTestId('take-start')).toBeDisabled();
  });

  it('asks the quote with the answers once filled and writes the cost on the button', () => {
    serve(roundQuote());
    renderStart();
    fill('300');
    expect(mockQuote).toHaveBeenLastCalledWith(
      'mt_1',
      { kind: 'expressions', round_budget: '300', duration_days: 7 },
      '7:0'
    );
    expect(
      screen.getByRole('button', { name: 'Start round 2 · at most $0.30' })
    ).toBeEnabled();
  });

  it('writes no cost when the round costs nothing', () => {
    serve(
      roundQuote({
        checks: {
          available: true,
          unavailable_reason: null,
          quantity: 0,
          maximum_cost: '0.00',
          currency: 'USD',
        },
      } as Partial<RoundQuote>)
    );
    renderStart();
    fill();
    expect(screen.getByRole('button', { name: 'Start round 2' })).toBeEnabled();
  });

  it('an elements round with no element asks nothing and says to choose one', () => {
    serve(roundQuote());
    renderStart({ kind: 'elements', element: null });
    fill();
    expect(mockQuote).toHaveBeenLastCalledWith('mt_1', null, '7:0');
    expect(
      screen.getByText('Choose what to change above first.')
    ).toBeInTheDocument();
  });

  it('an elements round sends its element and a new-claims round the claims added back', () => {
    serve(roundQuote());
    const first = renderStart({ kind: 'elements', element: 'scene' });
    fill();
    expect(mockQuote).toHaveBeenLastCalledWith(
      'mt_1',
      {
        kind: 'elements',
        round_budget: '300',
        duration_days: 7,
        element: 'scene',
      },
      '7:0'
    );
    first.unmount();
    renderStart({ kind: 'new_claims', claimIds: ['a_9'] });
    fill();
    expect(mockQuote).toHaveBeenLastCalledWith(
      'mt_1',
      {
        kind: 'new_claims',
        round_budget: '300',
        duration_days: 7,
        claim_ids: ['a_9'],
      },
      '7:0'
    );
  });

  it('reads the quote again when the user comes back to the page', () => {
    serve(roundQuote());
    renderStart();
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(mockQuote).toHaveBeenLastCalledWith('mt_1', null, '7:1');
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mockQuote).toHaveBeenLastCalledWith('mt_1', null, '7:2');
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mockQuote).toHaveBeenLastCalledWith('mt_1', null, '7:2');
    jest.restoreAllMocks();
  });
});

describe('what the quote says', () => {
  function open(data: RoundQuote = roundQuote()) {
    serve(data);
    const view = renderStart();
    fill();
    return view;
  }

  it('lists a line per group with its ads and budget', () => {
    open();
    expect(
      screen.getByText('Charges in 20 minutes · 2 ads · $150')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Works with every phone · 1 ad · $150')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Ads that haven’t passed review stay out of this round.')
    ).toBeInTheDocument();
  });

  it('opens with what the round compares, then its groups, how it is judged and the attribution on one line (M6, P3)', () => {
    open();
    const groups = screen.getByTestId('ladder-round-groups');
    const title = screen.getByText('Round 2: ways of telling');
    const line = screen.getByText(
      '2 ways of telling · judged by cost per add to cart · 1-day click'
    );
    expect(
      title.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      line.compareDocumentPosition(groups) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // No line starts in lower case on its own any more.
    expect(screen.queryByText('judged by cost per add to cart')).toBeNull();
    expect(screen.queryByText('1-day click')).toBeNull();
    expect(
      screen.getByText(/Runs December 14, 2026 to December 20, 2026/)
    ).toHaveTextContent('the result is due around December 22, 2026');
  });

  it('says it for an elements round and for one version', () => {
    open(
      roundQuote({
        kind: 'elements',
        compares: 'elements',
        metric: 'cpa',
        attribution_window: '7d_click_1d_view',
        subjects: [roundQuote().subjects[0]],
      } as Partial<RoundQuote>)
    );
    expect(screen.getByText('Round 2: elements')).toBeInTheDocument();
    expect(
      screen.getByText(
        '1 version · judged by cost per order · 7-day click or 1-day view'
      )
    ).toBeInTheDocument();
  });

  it('starts the line with a capital when there is no group to count', () => {
    open(roundQuote({ subjects: [] } as Partial<RoundQuote>));
    expect(
      screen.getByText('Judged by cost per add to cart · 1-day click')
    ).toBeInTheDocument();
  });

  it.each([
    ['enough', null, null, /should be enough to tell the groups apart/],
    ['direction', '450.00', null, /Telling them apart needs about \$450\./],
    ['rough', '900.00', 1, /needs about \$900, or compare fewer \(1\)\./],
  ] as const)('money enough: %s', (tier, needed, suggested, words) => {
    open(
      roundQuote({
        tier,
        needed_budget: needed,
        suggested_subjects: suggested,
      } as Partial<RoundQuote>)
    );
    expect(screen.getByTestId('test-verdict')).toHaveTextContent(words);
    expect(screen.getByTestId('test-verdict')).toHaveTextContent(
      tier === 'enough'
        ? 'Enough for a verdict'
        : tier === 'direction'
          ? 'Shows a direction'
          : 'Only a rough read'
    );
  });

  it('says what "enough" was estimated from', () => {
    open();
    expect(
      screen.getByText(
        '“Enough” is estimated from the last round’s actual costs.'
      )
    ).toBeInTheDocument();
  });

  it('says the whole test’s money and rounds, one round and several', () => {
    open();
    expect(
      screen.getByText(
        '$600 of the $1,200 cap spent, $600 left; 2 more rounds allowed.'
      )
    ).toBeInTheDocument();
  });

  it('says "1 more round" for one', () => {
    open(
      roundQuote({
        cap: {
          media_budget: '1200.00',
          max_small_rounds: 3,
          spent: '600.00',
          remaining_budget: '600.00',
          rounds_used: 2,
          remaining_rounds: 1,
        },
      } as Partial<RoundQuote>)
    );
    expect(screen.getByText(/1 more round allowed/)).toBeInTheDocument();
  });

  it('shows the server’s limitations word for word', () => {
    open();
    expect(
      screen.getByText('Adds to cart are not orders.')
    ).toBeInTheDocument();
  });

  it('never says goal or meets, in an adds-to-cart round or an elements one', () => {
    open();
    expect(screen.getByTestId('ladder-round-start')).not.toHaveTextContent(
      /goal|meets|达标/i
    );
  });

  it('stays readable on a phone: the button is full width and thumb high', () => {
    open();
    expect(screen.getByTestId('take-start').className).toMatch(
      /min-h-12.*w-full|w-full.*min-h-12/
    );
    expect(screen.getByTestId('ladder-round-start').className).toMatch(
      /min-w-0/
    );
  });
});

describe('when the round cannot start', () => {
  function open(over: Partial<RoundQuote>) {
    serve(roundQuote({ available: false, ...over } as Partial<RoundQuote>));
    renderStart();
    fill();
    return screen.getByTestId('test-unavailable');
  }

  it('ads_not_exportable sends to the check', () => {
    const note = open({
      unavailable_reason: 'ads_not_exportable',
      not_exportable: [{}, {}] as RoundQuote['not_exportable'],
    });
    expect(note).toHaveTextContent(
      "2 ads that passed review can't be used yet."
    );
    expect(within(note).getByRole('link')).toHaveAttribute(
      'href',
      `${IDEAS}?check=1`
    );
  });

  it.each([
    'ads_not_passed',
    'no_new_claims',
    'ideas_not_ready',
    'ladder_groups_too_few',
  ] as const)('%s says why and links to the ad ideas', (code) => {
    const note = open({ unavailable_reason: code });
    expect(within(note).getByRole('link')).toHaveAttribute('href', IDEAS);
    // White in the dark theme too, so its words are dark in both (#384).
    expect(within(note).getByRole('link')).toHaveClass(
      'text-gray-900',
      'hover:bg-gray-100'
    );
    expect(note.textContent).not.toMatch(/^error-/);
    expect(note.textContent?.length).toBeGreaterThan(20);
  });

  it('any other reason is only the reason', () => {
    const note = open({ unavailable_reason: 'plan_invalid', plan_error: 'x' });
    expect(within(note).queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ladder-cap')).not.toBeInTheDocument();
  });

  it('the start button stays off', () => {
    open({ unavailable_reason: 'no_new_claims' });
    expect(screen.getByTestId('take-start')).toBeDisabled();
  });
});

describe('starting', () => {
  function ready(data: RoundQuote = roundQuote()) {
    serve(data);
    const view = renderStart();
    fill();
    return view;
  }
  const click = () => fireEvent.click(screen.getByTestId('take-start'));

  it('sends the quote and the answers, then reads the run again and goes to the progress page', async () => {
    const data = roundQuote();
    mockStart.mockResolvedValue({ kind: 'done', data: LADDER });
    const { run } = ready(data);
    click();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(TAKE));
    expect(mockStart).toHaveBeenCalledWith({
      quote: data,
      answers: { kind: 'expressions', round_budget: '300', duration_days: 7 },
    });
    expect(run.refresh).toHaveBeenCalled();
    expect((run.refresh as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      mockPush.mock.invocationCallOrder[0]
    );
  });

  it.each(['ladder_round_quote_changed', 'stale_marketing_revision'])(
    '%s reads the ladder and the quote again and says to look again',
    async (code) => {
      mockStart.mockResolvedValue({
        kind: 'refused',
        problem: problemOf(code),
      });
      ready();
      click();
      expect(await screen.findByTestId('ladder-changed')).toBeInTheDocument();
      expect(refresh).toHaveBeenCalled();
      expect(mockMutate).toHaveBeenCalledWith([
        'marketing-ladder',
        'ws_1',
        'mt_1',
      ]);
      expect(mockPush).not.toHaveBeenCalled();
    }
  );

  it('another refusal says its reason and goes nowhere', async () => {
    mockStart.mockResolvedValue({
      kind: 'refused',
      problem: problemOf('ladder_budget_short'),
    });
    ready();
    click();
    expect(
      await screen.findByText(/more than what is left of the test/)
    ).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('no answer says so and the next click starts again', async () => {
    mockStart.mockResolvedValueOnce({ kind: 'uncertain' });
    ready();
    click();
    expect(
      await screen.findByText(
        'No answer came. Try again; it will not be done twice.'
      )
    ).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
    mockStart.mockResolvedValueOnce({ kind: 'done', data: LADDER });
    click();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(TAKE));
    expect(mockStart).toHaveBeenCalledTimes(2);
  });

  it('no answer reads the ladder and the run again, in case the round did start (M10)', async () => {
    mockStart.mockResolvedValueOnce({ kind: 'uncertain' });
    const { run } = ready();
    click();
    await screen.findByText(
      'No answer came. Try again; it will not be done twice.'
    );
    await waitFor(() =>
      expect(mockMutate).toHaveBeenCalledWith([
        'marketing-ladder',
        'ws_1',
        'mt_1',
      ])
    );
    expect(run.refresh).toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('a second click before the first is answered starts nothing more', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mockStart.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    ready();
    click();
    click();
    expect(mockStart).toHaveBeenCalledTimes(1);
    finish({ kind: 'done', data: LADDER });
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
  });

  it('does not start from an old quote', () => {
    serve(roundQuote());
    mockQuote.mockImplementation((_id: string, answers: unknown) =>
      answers === null ? { kind: 'idle' } : ok(roundQuote(), false)
    );
    renderStart();
    fill();
    expect(screen.getByTestId('take-start')).toBeDisabled();
  });
});

/** One passed ad a start refuses, with why (`MarketingTestRefusedAd`). */
type Refused = RoundQuote['not_exportable'][number];
type Code = Refused['reasons'][number]['code'];
const refusedAd = (id: string, ...codes: Code[]): Refused => ({
  asset_version_id: id,
  status: 'draft',
  reasons: codes.map((code) => ({ code })),
});
/** The quote of a round these ads keep from starting. */
const heldBack = (ads: Refused[], over: Partial<RoundQuote> = {}) =>
  roundQuote({
    available: false,
    unavailable_reason: 'ads_not_exportable',
    not_exportable: ads,
    ...over,
  });

describe('passed ads that cannot be used, while the switch is off', () => {
  it('says how many in the quote and sends to the check before downloading', () => {
    serve(
      heldBack([
        refusedAd('av_1', 'photo_unavailable'),
        refusedAd('av_3', 'pass_outdated'),
      ])
    );
    renderStart();
    fill();
    expect(screen.getByTestId('test-unavailable').innerHTML).toBe(
      '<p class="min-w-0 flex-1 basis-48">2 ads that passed review can\'t be used yet. Do the check before downloading first.</p>' +
        `<a class="btn btn-sm min-h-11 bg-white text-gray-900 hover:bg-gray-100" href="${IDEAS}?check=1">Check them</a>`
    );
  });

  it('says it under the button when the start is refused, and reads nothing again', async () => {
    serve(roundQuote());
    mockStart.mockResolvedValue({
      kind: 'refused',
      problem: problemOf('ads_not_exportable', {
        ads: [refusedAd('av_1', 'photo_unavailable')],
      }),
    });
    const { run } = renderStart();
    fill();
    fireEvent.click(screen.getByTestId('take-start'));
    expect((await screen.findByRole('alert')).outerHTML).toBe(
      '<div class="space-y-2" role="alert">' +
        '<p class="text-sm text-red-700 dark:text-red-300">These ads can\'t be downloaded yet. First check the facts, the product\'s look and the check results they rely on; remake the ads that need it.</p>' +
        `<a class="btn btn-sm min-h-11" href="${IDEAS}?check=1">Check them</a></div>`
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(mockMutate).not.toHaveBeenCalled();
    expect(run.refresh).not.toHaveBeenCalled();

    // The next quote says it too: the refusal stays until something is typed.
    serve(heldBack([refusedAd('av_1', 'photo_unavailable')]));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(screen.getByTestId('test-unavailable')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fill('301');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('passed ads that cannot be used, while passing is checking (#383)', () => {
  const PHOTOS = '/w/acme/p/prod_home/profile#product-photos';
  const IN_LADDER = {
    ...LADDER,
    product_id: 'prod_home',
    source_project_id: 'mp_ideas',
  } as MarketingLadder;
  const readIdeas = jest.fn(async () => undefined);
  const detailWith = (extra: Parameters<typeof ideasDetail>[0] = {}) =>
    ideasDetail({
      ads: [ad('av_1', 'c1'), ad('av_2', 'c2'), ad('av_3', 'c3')],
      ...extra,
    });
  const serveIdeas = (
    detail: ReturnType<typeof ideasDetail> | undefined,
    isLoading = false
  ) =>
    mockIdeas.mockReturnValue({
      detail,
      isLoading,
      failed: !detail && !isLoading,
      refresh: readIdeas,
    });
  /** Each row as it is read: the picture's name, then what is said of it. */
  const rowsOf = (list: HTMLElement) =>
    within(list)
      .getAllByRole('listitem')
      .map((row) => [
        within(row).getByRole('img').getAttribute('aria-label'),
        row.textContent,
      ]);
  const PHOTO =
    "It uses a product photo that isn't confirmed or has expired: confirm the photo, or reject it";
  const REDO =
    "It can't be used any more: reject it, and make a new one if you still want this ad";
  /** The ideas are read again with each quote that names ads. */
  const read = () => act(async () => undefined);
  const open = async (
    over: Partial<React.ComponentProps<typeof LadderRoundStart>> = {}
  ) => {
    const view = renderStart({ ladder: IN_LADDER, ...over });
    fill();
    await read();
    return view;
  };
  const theList = () => screen.getByTestId('ladder-left-out');
  const ALL_FOUR = [
    refusedAd('av_1', 'photo_unverified'),
    refusedAd('av_2', 'pass_outdated', 'facts_unverified'),
    refusedAd('av_3', 'check_failed'),
    refusedAd('av_9', 'image_blocked'),
  ];

  beforeEach(() => {
    env.testLadderEnabled = true;
    env.passIsCheckEnabled = true;
    mockImageFailed = false;
    mockIdeas.mockReset();
    readIdeas.mockClear();
    serveIdeas(detailWith());
  });
  afterEach(() => {
    env.testLadderEnabled = false;
    env.passIsCheckEnabled = false;
  });

  it('refuses to start and lists each ad, what it lacks and what to do', async () => {
    serve(heldBack(ALL_FOUR));
    await open();
    expect(theList()).toHaveAttribute('role', 'note');
    expect(theList()).toHaveTextContent(
      "4 ads that passed review can't be used yet:"
    );
    // The last ad is not in the ideas any more: its picture still has a name.
    expect(rowsOf(theList())).toEqual([
      ['Ad image', REDO],
      ['Rain or shine.', 'No check result yet: check it, or reject it'],
      [
        'Set it once.',
        'Changed since you passed it: confirm the pass again, or reject it',
      ],
      ['Plug in. Go to bed.', PHOTO],
    ]);
    const links = within(theList()).getAllByRole('link');
    expect(
      links.map((link) => [link.textContent, link.getAttribute('href')])
    ).toEqual([
      ['Sort them out on the ideas page', IDEAS],
      ['Confirm the photo', PHOTOS],
    ]);
    // On white in the dark theme too, so dark in both (U117).
    for (const link of links)
      expect(link).toHaveClass(
        'min-h-11',
        'bg-white',
        'text-gray-900',
        'hover:bg-gray-100'
      );
    expect(screen.getByTestId('take-start')).toBeDisabled();
    expect(screen.queryByTestId('test-unavailable')).toBeNull();
    expect(screen.getByTestId('ladder-round-start').textContent).not.toMatch(
      /av_|mp_|[a-z]_[a-z]|check before download/
    );
    expect(document.querySelector('a[href*="check=1"]')).toBeNull();
    expect(mockIdeas).toHaveBeenLastCalledWith('mp_ideas', true);
  });

  it('asks nobody to check an ad again whose check has no certain result (U120)', async () => {
    const ads = [
      refusedAd('av_1', 'check_uncertain', 'pass_outdated'),
      refusedAd('av_2', 'check_uncertain', 'image_blocked'),
      refusedAd('av_3', 'check_uncertain', 'check_failed'),
    ];
    const UNCERTAIN =
      "Its check result isn't certain yet: look again in a little while";
    serve(heldBack(ads));
    const view = await open();
    expect(rowsOf(theList())).toEqual([
      ['Set it once.', REDO],
      ['Plug in. Go to bed.', `${UNCERTAIN}, or reject it`],
      ['Rain or shine.', `${UNCERTAIN}, or reject it`],
    ]);
    view.unmount();

    const kind = 'rerun_top_two';
    serve(heldBack(ads, { kind }));
    await open({ kind });
    expect(
      rowsOf(theList())
        .slice(1)
        .map(([, sentence]) => sentence)
    ).toEqual([UNCERTAIN, UNCERTAIN]);
  });

  describe('of pictures the round carries as they were frozen (U109)', () => {
    const CANNOT =
      "This round carries this very image, but it can't be used any more, and a new one can't take its place. Choose another next step; if there is none, end this test and start a new one with new images.";
    const CHANGED_BACK =
      "This round carries this very image, but the product facts it uses have changed since, and a new image can't take its place. Change them back in the product profile to go on, or end this test.";
    const FROZEN = [
      CANNOT,
      'No check result yet: check it',
      'Changed since you passed it: confirm the pass again',
      "It uses a product photo that isn't confirmed or has expired: confirm the photo",
    ];
    const says = () => rowsOf(theList()).map(([, sentence]) => sentence);
    const subject = (...ids: string[]) =>
      ({ asset_version_ids: ids }) as RoundQuote['subjects'][number];

    it.each(['claims', 'expressions', 'elements'] as const)(
      'offers neither a reject nor a new image for the top two again (%s)',
      async (compares) => {
        const kind = 'rerun_top_two';
        const subjects = [subject('av_1', 'av_2'), subject('av_3', 'av_9')];
        serve(heldBack(ALL_FOUR, { kind, compares, subjects }));
        const view = await open({ kind });
        expect(says()).toEqual(FROZEN);
        view.unmount();

        serve(roundQuote({ kind, compares, subjects }));
        mockStart.mockResolvedValue({
          kind: 'refused',
          problem: problemOf('ads_not_exportable', { ads: ALL_FOUR }),
        });
        await open({ kind });
        fireEvent.click(screen.getByTestId('take-start'));
        expect(await screen.findByRole('alert')).toBe(theList());
        expect(says()).toEqual(FROZEN);
      }
    );

    it('tells the original of a round that compares elements from its versions', async () => {
      const ads = [
        refusedAd('av_1', 'image_blocked'),
        refusedAd('av_2', 'image_blocked'),
        refusedAd('av_3', 'pass_outdated'),
        refusedAd('av_9', 'image_blocked'),
      ];
      const round = {
        kind: 'elements',
        compares: 'elements',
        subjects: [subject('av_1'), subject('av_2'), subject('av_3')],
      } as const;
      const expected = [
        ['Plug in. Go to bed.', CANNOT],
        ['Set it once.', REDO],
        // No group has it: a picture of the original that left the ideas.
        ['Ad image', CANNOT],
        [
          'Rain or shine.',
          'Changed since you passed it: confirm the pass again, or reject it',
        ],
      ];
      serve(heldBack(ads, round as unknown as Partial<RoundQuote>));
      const view = await open({ kind: 'elements', element: 'scene' });
      expect(rowsOf(theList())).toEqual(expected);
      view.unmount();

      serve(roundQuote(round as unknown as Partial<RoundQuote>));
      mockStart.mockResolvedValue({
        kind: 'refused',
        problem: problemOf('ads_not_exportable', { ads }),
      });
      await open({ kind: 'elements', element: 'scene' });
      fireEvent.click(screen.getByTestId('take-start'));
      expect(await screen.findByRole('alert')).toBe(theList());
      expect(rowsOf(theList())).toEqual(expected);
    });

    it('says to change the facts back only where that is all it takes (U123)', async () => {
      const kind = 'rerun_top_two';
      serve(
        heldBack(
          [
            refusedAd('av_1', 'facts_changed', 'check_outdated'),
            refusedAd('av_2', 'ideas_changed', 'photo_unverified'),
            refusedAd('av_3', 'facts_changed', 'facts_removed'),
          ],
          { kind }
        )
      );
      await open({ kind });
      expect(rowsOf(theList())).toEqual([
        ['Plug in. Go to bed.', CHANGED_BACK],
        // No page offers its earlier copy to be changed back.
        ['Set it once.', CANNOT],
        ['Rain or shine.', CANNOT],
      ]);
    });
  });

  it.each(['expressions', 'rerun_top_two'] as const)(
    'asks for nothing while a check is still running (%s)',
    async (kind) => {
      const running = 'Its check is still running: wait for the result';
      const carried = kind === 'rerun_top_two';
      serve(
        heldBack([
          refusedAd('av_1', 'check_in_progress'),
          refusedAd('av_2', 'image_check_in_progress', 'check_missing'),
          refusedAd('av_3', 'image_check_in_progress', 'pass_outdated'),
          refusedAd('av_9', 'check_in_progress', 'image_blocked'),
        ])
      );
      await open({ kind });
      expect(rowsOf(theList())).toEqual([
        ['Ad image', expect.stringMatching(/can't be used any more/)],
        ['Plug in. Go to bed.', running],
        [
          'Set it once.',
          `No check result yet: check it${carried ? '' : ', or reject it'}`,
        ],
        ['Rain or shine.', running],
      ]);
    }
  );

  it('asks to confirm a photo that only expired, not one that was rejected', async () => {
    const held = {
      ads: [
        ad('av_1', 'c1', {
          status: 'needs_redo',
          reasons: [{ code: 'photo_unavailable' }],
          photo_ids: ['ph_1'],
        }),
      ],
    };
    const gone = { status: 'unavailable', unavailable_reason: 'expired' };
    serve(heldBack([refusedAd('av_1', 'photo_unavailable')]));
    serveIdeas(
      detailWith({ ...held, photos: [photo('ph_1', gone as object)] })
    );
    const view = await open();
    expect(rowsOf(theList())).toEqual([['Plug in. Go to bed.', PHOTO]]);
    view.unmount();

    serveIdeas(
      detailWith({ ...held, photos: [photo('ph_1', { status: 'rejected' })] })
    );
    await open();
    expect(rowsOf(theList())).toEqual([['Plug in. Go to bed.', REDO]]);
    expect(within(theList()).getAllByRole('link')).toHaveLength(1);
  });

  it('sends to the photo of an ad the ideas cannot tell of, never to a new image (U110)', async () => {
    serveIdeas(undefined);
    serve(
      heldBack([
        refusedAd('av_1', 'photo_unavailable'),
        refusedAd('av_2', 'photo_unavailable', 'facts_changed'),
      ])
    );
    await open();
    expect(rowsOf(theList())).toEqual([
      ['Ad image', REDO],
      ['Ad image', PHOTO],
    ]);
    expect(
      within(theList()).getByRole('link', { name: 'Confirm the photo' })
    ).toHaveAttribute('href', PHOTOS);
  });

  it('says nothing of an ad until the ideas are read, which may change what to do', async () => {
    serveIdeas(undefined, true);
    serve(heldBack([refusedAd('av_1', 'photo_unavailable')]));
    await open();
    expect(theList()).toHaveTextContent(
      "1 ad that passed review can't be used"
    );
    expect(within(theList()).queryByRole('listitem')).toBeNull();
    expect(within(theList()).getByRole('status')).toHaveTextContent(
      'Loading the ad ideas'
    );
    expect(within(theList()).getAllByRole('link')).toHaveLength(1);
    // The first reading is on its way already.
    expect(readIdeas).not.toHaveBeenCalled();
  });

  it('still names an ad whose picture did not load', async () => {
    mockImageFailed = true;
    serve(heldBack([refusedAd('av_1', 'check_missing')]));
    await open();
    expect(
      within(theList()).getByRole('img', { name: 'Plug in. Go to bed.' })
    ).toBeInTheDocument();
  });

  it('reads the ideas again with each new quote that names ads', async () => {
    let held = heldBack([refusedAd('av_1', 'pass_outdated')]);
    serve(() => held);
    await open();
    expect(readIdeas).toHaveBeenCalledTimes(1);
    fill('301');
    await read();
    expect(readIdeas).toHaveBeenCalledTimes(1);
    held = heldBack([refusedAd('av_1', 'pass_outdated')]);
    fill('302');
    await read();
    expect(readIdeas).toHaveBeenCalledTimes(2);
  });

  it('lists the ads a refused start names, until the next quote', async () => {
    let now = roundQuote();
    serve(() => now);
    mockStart.mockResolvedValue({
      kind: 'refused',
      problem: problemOf('ads_not_exportable', {
        ads: [refusedAd('av_3', 'check_missing')],
      }),
    });
    await open();
    fireEvent.click(screen.getByTestId('take-start'));
    expect(await screen.findByRole('alert')).toBe(theList());
    expect(rowsOf(theList())).toEqual([
      ['Rain or shine.', 'No check result yet: check it, or reject it'],
    ]);
    // The quote on the page is older than the refusal.
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));

    // A quote that cannot be read says nothing of the ads.
    mockQuote.mockReturnValue({
      kind: 'problem',
      problem: problemOf('internal_error'),
      current: true,
      refresh,
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(theList()).toHaveAttribute('role', 'alert');

    serve(() => now);
    now = heldBack([refusedAd('av_3', 'check_missing')]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    // Said once, by the quote.
    expect(theList()).toHaveAttribute('role', 'note');
    expect(screen.queryByRole('alert')).toBeNull();

    now = roundQuote();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(screen.queryByTestId('ladder-left-out')).toBeNull();
    expect(screen.getByTestId('take-start')).toBeEnabled();
  });

  it('reads the ideas once for a refusal, however often the page is drawn', async () => {
    serve(roundQuote());
    mockStart.mockResolvedValue({
      kind: 'refused',
      problem: problemOf('ads_not_exportable', {
        ads: [refusedAd('av_3', 'check_missing')],
      }),
    });
    await open();
    fireEvent.click(screen.getByTestId('take-start'));
    await screen.findByRole('alert');
    await read();
    const times = readIdeas.mock.calls.length;
    // Coming back draws the page anew; this quote is the one it had.
    const same = mockQuote.mock.results.at(-1)!.value as unknown;
    mockQuote.mockReturnValue(same);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(screen.getByRole('alert')).toBe(theList());
    expect(readIdeas).toHaveBeenCalledTimes(times);
  });

  it('says it once when the quote named the ads before the refusal came', async () => {
    let now = roundQuote();
    let answer: (value: unknown) => void = () => undefined;
    serve(() => now);
    mockStart.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open();
    fireEvent.click(screen.getByTestId('take-start'));
    const ads = [refusedAd('av_3', 'check_missing')];
    now = heldBack(ads);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      answer({
        kind: 'refused',
        problem: problemOf('ads_not_exportable', { ads }),
      });
    });
    expect(theList()).toHaveAttribute('role', 'note');
  });

  it.each([
    ['no list of ads', undefined],
    ['an empty one', { ads: [] }],
  ])('says a refusal in one sentence when it gives %s', async (_, params) => {
    serve(roundQuote());
    mockStart.mockResolvedValue({
      kind: 'refused',
      problem: problemOf('ads_not_exportable', params),
    });
    await open();
    fireEvent.click(screen.getByTestId('take-start'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("These ads can't be used yet.");
    expect(within(alert).queryByRole('list')).toBeNull();
    expect(
      within(alert).getByRole('link', {
        name: 'Sort them out on the ideas page',
      })
    ).toHaveAttribute('href', IDEAS);
  });

  it('says it in one sentence when the quote names no ad', async () => {
    serve(heldBack([]));
    await open();
    const note = screen.getByTestId('test-unavailable');
    expect(note).toHaveTextContent("These ads can't be used yet.");
    expect(within(note).queryByRole('list')).toBeNull();
    expect(
      within(note).getByRole('link', {
        name: 'Sort them out on the ideas page',
      })
    ).toHaveAttribute('href', IDEAS);
    expect(within(note).getByRole('link')).toHaveClass('text-gray-900');
  });

  it('asks for no ideas while no ad is held back', async () => {
    serve(roundQuote());
    await open();
    expect(mockIdeas).not.toHaveBeenCalled();
  });
});

describe('raising the cap from the start card', () => {
  const short = (over: Partial<RoundQuote> = {}) =>
    roundQuote({
      available: false,
      unavailable_reason: 'ladder_budget_short',
      ...over,
    } as Partial<RoundQuote>);

  it.each([
    ['ladder_budget_short', null],
    ['ladder_rounds_used_up', null],
    ['plan_invalid', 'small_round_budget_exceeds_media_budget'],
  ] as const)('opens under %s (%s)', (reason, planError) => {
    serve(short({ unavailable_reason: reason, plan_error: planError }));
    renderStart();
    fill();
    expect(screen.getByTestId('ladder-cap')).toBeInTheDocument();
  });

  it('says the round is over the cap for the plan error', () => {
    serve(
      short({
        unavailable_reason: 'plan_invalid',
        plan_error: 'small_round_budget_exceeds_media_budget',
      })
    );
    renderStart();
    fill();
    expect(
      screen.getByText(/This round’s budget is more than the test’s total cap/)
    ).toBeInTheDocument();
  });

  it('is not there while the round can start', () => {
    serve(roundQuote());
    renderStart();
    fill();
    expect(screen.queryByTestId('ladder-cap')).not.toBeInTheDocument();
  });

  it('reopening prefills from the quote on screen now, not the one that opened it first', () => {
    const first = short();
    const open = roundQuote();
    const second = short({
      unavailable_reason: 'ladder_rounds_used_up',
      cap: {
        media_budget: '2000.00',
        max_small_rounds: 5,
        spent: '1900.00',
        remaining_budget: '100.00',
        rounds_used: 5,
        remaining_rounds: 0,
      },
    } as Partial<RoundQuote>);
    let shown = first;
    serve(() => shown);
    renderStart();
    fill('300');
    expect(screen.getByLabelText('Most rounds')).toHaveValue(4);
    shown = open;
    fill('100');
    expect(screen.queryByTestId('ladder-cap')).not.toBeInTheDocument();
    shown = second;
    fill('300');
    // 1,900 spent + 300 = 2,200; one more round than 5.
    expect(
      screen.getByLabelText('Total budget for the whole test')
    ).toHaveValue('2200');
    expect(screen.getByLabelText('Most rounds')).toHaveValue(6);
  });

  it('raising reads the quote again and keeps saying the cap is raised', async () => {
    mockRaise.mockResolvedValue({
      kind: 'done',
      data: {
        media_budget: '1500',
        max_small_rounds: 4,
        spent: '600.00',
        remaining_budget: '900.00',
        rounds_used: 2,
        remaining_rounds: 2,
      },
    });
    const before = short();
    const after = roundQuote();
    serve(() => (mockRaise.mock.calls.length > 0 ? after : before));
    renderStart();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Raise the cap' }));
    expect(
      await screen.findByText('The cap is now $1,500 over at most 4 rounds.')
    ).toBeInTheDocument();
    // The quote is available now, and the sentence has not gone with the problem.
    expect(screen.queryByTestId('test-unavailable')).not.toBeInTheDocument();
    expect(
      screen.getByText('The cap is now $1,500 over at most 4 rounds.')
    ).toBeInTheDocument();
  });
});

describe('LadderCap', () => {
  const quote = (over: Partial<RoundQuote> = {}) =>
    roundQuote({
      available: false,
      unavailable_reason: 'ladder_budget_short',
      ...over,
    } as Partial<RoundQuote>);
  const renderCap = (data = quote(), roundBudget = '300') =>
    render(
      <LadderCap ladder={LADDER} quote={data} roundBudget={roundBudget} />
    );
  const budgetField = () =>
    screen.getByLabelText('Total budget for the whole test');
  const roundsField = () => screen.getByLabelText('Most rounds');

  it('fills the budget with what is spent plus this round, whole units up', () => {
    renderCap(quote(), '650.50');
    // 600 spent + 650.50 = 1250.50, over the current 1,200, up to 1251.
    expect(budgetField()).toHaveValue('1251');
    expect(roundsField()).toHaveValue(4);
  });

  it('never goes under the current budget, and adds one round when they are used up', () => {
    renderCap(quote({ unavailable_reason: 'ladder_rounds_used_up' }), '100');
    expect(budgetField()).toHaveValue('1200');
    expect(roundsField()).toHaveValue(5);
  });

  it('reads the plan error as a short budget', () => {
    renderCap(
      quote({
        unavailable_reason: 'plan_invalid',
        plan_error: 'small_round_budget_exceeds_media_budget',
      }),
      '900'
    );
    expect(budgetField()).toHaveValue('1500');
    expect(roundsField()).toHaveValue(4);
  });

  it('is prefilled once and keeps what the user typed', () => {
    const view = renderCap();
    fireEvent.change(budgetField(), { target: { value: '2000' } });
    view.rerender(
      <LadderCap ladder={LADDER} quote={quote()} roundBudget="9000" />
    );
    expect(budgetField()).toHaveValue('2000');
  });

  it('explains itself, and the note is optional and at most 1000 characters', () => {
    renderCap();
    expect(
      screen.getByText(
        'Raising the cap is recorded; rounds already started don’t change.'
      )
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Note (optional)')).toHaveAttribute(
      'maxlength',
      '1000'
    );
    expect(roundsField()).toHaveAttribute('min', '1');
    expect(roundsField()).toHaveAttribute('max', '20');
  });

  it('the button costs nothing and is full width and thumb high on a phone', () => {
    renderCap();
    const button = screen.getByRole('button', { name: 'Raise the cap' });
    expect(button.className).toMatch(/min-h-11/);
    expect(button.className).toMatch(/w-full/);
  });

  it('raises with the ladder’s revision, the budget, the rounds and the note', async () => {
    mockRaise.mockResolvedValue({
      kind: 'done',
      data: {
        media_budget: '1500.00',
        max_small_rounds: 6,
        spent: '600.00',
        remaining_budget: '900.00',
        rounds_used: 2,
        remaining_rounds: 4,
      },
    });
    renderCap();
    fireEvent.change(budgetField(), { target: { value: '1500' } });
    fireEvent.change(roundsField(), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), {
      target: { value: 'more room' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Raise the cap' }));
    expect(
      await screen.findByText('The cap is now $1,500 over at most 6 rounds.')
    ).toHaveAttribute('role', 'status');
    expect(mockRaise).toHaveBeenCalledWith({
      revision: 7,
      mediaBudget: '1500',
      maxRounds: 6,
      note: 'more room',
    });
  });

  it('says "1 round" for one', async () => {
    mockRaise.mockResolvedValue({
      kind: 'done',
      data: {
        media_budget: '1500.00',
        max_small_rounds: 1,
        spent: '0.00',
        remaining_budget: '1500.00',
        rounds_used: 0,
        remaining_rounds: 1,
      },
    });
    renderCap();
    fireEvent.click(screen.getByRole('button', { name: 'Raise the cap' }));
    expect(
      await screen.findByText('The cap is now $1,500 over at most 1 round.')
    ).toBeInTheDocument();
  });

  it.each([
    ['cap_below_spent', /can.t go below what is already spent/],
    ['cap_lowered', /can only go up/],
    ['cap_not_raised', /Raise the total budget or the number of rounds/],
  ])('%s says its reason', async (code, words) => {
    mockRaise.mockResolvedValue({ kind: 'refused', problem: problemOf(code) });
    renderCap();
    fireEvent.click(screen.getByRole('button', { name: 'Raise the cap' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.queryByText(/The cap is now/)).not.toBeInTheDocument();
  });

  it('a stale revision reads the ladder again and says the page changed', async () => {
    mockRaise.mockResolvedValue({
      kind: 'refused',
      problem: problemOf('stale_marketing_revision'),
    });
    renderCap();
    fireEvent.click(screen.getByRole('button', { name: 'Raise the cap' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The content changed. Refresh and retry.'
    );
    expect(mockMutate).toHaveBeenCalledWith([
      'marketing-ladder',
      'ws_1',
      'mt_1',
    ]);
  });

  it('no answer says so', async () => {
    mockRaise.mockResolvedValue({ kind: 'uncertain' });
    renderCap();
    fireEvent.click(screen.getByRole('button', { name: 'Raise the cap' }));
    expect(
      await screen.findByText(
        'No answer came. Try again; it will not be done twice.'
      )
    ).toBeInTheDocument();
  });

  it('will not send a budget that is not money or rounds outside 1 to 20', () => {
    renderCap();
    const button = screen.getByRole('button', { name: 'Raise the cap' });
    fireEvent.change(budgetField(), { target: { value: 'lots' } });
    expect(button).toBeDisabled();
    fireEvent.change(budgetField(), { target: { value: '1500' } });
    expect(button).toBeEnabled();
    fireEvent.change(roundsField(), { target: { value: '21' } });
    expect(button).toBeDisabled();
    fireEvent.change(roundsField(), { target: { value: '0' } });
    expect(button).toBeDisabled();
  });
});

describe('QuotePanelShell button words', () => {
  const quote: QuoteState<{
    available: boolean;
    checks: { maximum_cost: string; quantity: number };
  }> = {
    kind: 'ok',
    current: true,
    refresh,
    data: { available: true, checks: { maximum_cost: '0.30', quantity: 3 } },
  };
  const shell = (extra: Record<string, unknown> = {}) =>
    render(
      <QuotePanelShell
        quote={quote}
        idle="idle"
        ready
        starting={false}
        onStart={jest.fn()}
        ideasHref={IDEAS}
        {...extra}
      >
        {() => null}
      </QuotePanelShell>
    );

  it('keeps today’s words when it is not given any', () => {
    shell();
    expect(screen.getByTestId('take-start')).toHaveTextContent(
      'Start the test · at most $0.30'
    );
  });

  it('uses the words it is given', () => {
    shell({ startLabel: (cost: string) => `Go ${cost}`, startFreeLabel: 'Go' });
    expect(screen.getByTestId('take-start')).toHaveTextContent('Go $0.30');
  });
});

describe('copy', () => {
  const en = readNamespace('en', 'tests');
  const zh = readNamespace('zh-CN', 'tests');
  const keys = Array.from(en.keys()).filter(
    (key) =>
      key.startsWith('ladder-round-start-') || key.startsWith('ladder-cap-')
  );
  it('has both languages for every new key and no goal in the start card', () => {
    expect(keys.length).toBeGreaterThan(25);
    for (const key of keys.filter((k) => k.startsWith('ladder-round-start-'))) {
      expect(zh.get(key)).toBeTruthy();
      expect(String(en.get(key))).not.toMatch(/goal|meets/i);
      expect(String(zh.get(key))).not.toMatch(/达标/);
    }
  });
});
