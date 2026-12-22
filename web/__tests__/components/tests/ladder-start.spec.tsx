/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { SWRConfig } from 'swr';
import { LadderQuotePanel } from '@/components/tests/LadderQuote';
import { TakeToTest } from '@/components/tests/TakeToTest';
import env from '@/lib/env';
import { ad, ideasDetail, photo, product } from '../ideas/fixtures';
import type { UseLadderQuote } from '@/hooks/tests/useTestQuote';
import { readNamespace } from '../../locales/locale-files';
import type { LadderQuote } from '@/lib/tests/ladder-start';

/**
 * The ladder's start page (test ladder design §5.3, §5.9, §5.11): the quote
 * side for round 1, which compares claims, and the page around it.
 */
const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('next/router', () => ({
  useRouter: () => ({
    asPath: '/w/acme/p/prod_home/take-to-test',
    query: {},
    push: mockPush,
    replace: mockReplace,
  }),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'OWNER' },
  }),
}));

const mockGateway = {
  getMarketingIdeas: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
  listMarketingTests: jest.fn(),
  getMarketingTestQuote: jest.fn(),
  getMarketingLadderQuote: jest.fn(),
  startMarketingLadder: jest.fn(),
  getMarketingTest: jest.fn(),
  getMarketingRound: jest.fn(),
  getMarketingLadder: jest.fn(),
  completeMarketingTestStart: jest.fn(),
  cancelMarketingTest: jest.fn(),
  downloadMarketingHandoff: jest.fn(),
  retryMarketingHandoff: jest.fn(),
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

const ROUNDS: LadderQuote['rounds'] = [
  {
    ordinal: 1,
    compares: 'claims',
    groups: 2,
    metric: 'cost_per_add_to_cart',
    attribution_window: '1d_click',
    budget: '600.00',
    days_to_result: 9,
  },
  {
    ordinal: 2,
    compares: 'expressions',
    groups: 3,
    metric: 'cost_per_add_to_cart',
    attribution_window: '1d_click',
    budget: '900.00',
    days_to_result: 9,
  },
  {
    ordinal: 3,
    compares: 'elements',
    groups: 3,
    metric: 'cpa',
    attribution_window: '7d_click_1d_view',
    budget: '1800.00',
    days_to_result: 16,
  },
];

function ladderQuote(extra: Partial<LadderQuote> = {}): LadderQuote {
  return {
    available: true,
    unavailable_reason: null,
    plan_error: null,
    not_exportable: [],
    ideas_revision: 3,
    execution_mode: 'byok',
    question: 'Which of these 2 buying claims brings adds to cart cheapest?',
    limitations: [
      'Ads are not split at random, so Meta may favour one claim.',
      'Cost per add to cart is not cost per order.',
    ],
    subjects: [
      {
        angle_id: 'a1',
        title: 'Plug in at night and forget about it',
        combination_ids: ['c1'],
        asset_version_ids: ['av_1'],
        budget: '300.00',
        expected_adds_to_cart: 24,
      },
      {
        angle_id: 'a2',
        title: 'Safe outdoors',
        combination_ids: ['c3'],
        asset_version_ids: ['av_3'],
        budget: '300.00',
        expected_adds_to_cart: 24,
      },
    ],
    target_cost: '40.00',
    round_budget: '600.00',
    currency: 'USD',
    duration_days: 7,
    adds_to_cart_tracked: true,
    metric: 'cost_per_add_to_cart',
    min_adds_to_cart: 20,
    estimated_cost_per_add_to_cart: '10.00',
    tier: 'enough',
    needed_budget: null,
    suggested_subjects: null,
    rounds: ROUNDS,
    media_budget: '3300.00',
    default_media_budget: '3300.00',
    max_small_rounds: 3,
    start_date: '2026-11-26',
    end_date: '2026-12-02',
    conclusion_date: '2026-12-05',
    account_timezone: 'UTC',
    attribution_window: '1d_click',
    attribution_lag_days: 2,
    landing_page: 'https://acmecharge.example/home',
    landing_page_source: 'product_link',
    checks: {
      available: true,
      unavailable_reason: null,
      quantity: 4,
      maximum_cost: '0.24',
      currency: 'USD',
    },
    quote_hash: 'a'.repeat(64),
    ...extra,
  } as LadderQuote;
}

function okState(data: LadderQuote, current = true): UseLadderQuote {
  return { kind: 'ok', data, current, refresh: jest.fn() };
}

function renderPanel(
  quote: UseLadderQuote,
  props: { ready?: boolean; starting?: boolean; onStart?: () => void } = {}
) {
  return render(
    <LadderQuotePanel
      quote={quote}
      ready={props.ready ?? true}
      starting={props.starting ?? false}
      onStart={props.onStart ?? jest.fn()}
      checkHref="/w/acme/p/prod_home/check"
      ideasHref="/w/acme/p/prod_home/ideas"
    />
  );
}

describe('ladder quote panel', () => {
  it('says whether round 1 is enough and what each claim may bring', () => {
    renderPanel(okState(ladderQuote()));
    const verdict = within(screen.getByTestId('test-verdict'));
    expect(verdict.getByText('Enough for a verdict')).toBeInTheDocument();
    expect(
      screen.getByText(/Round 1's money should be enough/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Each claim may bring about 24 adds to cart/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/at least 20 adds to cart per claim/)
    ).toBeInTheDocument();
  });

  it('writes no add-to-cart numbers when judged by click-through rate', () => {
    renderPanel(
      okState(ladderQuote({ metric: 'ctr', min_adds_to_cart: null }))
    );
    expect(screen.getByTestId('test-verdict')).toBeInTheDocument();
    expect(screen.queryByText(/may bring about/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/A verdict needs at least/)
    ).not.toBeInTheDocument();
  });

  it('reads the expected adds and the tier body as two complete sentences', () => {
    renderPanel(okState(ladderQuote()));
    expect(screen.getByTestId('test-verdict')).toHaveTextContent(
      "Each claim may bring about 24 adds to cart. Round 1's money should be enough to tell the claims apart."
    );
  });

  it.each(['en', 'zh-CN'])(
    'keeps the full stop of the verdict sentence in the %s string',
    (locale) => {
      const strings = readNamespace(locale, 'tests');
      const stop = locale === 'en' ? '.' : '\u3002';
      for (const key of ['ladder-adds-expected', 'ladder-adds-expected_one']) {
        expect(String(strings.get(key)).endsWith(stop)).toBe(true);
      }
    }
  );

  it('writes no minimum when the quote has none, but keeps the expected adds', () => {
    renderPanel(okState(ladderQuote({ min_adds_to_cart: null })));
    expect(screen.getByText(/Each claim may bring about/)).toBeInTheDocument();
    expect(screen.queryByText(/at least/)).not.toBeInTheDocument();
  });

  it('shows what is needed and a suggestion when the money is short', () => {
    renderPanel(
      okState(
        ladderQuote({
          tier: 'rough',
          needed_budget: '1200.00',
          suggested_subjects: 2,
        })
      )
    );
    expect(screen.getByText('Only a rough read')).toBeInTheDocument();
    expect(screen.getByTestId('test-needed')).toHaveTextContent('$1,200');
    expect(
      screen.getByText(/with 2 of them, each would get/)
    ).toBeInTheDocument();
  });

  it('never says orders in the schedule sentence', () => {
    renderPanel(okState(ladderQuote()));
    const schedule = screen.getByText(/Runs 7 days/);
    expect(schedule).toHaveTextContent(/waits 2 days for Meta/);
    expect(schedule.textContent).not.toMatch(/orders/);
    expect(screen.getByText(/Result expected on/)).toBeInTheDocument();
  });

  it('writes step 2 as one ad set per claim, the same budget, no Advantage+, 1-day click', () => {
    renderPanel(okState(ladderQuote()));
    const step = screen.getByText(/one ad set per claim/);
    expect(step).toHaveTextContent(/same budget/);
    expect(step).toHaveTextContent(/\$600/);
    expect(step).toHaveTextContent(/Advantage\+/);
    expect(step).not.toHaveTextContent(/1-day click/);
    const attribution = screen.getByText(
      'Use 1-day click attribution, and export the report with it too.'
    );
    expect(attribution).toHaveClass('font-semibold');
  });

  it('lists the limitations as they came', () => {
    renderPanel(okState(ladderQuote()));
    expect(
      screen.getByText("What this round can't tell you")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Ads are not split at random, so Meta may favour one claim.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText('Cost per add to cart is not cost per order.')
    ).toBeInTheDocument();
  });

  it.each([
    'no_passed_ads',
    'passed_claims_too_few',
    'ideas_not_ready',
  ] as const)('sends %s back to the ad ideas', (reason) => {
    renderPanel(
      okState(
        ladderQuote({
          available: false,
          unavailable_reason: reason,
          tier: null,
        })
      )
    );
    const note = within(screen.getByTestId('test-unavailable'));
    expect(note.getByRole('link')).toHaveAttribute(
      'href',
      '/w/acme/p/prod_home/ideas'
    );
    expect(note.getByRole('link')).toBeInTheDocument();
    // White in the dark theme too, so its words are dark in both (#384).
    expect(note.getByRole('link')).toHaveClass(
      'text-gray-900',
      'hover:bg-gray-100'
    );
  });

  it('says the ads that passed review cannot be used yet, and links to the check', () => {
    renderPanel(
      okState(
        ladderQuote({
          available: false,
          unavailable_reason: 'ads_not_exportable',
          not_exportable: [
            { asset_version_id: 'av_1', status: 'draft', reasons: [] },
            { asset_version_id: 'av_3', status: 'needs_redo', reasons: [] },
          ],
        })
      )
    );
    const note = within(screen.getByTestId('test-unavailable'));
    expect(
      note.getByText(/2 ads that passed review can't be used yet/)
    ).toBeInTheDocument();
    expect(note.getByRole('link')).toHaveAttribute(
      'href',
      '/w/acme/p/prod_home/check'
    );
  });

  it('says round 1 is over the cap when the plan is invalid for that reason', () => {
    renderPanel(
      okState(
        ladderQuote({
          available: false,
          unavailable_reason: 'plan_invalid',
          plan_error: 'small_round_budget_exceeds_media_budget',
        })
      )
    );
    expect(
      screen.getByText(/Round 1's budget is more than the total cap/)
    ).toBeInTheDocument();
  });

  it('says nothing for a missing landing page; the question does', () => {
    renderPanel(
      okState(
        ladderQuote({
          available: false,
          unavailable_reason: 'landing_page_required',
        })
      )
    );
    expect(screen.queryByTestId('test-unavailable')).not.toBeInTheDocument();
  });

  it('starts with "Start the test · at most $0.24" and fires onStart', () => {
    const onStart = jest.fn();
    renderPanel(okState(ladderQuote()), { onStart });
    const button = screen.getByTestId('take-start');
    expect(button).toHaveTextContent('Start the test · at most $0.24');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('cannot start on a quote that is not the current one', () => {
    renderPanel(okState(ladderQuote(), false));
    expect(screen.getByTestId('take-start')).toBeDisabled();
    expect(
      screen.getByText('Working it out again for your new answers…')
    ).toBeInTheDocument();
  });

  it('cannot start when the quote says no or the answers are incomplete', () => {
    const { unmount } = renderPanel(
      okState(
        ladderQuote({ available: false, unavailable_reason: 'no_passed_ads' })
      )
    );
    expect(screen.getByTestId('take-start')).toBeDisabled();
    unmount();
    renderPanel(okState(ladderQuote()), { ready: false });
    expect(screen.getByTestId('take-start')).toBeDisabled();
  });

  it('has the ladder idle sentence before the answers are in', () => {
    renderPanel({ kind: 'idle', refresh: jest.fn() });
    expect(
      screen.getByText(/Answer the four questions, and this side tells you/)
    ).toBeInTheDocument();
    expect(screen.getByTestId('take-start')).toBeDisabled();
  });
});

function ok<T>(data: T, status = 200) {
  return {
    kind: status === 201 ? ('created' as const) : ('ok' as const),
    status,
    data,
    meta: {},
  };
}

function refused(code: string, params?: Record<string, unknown>) {
  return {
    kind: 'problem' as const,
    status: 409,
    problem: {
      type: 'about:blank',
      title: code,
      status: 409,
      detail: '',
      instance: '',
      code,
      trace_id: 't',
      retryable: false,
      field_errors: [],
      params,
    },
    meta: {},
  };
}

type Mark = 'passed' | 'rejected' | 'unchecked';

function qcOf(marks: Record<string, Mark>) {
  const ads = Object.entries(marks).map(([id, state]) => ({
    asset_version_id: id,
    state,
    reasons: [],
    note: null,
    actor_id: null,
    recorded_at: null,
  }));
  const count = (state: Mark) => ads.filter((m) => m.state === state).length;
  return {
    project_id: 'mp_secret',
    ads,
    passed_count: count('passed'),
    rejected_count: count('rejected'),
    unchecked_count: count('unchecked'),
    passed_claim_count: 2,
  };
}

const RUNNING_ROUND = {
  id: 'mr_1',
  ordinal: 1,
  state: 'reviewing',
  revision: 4,
  assets: [
    {
      asset_version_id: 'av_1',
      headline: 'Plug in. Go to bed.',
      paired_ai_qc: { id: 'qc_1', state: 'running', result: null },
    },
  ],
  handoff: null,
};

const DETAIL = ideasDetail({
  ads: [ad('av_1', 'c1'), ad('av_2', 'c2'), ad('av_3', 'c3')],
  pending: [],
});
const BOTH_CLAIMS = qcOf({ av_1: 'passed', av_2: 'unchecked', av_3: 'passed' });

const TEST = {
  id: 'mp_test',
  revision: 1,
  product_id: 'prod_home',
  source_project_id: 'mp_secret',
  comparison: 'claims',
  plan_summary: {
    target_cost: '40.00',
    round_budget: '600.00',
    duration_days: 7,
    currency: 'USD',
    landing_page: 'https://acmecharge.example/home',
  },
  rounds: [
    {
      id: 'mr_1',
      ordinal: 1,
      state: 'reviewing',
      start_date: '2026-11-26',
      end_date: '2026-12-02',
      effective_start_date: '2026-11-26',
      effective_end_date: '2026-12-02',
    },
  ],
  current_round_id: 'mr_1',
  created_at: '2026-11-25T08:00:00+00:00',
};

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        // As WorkspaceLayout sets it for every workspace page.
        revalidateOnFocus: false,
      }}
    >
      {children}
    </SWRConfig>
  );
}

function renderPage() {
  return render(
    <Fresh>
      <TakeToTest product={product()} />
    </Fresh>
  );
}

async function answer() {
  fireEvent.change(
    await screen.findByLabelText('Up to what cost per order is it a success?'),
    { target: { value: '40' } }
  );
  fireEvent.change(screen.getByLabelText('How much will round 1 spend?'), {
    target: { value: '600' },
  });
}

const startButton = () => screen.getByTestId('take-start');

describe('ladder start page', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    env.testLadderEnabled = true;
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(DETAIL));
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(BOTH_CLAIMS));
    mockGateway.listMarketingTests.mockResolvedValue(
      ok({ product_id: 'prod_home', tests: [], earlier_tests: [] })
    );
    mockGateway.getMarketingLadderQuote.mockResolvedValue(ok(ladderQuote()));
    mockGateway.getMarketingTest.mockResolvedValue(ok(TEST));
    mockGateway.getMarketingRound.mockResolvedValue(
      ok({ id: 'mr_1', data: RUNNING_ROUND })
    );
  });
  afterEach(() => {
    env.testLadderEnabled = false;
  });

  it('is the ladder page: round 1 compares claims, four questions, no attribution select', async () => {
    renderPage();
    expect(await screen.findByTestId('ladder-start')).toBeInTheDocument();
    expect(screen.getByTestId('ladder-claims-note')).toHaveTextContent(
      'This round compares claims, not single ads.'
    );
    expect(
      screen.getByLabelText('Up to what cost per order is it a success?')
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('How much will round 1 spend?')
    ).toBeInTheDocument();
    expect(screen.getByText('How long will it run?')).toBeInTheDocument();
    expect(screen.getByTestId('ladder-adds-question')).toBeInTheDocument();
    expect(screen.queryByLabelText('What counts as an order')).toBeNull();
    expect(
      screen.getByText(/Each round sets its own attribution/)
    ).toBeInTheDocument();
    expect(screen.queryByText('Threshold')).toBeNull();
    expect(
      screen.queryByLabelText('Rounds in the whole test, at most')
    ).toBeNull();
    expect(screen.queryByLabelText("Whole test's budget, at most")).toBeNull();
    expect(mockGateway.getMarketingTestQuote).not.toHaveBeenCalled();
    expect(mockGateway.getMarketingLadderQuote).not.toHaveBeenCalled();
  });

  it('shows the passed ads by claim before any quote, and counts them in the title', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Test 2 ads that passed review',
      })
    ).toBeInTheDocument();
    const groups = await screen.findAllByTestId('ladder-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveTextContent('Plug in at night and forget about it');
    expect(groups[0]).toHaveTextContent('1 ad');
    expect(groups[1]).toHaveTextContent('Safe to leave outside');
    expect(within(groups[1]).getAllByRole('img')).toHaveLength(1);
    expect(mockGateway.getMarketingLadderQuote).not.toHaveBeenCalled();
  });

  it('counts in the title what round 1 carries once quoted, not a version (#334)', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcOf({ av_1: 'passed', av_2: 'passed', av_3: 'passed' }))
    );
    renderPage();
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Test 3 ads that passed review',
      })
    ).toBeInTheDocument();
    await answer();
    // The quote leaves av_2 out, as it leaves out a version of an ad.
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Test 2 ads that passed review',
      })
    ).toBeInTheDocument();
  });

  it('says no ad passed yet, links back, and cannot start', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcOf({ av_1: 'rejected', av_2: 'unchecked', av_3: 'unchecked' }))
    );
    renderPage();
    const note = await screen.findByTestId('ladder-none-passed');
    expect(note).toHaveTextContent('No ad has passed review yet.');
    expect(within(note).getByRole('link')).toHaveAttribute(
      'href',
      '/w/acme/p/prod_home/ideas'
    );
    expect(startButton()).toBeDisabled();
    await answer();
    expect(startButton()).toBeDisabled();
    expect(mockGateway.getMarketingLadderQuote).not.toHaveBeenCalled();
  });

  it('says only one claim has passed ads, links back, and asks for no quote', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcOf({ av_1: 'passed', av_2: 'passed', av_3: 'unchecked' }))
    );
    renderPage();
    const note = await screen.findByTestId('ladder-one-claim');
    expect(note).toHaveTextContent(
      'Only one claim has ads that passed review.'
    );
    expect(within(note).getByRole('link')).toHaveAttribute(
      'href',
      '/w/acme/p/prod_home/ideas'
    );
    await answer();
    expect(startButton()).toBeDisabled();
    expect(mockGateway.getMarketingLadderQuote).not.toHaveBeenCalled();
  });

  it('says it could not read the review, offers a retry and asks no questions', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValueOnce(
      refused('internal_error')
    );
    renderPage();
    const note = await screen.findByTestId('ladder-qc-failed');
    expect(note).toHaveTextContent("We couldn't load which ads passed review.");
    expect(
      screen.queryByLabelText('Up to what cost per order is it a success?')
    ).toBeNull();
    fireEvent.click(within(note).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('ladder-claims-note')).toBeInTheDocument();
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(2);
  });

  it('quotes with adds_to_cart_tracked true, then false with the click-through note', async () => {
    renderPage();
    await answer();
    await waitFor(() =>
      expect(startButton()).toHaveTextContent('Start the test · at most $0.24')
    );
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenLastCalledWith({
      workspaceSlug: 'acme',
      projectId: 'mp_secret',
      query: expect.objectContaining({
        target_cost: '40',
        round_budget: '600',
        duration_days: '7',
        adds_to_cart_tracked: 'true',
      }),
    });
    const sent = mockGateway.getMarketingLadderQuote.mock.calls[0][0].query;
    expect(Object.keys(sent).sort()).not.toContain('attribution_window');
    expect(
      screen.queryByText(/judged by link click-through rate instead/)
    ).toBeNull();
    mockGateway.getMarketingLadderQuote.mockResolvedValue(
      ok(
        ladderQuote({
          adds_to_cart_tracked: false,
          metric: 'ctr',
          min_adds_to_cart: null,
        })
      )
    );
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    expect(
      screen.getByText(
        /Rounds 1 and 2 will be judged by link click-through rate instead/
      )
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(mockGateway.getMarketingLadderQuote).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({ adds_to_cart_tracked: 'false' }),
        })
      )
    );
    await waitFor(() =>
      expect(screen.queryByText(/may bring about/)).toBeNull()
    );
    expect(mockGateway.getMarketingTestQuote).not.toHaveBeenCalled();
  });

  it('lays out the three rounds from the quote, with the estimate note and the cap', async () => {
    renderPage();
    const section = await screen.findByTestId('ladder-rounds');
    expect(within(section).getByText('The three rounds')).toBeInTheDocument();
    expect(
      within(section).getByLabelText('Total budget cap for the whole test')
    ).toBeInTheDocument();
    expect(
      within(section).getByLabelText('At most how many rounds')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('ladder-round-1')).toBeNull();
    await answer();
    const first = await screen.findByTestId('ladder-round-1');
    expect(first).toHaveTextContent('Round 1: claims');
    expect(first).toHaveTextContent('2 claims');
    expect(first).toHaveTextContent('about $600');
    expect(first).toHaveTextContent('judged by cost per add to cart');
    expect(first).toHaveTextContent('1-day click');
    expect(first).toHaveTextContent('result around day 9');
    expect(screen.getByTestId('ladder-round-2')).toHaveTextContent(
      'Round 2: ways of telling'
    );
    expect(screen.getByTestId('ladder-round-3')).toHaveTextContent(
      'Round 3: elements'
    );
    expect(screen.getByTestId('ladder-round-3')).toHaveTextContent(
      'judged by cost per order'
    );
    expect(screen.getByTestId('ladder-round-3')).toHaveTextContent(
      '7-day click or 1-day view'
    );
    expect(section).toHaveTextContent(/cost per add to cart of about \$10/);
    expect(section).toHaveTextContent(
      'The whole test spends at most $3,300 over at most 3 rounds.'
    );
    expect(section).toHaveTextContent('you can raise the cap then');
    expect(
      within(section).getByLabelText('Total budget cap for the whole test')
    ).toHaveAttribute('placeholder', '$3,300');
  });

  it('carries the cap and the rounds into the query', async () => {
    renderPage();
    await answer();
    await screen.findByTestId('ladder-round-1');
    fireEvent.change(
      screen.getByLabelText('Total budget cap for the whole test'),
      {
        target: { value: '2,500' },
      }
    );
    fireEvent.change(screen.getByLabelText('At most how many rounds'), {
      target: { value: '2' },
    });
    await waitFor(() =>
      expect(mockGateway.getMarketingLadderQuote).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            media_budget: '2500',
            max_small_rounds: '2',
          }),
        })
      )
    );
  });

  it('starts the ladder with the quote’s revision, the same answers and the groups’ ads', async () => {
    mockGateway.startMarketingLadder.mockResolvedValue(ok(TEST, 201));
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    fireEvent.click(startButton());
    await waitFor(() =>
      expect(mockGateway.startMarketingLadder).toHaveBeenCalledTimes(1)
    );
    expect(mockGateway.startMarketingLadder).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      projectId: 'mp_secret',
      expectedRevision: 3,
      body: {
        answers: expect.objectContaining({
          target_cost: '40',
          round_budget: '600',
          duration_days: 7,
          adds_to_cart_tracked: true,
        }),
        quote_hash: 'a'.repeat(64),
        asset_version_ids: ['av_1', 'av_3'],
      },
    });
    expect(await screen.findByText('Look-together checks')).toBeInTheDocument();
  });

  it('sends adds_to_cart_tracked false after choosing No', async () => {
    mockGateway.getMarketingLadderQuote.mockResolvedValue(
      ok(
        ladderQuote({
          adds_to_cart_tracked: false,
          metric: 'ctr',
          min_adds_to_cart: null,
        })
      )
    );
    mockGateway.startMarketingLadder.mockResolvedValue(ok(TEST, 201));
    renderPage();
    await answer();
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await waitFor(() =>
      expect(mockGateway.getMarketingLadderQuote).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({ adds_to_cart_tracked: 'false' }),
        })
      )
    );
    fireEvent.click(startButton());
    await waitFor(() =>
      expect(mockGateway.startMarketingLadder).toHaveBeenCalledTimes(1)
    );
    expect(
      mockGateway.startMarketingLadder.mock.calls[0][0].body.answers
    ).toEqual(expect.objectContaining({ adds_to_cart_tracked: false }));
  });

  it('sends one start for a double click', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mockGateway.startMarketingLadder.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    fireEvent.click(startButton());
    fireEvent.click(startButton());
    expect(mockGateway.startMarketingLadder).toHaveBeenCalledTimes(1);
    finish(ok(TEST, 201));
    await screen.findByText('Look-together checks');
  });

  it.each([
    ['nothing', () => Promise.reject(new Error('network'))],
    ['a 504', async () => ({ ...refused('gateway_timeout'), status: 504 })],
  ])('asks again with the same action id after %s came', async (_, lost) => {
    mockGateway.startMarketingLadder
      .mockImplementationOnce(lost)
      .mockResolvedValueOnce(ok(TEST, 201));
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    fireEvent.click(startButton());
    await screen.findByText(/No answer came/);
    fireEvent.click(startButton());
    await waitFor(() =>
      expect(mockGateway.startMarketingLadder).toHaveBeenCalledTimes(2)
    );
    const [first, second] = mockGateway.startMarketingLadder.mock.calls;
    expect(second[0].actionInstanceId).toBe(first[0].actionInstanceId);
  });

  it('asks to look again when the quote changed, and reads ideas, review and quote again in order', async () => {
    const order: string[] = [];
    mockGateway.startMarketingLadder.mockResolvedValue(
      refused('ladder_quote_changed')
    );
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    fireEvent.click(startButton());
    const changed = await screen.findByTestId('ladder-changed');
    expect(changed).toHaveTextContent(
      'The ads that passed review or the ideas changed after this price.'
    );
    mockGateway.getMarketingIdeas.mockImplementation(async () => {
      order.push('ideas');
      return ok(DETAIL);
    });
    mockGateway.listMarketingIdeasQc.mockImplementation(async () => {
      order.push('qc');
      return ok(BOTH_CLAIMS);
    });
    mockGateway.getMarketingLadderQuote.mockImplementation(async () => {
      order.push('quote');
      return ok(ladderQuote());
    });
    fireEvent.click(within(changed).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(order).toEqual(['ideas', 'qc', 'quote']));
    await waitFor(() =>
      expect(screen.queryByTestId('ladder-changed')).toBeNull()
    );
  });

  it('carries on with the running test after test_in_progress', async () => {
    mockGateway.startMarketingLadder.mockResolvedValue(
      refused('test_in_progress', { test_id: 'mp_test' })
    );
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    fireEvent.click(startButton());
    expect(await screen.findByText('Look-together checks')).toBeInTheDocument();
    expect(mockGateway.getMarketingTest).toHaveBeenCalledWith(
      expect.objectContaining({ testId: 'mp_test' })
    );
  });

  it('keeps one column on a phone: the rounds wrap and the choices are tall enough', async () => {
    renderPage();
    await answer();
    await screen.findByTestId('ladder-round-1');
    const rounds = screen.getByTestId('ladder-rounds');
    const list = within(rounds).getByRole('list');
    for (const node of [rounds, list, screen.getByTestId('ladder-round-1')]) {
      expect(node.className).not.toMatch(/overflow-x|whitespace-nowrap/);
    }
    expect(screen.getByTestId('ladder-round-1').className).toMatch(/flex-wrap/);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    for (const radio of radios) {
      expect(radio.closest('label')?.className).toMatch(/min-h-11/);
    }
    expect(screen.getByTestId('ladder-start').innerHTML).toMatch(
      /grid gap-6 lg:grid-cols/
    );
  });

  it('says the passed ads can be tested again when cancelling', async () => {
    mockGateway.listMarketingTests.mockResolvedValue(
      ok({
        product_id: 'prod_home',
        tests: [{ id: 'mp_test', current_round_id: 'mr_1' }],
        earlier_tests: [],
      })
    );
    // The ladder is read: its first round (until then the help says nothing).
    mockGateway.getMarketingLadder.mockResolvedValue(
      ok({ test_id: 'mp_test', rounds: [{ id: 'mr_1' }] })
    );
    renderPage();
    expect(
      await screen.findByText(/the ads that passed review can be tested again/)
    ).toBeInTheDocument();
  });

  it('reads the review again when the window regains focus, though SWR does not', async () => {
    renderPage();
    await answer();
    await waitFor(() =>
      expect(startButton()).toHaveTextContent('Start the test')
    );
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(1);
    const quotes = mockGateway.getMarketingLadderQuote.mock.calls.length;
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcOf({ av_1: 'passed', av_2: 'passed', av_3: 'passed' }))
    );
    const [first, second] = ladderQuote().subjects;
    mockGateway.getMarketingLadderQuote.mockResolvedValue(
      ok(
        ladderQuote({
          subjects: [
            {
              ...first,
              combination_ids: ['c1', 'c2'],
              asset_version_ids: ['av_1', 'av_2'],
            },
            second,
          ],
        })
      )
    );
    fireEvent.focus(window);
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Test 3 ads that passed review',
      })
    ).toBeInTheDocument();
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(
        mockGateway.getMarketingLadderQuote.mock.calls.length
      ).toBeGreaterThan(quotes)
    );
  });

  it('reads again when the page becomes visible, and says only one claim when that is what is left', async () => {
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    const quotes = mockGateway.getMarketingLadderQuote.mock.calls.length;
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcOf({ av_1: 'passed', av_2: 'passed', av_3: 'rejected' }))
    );
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByTestId('ladder-one-claim')).toBeInTheDocument();
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(2);
    expect(startButton()).toBeDisabled();
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(quotes);
  });

  it('asks for no new quote when the review is read again and the same ads passed', async () => {
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    const quotes = mockGateway.getMarketingLadderQuote.mock.calls.length;
    fireEvent.focus(window);
    await waitFor(() =>
      expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(2)
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(quotes);
  });

  it('describes the adds-to-cart choice by one line: cost per add to cart, then click-through rate', async () => {
    renderPage();
    const group = await screen.findByTestId('ladder-adds-question');
    const described = () =>
      document.getElementById(group.getAttribute('aria-describedby') ?? '');
    expect(described()).toHaveTextContent(/judged by cost per add to cart/);
    expect(described()).toHaveTextContent(/can't be changed after the start/);
    expect(described()).toHaveAttribute('aria-live', 'polite');
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    expect(group).not.toHaveTextContent(/judged by cost per add to cart/);
    expect(described()).toHaveTextContent(/link click-through rate/);
    expect(described()).toHaveTextContent(/can't be changed after the start/);
    expect(described()).toHaveAttribute('aria-live', 'polite');
    fireEvent.click(
      screen.getByRole('radio', { name: 'Yes, it records them' })
    );
    expect(described()).toHaveTextContent(/judged by cost per add to cart/);
    expect(group).not.toHaveTextContent(/click-through rate/);
  });

  it('reads neutrally when nothing passed: no "0 ads" title, no "answer the questions" line', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcOf({ av_1: 'rejected', av_2: 'unchecked', av_3: 'unchecked' }))
    );
    renderPage();
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Test the ads that passed review',
      })
    ).toBeInTheDocument();
    expect(screen.queryByText(/Test 0 ads/)).toBeNull();
    const side = within(screen.getByTestId('test-quote'));
    expect(side.queryByText(/Answer the four questions/)).toBeNull();
    expect(side.getByText(/No ad has passed review yet/)).toBeInTheDocument();
  });

  it('says only one claim in the quote side too, not "answer the questions"', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcOf({ av_1: 'passed', av_2: 'passed', av_3: 'unchecked' }))
    );
    renderPage();
    await screen.findByTestId('ladder-one-claim');
    const side = within(screen.getByTestId('test-quote'));
    expect(side.queryByText(/Answer the four questions/)).toBeNull();
    expect(side.getByText(/Only one claim has ads/)).toBeInTheDocument();
  });

  it('marks the cap and rounds invalid, with the message tied to the field and outside the label', async () => {
    renderPage();
    await answer();
    const cap = screen.getByLabelText('Total budget cap for the whole test');
    const rounds = screen.getByLabelText('At most how many rounds');
    expect(cap).not.toHaveAttribute('aria-invalid');
    fireEvent.change(cap, { target: { value: 'abc' } });
    fireEvent.change(rounds, { target: { value: '99' } });
    expect(cap).toHaveAttribute('aria-invalid', 'true');
    expect(rounds).toHaveAttribute('aria-invalid', 'true');
    const capNote = document.getElementById(
      cap.getAttribute('aria-describedby') ?? ''
    );
    const roundsNote = document.getElementById(
      rounds.getAttribute('aria-describedby') ?? ''
    );
    expect(capNote).toHaveTextContent(/Enter an amount above zero/);
    expect(roundsNote).toHaveTextContent(/whole number from 1 to 20/);
    expect(capNote?.closest('label')).toBeNull();
    expect(roundsNote?.closest('label')).toBeNull();
  });

  it('takes the rounds placeholder from the quote, and has none before it', async () => {
    renderPage();
    const rounds = await screen.findByLabelText('At most how many rounds');
    expect(rounds).toHaveAttribute('placeholder', '');
    await answer();
    await screen.findByTestId('ladder-round-1');
    expect(rounds).toHaveAttribute('placeholder', '3');
  });

  it('shows step 2 as before when the switch is off', async () => {
    env.testLadderEnabled = false;
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok(
        ideasDetail({
          ads: [
            ad('av_1', 'c1', { kept: true }),
            ad('av_3', 'c3', { kept: true }),
          ],
          pending: [],
        })
      )
    );
    renderPage();
    expect(
      await screen.findByLabelText('What counts as an order')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('ladder-start')).toBeNull();
  });
});

/** One passed ad a start refuses, with why (`MarketingTestRefusedAd`). */
type Refused = LadderQuote['not_exportable'][number];
type Code = Refused['reasons'][number]['code'];
const because = (...codes: Code[]) => codes.map((code) => ({ code }));
const refusedAd = (id: string, ...codes: Code[]): Refused => ({
  asset_version_id: id,
  status: 'draft',
  reasons: because(...codes),
});

/** Serves the page of these ads, whose passed ones are in `BOTH_CLAIMS`. */
function servePage() {
  jest.clearAllMocks();
  env.testLadderEnabled = true;
  mockGateway.getMarketingIdeas.mockReset().mockResolvedValue(ok(DETAIL));
  mockGateway.listMarketingIdeasQc
    .mockReset()
    .mockResolvedValue(ok(BOTH_CLAIMS));
  mockGateway.listMarketingTests.mockResolvedValue(
    ok({ product_id: 'prod_home', tests: [], earlier_tests: [] })
  );
  mockGateway.getMarketingLadderQuote
    .mockReset()
    .mockResolvedValue(ok(ladderQuote()));
  mockGateway.startMarketingLadder.mockReset();
}

/** The quote of a round these ads keep from starting. */
const heldBack = (...ads: Refused[]) =>
  ladderQuote({
    available: false,
    unavailable_reason: 'ads_not_exportable',
    not_exportable: ads,
  });

/** Long enough for what a reading or an answer sets off to be asked for. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

/** The page, whose failed readings are tried again soon after. */
function renderRetrying() {
  return render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        revalidateOnFocus: false,
        errorRetryInterval: 10,
      }}
    >
      <TakeToTest product={product()} />
    </SWRConfig>
  );
}

describe('passed ads that cannot be used, while the switch is off', () => {
  beforeEach(servePage);
  afterEach(() => {
    env.testLadderEnabled = false;
  });

  it('says how many in the quote and sends to the check before downloading', async () => {
    mockGateway.getMarketingLadderQuote.mockResolvedValue(
      ok(
        heldBack(
          refusedAd('av_1', 'photo_unavailable'),
          refusedAd('av_3', 'pass_outdated')
        )
      )
    );
    renderPage();
    await answer();
    expect((await screen.findByTestId('test-unavailable')).innerHTML).toBe(
      '<p class="min-w-0 flex-1 basis-48">2 ads that passed review can\'t be used yet. Do the check before downloading first.</p>' +
        '<a class="btn btn-sm min-h-11 bg-white text-gray-900 hover:bg-gray-100" href="/w/acme/p/prod_home/ideas?check=1">Check them</a>'
    );
    expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(1);
  });

  it('says it under the button when the start is refused, and leaves it there', async () => {
    mockGateway.startMarketingLadder.mockResolvedValue(
      refused('ads_not_exportable', {
        ads: [refusedAd('av_1', 'photo_unavailable')],
      })
    );
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    fireEvent.click(startButton());
    const alert = await screen.findByRole('alert');
    expect(alert.outerHTML).toBe(
      '<div class="space-y-2" role="alert">' +
        '<p class="text-sm text-red-700 dark:text-red-300">These ads can\'t be downloaded yet. First check the facts, the product\'s look and the check results they rely on; remake the ads that need it.</p>' +
        '<a class="btn btn-sm min-h-11" href="/w/acme/p/prod_home/ideas?check=1">Check them</a></div>'
    );
    await settle();
    expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(1);
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(1);
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(1);
    expect(alert).toBeInTheDocument();
  });

  it('asks for no new quote when only what an ad may do changed', async () => {
    renderPage();
    await answer();
    await waitFor(() => expect(startButton()).toBeEnabled());
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok({
        ...DETAIL,
        ads: DETAIL.ads.map((item) => ({ ...item, status: 'exportable' })),
      })
    );
    fireEvent.focus(window);
    await waitFor(() =>
      expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(2)
    );
    await settle();
    expect(mockGateway.getMarketingLadderQuote).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['are refused', async () => refused('internal_error')],
    ['do not arrive', () => Promise.reject(new Error('network'))],
  ])(
    'gives its place to a retry when the ideas %s later',
    async (_, failing) => {
      renderPage();
      await answer();
      mockGateway.getMarketingIdeas.mockImplementation(failing);
      fireEvent.focus(window);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        "This page didn't load."
      );
      expect(screen.queryByTestId('ladder-start')).toBeNull();
    }
  );

  it('leaves refused ideas to the user to read again', async () => {
    mockGateway.getMarketingIdeas.mockResolvedValue(refused('internal_error'));
    renderRetrying();
    await screen.findByRole('alert');
    await settle();
    expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(1);
  });
});

describe('passed ads that cannot be used, while passing is checking (#383)', () => {
  const IDEAS = '/w/acme/p/prod_home/ideas';
  const PHOTOS = '/w/acme/p/prod_home/profile#product-photos';
  const REDO =
    "It can't be used any more: reject it, and make a new one if you still want this ad";
  const allPassed = qcOf({
    av_1: 'passed',
    av_2: 'passed',
    av_3: 'passed',
    av_4: 'passed',
  });
  /** The ideas, whose ads are held back for these reasons and leave otherwise. */
  const ideasWith = (
    held: Record<string, Code[]> = {},
    extra: Parameters<typeof ideasDetail>[0] = {}
  ) =>
    ideasDetail({
      ads: ['av_1', 'av_2', 'av_3', 'av_4'].map((id, at) =>
        ad(id, `c${at + 1}`, {
          status: held[id] ? 'draft' : 'exportable',
          reasons: because(...(held[id] ?? [])),
        })
      ),
      pending: [],
      ...extra,
    });
  /** The server as it is now: the ideas, and the quote that goes with them. */
  function serveHeld(
    held: Record<string, Code[]>,
    extra: Parameters<typeof ideasDetail>[0] = {}
  ) {
    const ads = Object.entries(held).map(([id, codes]) =>
      refusedAd(id, ...codes)
    );
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(ideasWith(held, extra)));
    mockGateway.getMarketingLadderQuote.mockResolvedValue(
      ok(ads.length > 0 ? heldBack(...ads) : ladderQuote())
    );
  }
  const quotes = () => mockGateway.getMarketingLadderQuote.mock.calls.length;
  const theList = () => screen.findByTestId('ladder-left-out');
  /** Each row as it is read: the picture's name, then what is said of it. */
  const rowsOf = (list: HTMLElement) =>
    within(list)
      .getAllByRole('listitem')
      .map((row) => [
        within(row).getByRole('img').getAttribute('aria-label'),
        row.textContent,
      ]);
  async function openAndAnswer() {
    renderPage();
    await answer();
  }

  beforeEach(() => {
    servePage();
    env.passIsCheckEnabled = true;
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(allPassed));
    serveHeld({});
  });
  afterEach(() => {
    env.testLadderEnabled = false;
    env.passIsCheckEnabled = false;
  });

  it('refuses to start and lists each ad, what it lacks and what to do', async () => {
    serveHeld({
      av_1: ['photo_unverified'],
      av_2: ['pass_outdated'],
      av_3: ['check_missing'],
      av_4: ['facts_changed'],
    });
    await openAndAnswer();
    const list = await theList();
    expect(list).toHaveTextContent(
      "4 ads that passed review can't be used yet:"
    );
    expect(rowsOf(list)).toEqual([
      ['Can it live outside?', REDO],
      ['Rain or shine.', 'No check result yet: check it, or reject it'],
      [
        'Set it once.',
        'Changed since you passed it: confirm the pass again, or reject it',
      ],
      [
        'Plug in. Go to bed.',
        "It uses a product photo that isn't confirmed or has expired: confirm the photo, or reject it",
      ],
    ]);
    const links = within(list).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link])).toEqual([
      ['Sort them out on the ideas page', expect.anything()],
      ['Confirm the photo', expect.anything()],
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      IDEAS,
      PHOTOS,
    ]);
    for (const link of links) expect(link).toHaveClass('min-h-11');
    expect(startButton()).toBeDisabled();
    // Nothing of the server's own names, and no way to a check that is gone.
    expect(screen.getByTestId('ladder-start').textContent).not.toMatch(
      /av_|mp_|[a-z]_[a-z]|check before download/
    );
    expect(document.querySelector('a[href*="check=1"]')).toBeNull();
  });

  it('gives an ad with several reasons one row, and links to no photo without one', async () => {
    serveHeld({
      av_3: ['facts_unverified', 'photo_unverified', 'pass_outdated'],
    });
    await openAndAnswer();
    const list = await theList();
    expect(list).toHaveTextContent(
      "1 ad that passed review can't be used yet:"
    );
    expect(rowsOf(list)).toEqual([
      [
        'Rain or shine.',
        'Changed since you passed it: confirm the pass again, or reject it',
      ],
    ]);
    expect(within(list).getAllByRole('link')).toHaveLength(1);
  });

  it('asks to confirm the photo again when its check ran out, not to make the ad again', async () => {
    const detail = ideasWith({ av_1: ['photo_unavailable'] });
    serveHeld(
      { av_1: ['photo_unavailable'] },
      {
        ads: detail.ads.map((item) => ({ ...item, photo_ids: ['ph_1'] })),
        photos: [
          photo('ph_1', {
            status: 'unavailable',
            unavailable_reason: 'expired',
            asset_version_ids: ['av_1'],
          }),
        ],
      }
    );
    await openAndAnswer();
    const list = await theList();
    expect(rowsOf(list)).toEqual([
      [
        'Plug in. Go to bed.',
        "It uses a product photo that isn't confirmed or has expired: confirm the photo, or reject it",
      ],
    ]);
    expect(
      within(list).getByRole('link', { name: 'Confirm the photo' })
    ).toHaveAttribute('href', PHOTOS);
  });

  it('names a picture whose words the ideas no longer hold', async () => {
    serveHeld({ av_1: ['ideas_changed'] });
    await openAndAnswer();
    expect(rowsOf(await theList())).toEqual([['Ad image', REDO]]);
  });

  describe('when the start is refused', () => {
    const refusal = () =>
      refused('ads_not_exportable', {
        ads: [refusedAd('av_1', 'photo_unverified', 'pass_outdated')],
      });
    async function clickStart() {
      await openAndAnswer();
      await waitFor(() => expect(startButton()).toBeEnabled());
      fireEvent.click(startButton());
    }

    it('lists the ads it names, though the page took them for ready', async () => {
      mockGateway.startMarketingLadder.mockResolvedValue(refusal());
      await clickStart();
      const list = await theList();
      expect(screen.getByRole('alert')).toBe(list);
      expect(rowsOf(list)).toEqual([
        [
          'Plug in. Go to bed.',
          'Changed since you passed it: confirm the pass again, or reject it',
        ],
      ]);
      expect(within(list).getByRole('link')).toHaveAttribute('href', IDEAS);
      expect(screen.queryByText(/can't be downloaded yet/)).toBeNull();
    });

    it('reads the ads again, and the quote then names them once, until they are sorted out', async () => {
      mockGateway.startMarketingLadder.mockImplementation(async () => {
        serveHeld({ av_1: ['pass_outdated'] });
        return refusal();
      });
      await clickStart();
      const note = await within(screen.getByTestId('test-quote')).findByRole(
        'note'
      );
      expect(note).toBe(screen.getByTestId('ladder-left-out'));
      expect(quotes()).toBe(2);
      expect(startButton()).toBeDisabled();

      serveHeld({});
      fireEvent.focus(window);
      await waitFor(() => expect(quotes()).toBe(3));
      await waitFor(() => expect(startButton()).toBeEnabled());
      expect(screen.queryByTestId('ladder-left-out')).toBeNull();
      await settle();
      expect(quotes()).toBe(3);
    });

    it.each([
      ['names the ads', refusal],
      ['names none', () => refused('ads_not_exportable')],
    ])(
      'reads the ads again although they were just read, when it %s',
      async (_, answered) => {
        // The workspace's own setting: a reading within SWR's 2 s is shared.
        render(
          <SWRConfig
            value={{ provider: () => new Map(), revalidateOnFocus: false }}
          >
            <TakeToTest product={product()} />
          </SWRConfig>
        );
        await answer();
        await waitFor(() => expect(startButton()).toBeEnabled());
        mockGateway.startMarketingLadder.mockImplementation(async () => {
          serveHeld({ av_1: ['pass_outdated'] });
          return answered();
        });
        fireEvent.click(startButton());
        await waitFor(() => expect(quotes()).toBe(2));
        expect(
          await within(screen.getByTestId('test-quote')).findByRole('note')
        ).toBe(screen.getByTestId('ladder-left-out'));
        await settle();
        expect(quotes()).toBe(2);
      }
    );

    it.each([
      ['no list of ads', undefined],
      ['an empty one', { ads: [] }],
    ])('says it in one sentence when it gives %s', async (_, params) => {
      mockGateway.startMarketingLadder.mockResolvedValue(
        refused('ads_not_exportable', params)
      );
      await clickStart();
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent("These ads can't be used yet.");
      expect(within(alert).queryByRole('list')).toBeNull();
      expect(
        within(alert).getByRole('link', {
          name: 'Sort them out on the ideas page',
        })
      ).toHaveAttribute('href', IDEAS);
      expect(screen.queryByTestId('ladder-left-out')).toBeNull();
    });

    it('leads from a quote that changed to the list, by the way of Refresh', async () => {
      // What the server really says when an ad stops being usable between the
      // quote and the start: it compares the quote before it looks at the ads.
      mockGateway.startMarketingLadder.mockImplementation(async () => {
        serveHeld({ av_1: ['check_in_progress'] });
        return refused('ladder_quote_changed');
      });
      await clickStart();
      const changed = await screen.findByTestId('ladder-changed');
      expect(screen.queryByTestId('ladder-left-out')).toBeNull();
      fireEvent.click(within(changed).getByRole('button', { name: 'Refresh' }));
      expect(rowsOf(await theList())).toEqual([
        [
          'Plug in. Go to bed.',
          'Its check is still running: wait for the result',
        ],
      ]);
      expect(screen.queryByTestId('ladder-changed')).toBeNull();
      expect(startButton()).toBeDisabled();
    });
  });

  it('says it in one sentence when the quote names no ad', async () => {
    mockGateway.getMarketingLadderQuote.mockResolvedValue(ok(heldBack()));
    await openAndAnswer();
    const note = await screen.findByTestId('test-unavailable');
    expect(note).toHaveTextContent("These ads can't be used yet.");
    expect(within(note).queryByRole('list')).toBeNull();
    expect(within(note).getByRole('link')).toHaveAttribute('href', IDEAS);
  });

  it('can start once a pass is confirmed on the ideas page: one change, one new quote', async () => {
    serveHeld({ av_1: ['pass_outdated'] });
    await openAndAnswer();
    await theList();
    await settle();
    expect(quotes()).toBe(1);

    // Neither the revision nor which ads passed is different.
    serveHeld({});
    fireEvent.focus(window);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(screen.queryByTestId('ladder-left-out')).toBeNull();
    expect(quotes()).toBe(2);

    fireEvent.focus(window);
    await settle();
    expect(quotes()).toBe(2);
  });

  it('asks again when only the reason changed, and the row follows', async () => {
    serveHeld({ av_1: ['check_in_progress'] });
    await openAndAnswer();
    expect(rowsOf(await theList())[0][1]).toMatch(
      /^Its check is still running/
    );
    serveHeld({ av_1: ['findings_open'] });
    fireEvent.focus(window);
    await waitFor(async () =>
      expect(rowsOf(await theList())[0][1]).toMatch(/^Changed since/)
    );
    expect(quotes()).toBe(2);
  });

  it.each([
    ['rejected', 'the ideas', { av_1: ['rejected'] as Code[] }, 0, 40],
    ['passed', 'the marks', {}, 40, 0],
  ] as const)(
    'counts an ad %s elsewhere as one change, also when %s answer first',
    async (state, _, held, ideasAfter, marksAfter) => {
      const marksOf = (mark: Mark) =>
        ok(
          qcOf({ av_1: mark, av_2: 'passed', av_3: 'passed', av_4: 'passed' })
        );
      const later = <T,>(ms: number, value: T) =>
        new Promise<T>((resolve) => setTimeout(resolve, ms, value));
      serveHeld(state === 'passed' ? { av_1: ['not_passed'] } : {});
      mockGateway.getMarketingLadderQuote.mockResolvedValue(ok(ladderQuote()));
      mockGateway.listMarketingIdeasQc.mockResolvedValue(
        marksOf(state === 'passed' ? 'unchecked' : 'passed')
      );
      await openAndAnswer();
      await waitFor(() => expect(startButton()).toBeEnabled());
      expect(quotes()).toBe(1);

      mockGateway.getMarketingIdeas.mockImplementation(() =>
        later(ideasAfter, ok(ideasWith(held)))
      );
      mockGateway.listMarketingIdeasQc.mockImplementation(() =>
        later(marksAfter, marksOf(state))
      );
      fireEvent.focus(window);
      await waitFor(() => expect(quotes()).toBe(2));
      await settle();
      await settle();
      expect(quotes()).toBe(2);
    }
  );

  it('asks for no new quote when a reading finds the ads as they were', async () => {
    serveHeld({ av_1: ['pass_outdated'] });
    await openAndAnswer();
    await theList();
    await settle();
    const reads = mockGateway.getMarketingIdeas.mock.calls.length;
    for (let times = 1; times <= 3; times += 1) {
      // Something else of the ideas is new each time.
      mockGateway.getMarketingIdeas.mockResolvedValue(
        ok(
          ideasWith(
            { av_1: ['pass_outdated'] },
            { market: `United States ${times}` }
          )
        )
      );
      fireEvent.focus(window);
      await settle();
    }
    expect(mockGateway.getMarketingIdeas.mock.calls.length).toBe(reads + 3);
    expect(quotes()).toBe(1);
  });

  describe('when the ideas cannot be read', () => {
    it('offers a retry when it is the first reading', async () => {
      mockGateway.getMarketingIdeas.mockResolvedValue(
        refused('internal_error')
      );
      renderPage();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        "This page didn't load."
      );
      mockGateway.getMarketingIdeas.mockResolvedValue(ok(ideasWith()));
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByTestId('ladder-start')).toBeInTheDocument();
    });

    it('keeps the page and what was typed later on, and reads again by itself', async () => {
      serveHeld({ av_1: ['pass_outdated'] });
      renderRetrying();
      await answer();
      await theList();
      const reads = mockGateway.getMarketingIdeas.mock.calls.length;
      mockGateway.getMarketingIdeas.mockResolvedValue(
        refused('internal_error')
      );
      fireEvent.focus(window);
      await waitFor(() =>
        expect(mockGateway.getMarketingIdeas.mock.calls.length).toBeGreaterThan(
          reads
        )
      );
      await settle();
      expect(screen.queryByText("This page didn't load.")).toBeNull();
      expect(
        screen.getByLabelText('Up to what cost per order is it a success?')
      ).toHaveValue('40');
      expect(rowsOf(await theList())).toHaveLength(1);

      serveHeld({});
      await waitFor(() => expect(startButton()).toBeEnabled());
      expect(screen.queryByTestId('ladder-left-out')).toBeNull();
    });
  });
});

describe('ladder start progress names its round', () => {
  const CHECKED_ROUND = {
    ...RUNNING_ROUND,
    assets: [
      {
        ...RUNNING_ROUND.assets[0],
        paired_ai_qc: {
          id: 'qc_1',
          state: 'succeeded',
          result: { findings: [] },
        },
      },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(DETAIL));
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(BOTH_CLAIMS));
    mockGateway.listMarketingTests.mockResolvedValue(
      ok({ product_id: 'prod_home', tests: [TEST], earlier_tests: [] })
    );
    mockGateway.getMarketingTest.mockResolvedValue(ok(TEST));
    mockGateway.getMarketingRound.mockResolvedValue(
      ok({ id: 'mr_1', data: CHECKED_ROUND })
    );
  });
  afterEach(() => {
    env.testLadderEnabled = false;
  });

  it('switch on: completing the package and cancelling send round_id', async () => {
    env.testLadderEnabled = true;
    mockGateway.completeMarketingTestStart.mockResolvedValue(
      refused('check_evidence_missing', { ads: [] })
    );
    mockGateway.cancelMarketingTest.mockResolvedValue(
      ok({ ...TEST, revision: 2, current_round_id: null })
    );
    renderPage();

    await waitFor(() =>
      expect(mockGateway.completeMarketingTestStart).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        testId: 'mp_test',
        expectedRevision: 4,
        body: { accepted_findings: [], round_id: 'mr_1' },
      })
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Cancel the test and change the ads',
      })
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, cancel the test' })
    );
    await waitFor(() =>
      expect(mockGateway.cancelMarketingTest).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        testId: 'mp_test',
        expectedRevision: 4,
        body: { round_id: 'mr_1' },
      })
    );
  });

  it('switch off: the bodies are as before, without round_id', async () => {
    mockGateway.completeMarketingTestStart.mockResolvedValue(
      refused('check_evidence_missing', { ads: [] })
    );
    mockGateway.cancelMarketingTest.mockResolvedValue(
      ok({ ...TEST, revision: 2, current_round_id: null })
    );
    renderPage();

    await waitFor(() =>
      expect(mockGateway.completeMarketingTestStart).toHaveBeenCalledWith(
        expect.objectContaining({ body: { accepted_findings: [] } })
      )
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Cancel the test and change the ads',
      })
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, cancel the test' })
    );
    await waitFor(() =>
      expect(mockGateway.cancelMarketingTest).toHaveBeenCalledWith(
        expect.objectContaining({ body: {} })
      )
    );
  });
});
