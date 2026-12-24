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
import { TestInProgress } from '@/components/tests/TestInProgress';
import env from '@/lib/env';
import type {
  LadderGroup,
  LadderRound,
  MarketingLadder,
} from '@/lib/tests/ladder-run';
import type { TestRound } from '@/lib/tests/take-to-test';
import type { TestProgress, TestResult } from '@/lib/tests/test-in-progress';

/**
 * The ladder test page (test ladder design §5.4-§5.11, F3.4): the progress
 * bar, the attribution note, this round's numbers and result, what may
 * follow, "Stop here", the standing once ended, and the earlier rounds. A
 * step-2 test (no ladder) keeps today's page.
 */
let mockQuery: Record<string, string> = {};
const mockReplace = jest.fn();
jest.mock('next/router', () => ({
  useRouter: () => ({
    pathname: '/w/[slug]/p/[productId]/tests/[testId]',
    asPath: '/w/acme/p/prod_home/tests/mp_test',
    query: mockQuery,
    push: jest.fn(),
    replace: mockReplace,
  }),
}));
// The open step's own card is F4.5's next-round spec; here only that it opens.
jest.mock('@/components/tests/LadderNextRound', () => ({
  LadderNextRound: ({
    step,
    ideasHref,
  }: {
    step: string;
    ideasHref: string;
  }) => <div data-testid={`next-round-${step}`} data-ideas={ideasHref} />,
}));
// The block itself is the group-handoff spec's; here only where it sits.
jest.mock('@/components/tests/GroupHandoff', () => ({
  GroupHandoff: (props: {
    roundId: string;
    currency: string;
    stamp: string;
  }) => (
    <div
      data-testid="group-handoff"
      data-round={props.roundId}
      data-currency={props.currency}
      data-stamp={props.stamp}
    />
  ),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'MEMBER' },
  }),
}));
const mockGateway = {
  getMarketingLadder: jest.fn(),
  endMarketingLadder: jest.fn(),
  listMarketingTests: jest.fn(),
  getMarketingTest: jest.fn(),
  getMarketingRound: jest.fn(),
  getMarketingTestProgress: jest.fn(),
  getMarketingTestResult: jest.fn(),
  previewMarketingTestReport: jest.fn(),
  suggestMarketingTestBindings: jest.fn(),
  confirmMarketingTestBindings: jest.fn(),
  confirmMarketingTestReport: jest.fn(),
  evaluateMarketingRound: jest.fn(),
  downloadMarketingHandoff: jest.fn(),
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

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}
function refused(code: string, status = 409) {
  return {
    kind: 'problem' as const,
    status,
    problem: {
      type: 'about:blank',
      title: code,
      status,
      detail: '',
      instance: '',
      code,
      trace_id: 't',
      retryable: false,
      field_errors: [],
    },
    meta: {},
  };
}

const ENTRIES = [
  {
    entry_id: 'e1',
    asset_version_id: 'av_1',
    headline: 'Plug in. Go to bed.',
    ad_name: 'MA-7Q2 · Plug in. Go to bed.',
    display_name: null,
  },
  {
    entry_id: 'e3',
    asset_version_id: 'av_3',
    headline: 'Rain or shine.',
    ad_name: 'MA-7Q2 · Rain or shine.',
    display_name: 'Rain ad',
  },
];

function testOf(currentRound: string, rounds: string[]) {
  return {
    id: 'mp_test',
    revision: 5,
    product_id: 'prod_home',
    source_project_id: 'mp_ideas',
    comparison: 'claims',
    plan_summary: {
      target_cost: '30.00',
      round_budget: '1200.00',
      duration_days: 7,
      currency: 'USD',
      landing_page: 'https://acmecharge.example/home',
    },
    rounds: rounds.map((id, index) => ({
      id,
      ordinal: index + 1,
      state: 'handoff',
      start_date: '2026-11-26',
      end_date: '2026-12-02',
      effective_start_date: '2026-11-26',
      effective_end_date: '2026-12-02',
    })),
    current_round_id: currentRound,
    created_at: '2026-11-25T08:00:00+00:00',
  };
}

function testRound(id = 'mr_1', extra: Partial<TestRound> = {}): TestRound {
  return {
    id,
    ordinal: 1,
    state: 'handoff',
    revision: 7,
    timezone: 'America/Los_Angeles',
    snapshot: { currency: 'USD', attribution_window: '1d_click' },
    assets: [],
    handoff: {
      id: 'mh_1',
      state: 'ready',
      error_code: null,
      manifest_hash: 'h',
      quality_current: true,
      entries: ENTRIES,
    },
    bindings: [],
    batches: [],
    ...extra,
  } as unknown as TestRound;
}

function comparison(
  id: string,
  label: string,
  versions: string[],
  extra: Record<string, unknown> = {}
) {
  return {
    id,
    label,
    asset_version_ids: versions,
    spend: '0.00',
    purchases: '0',
    cost_per_purchase: null,
    remaining_purchases: 20,
    conditions_changed: false,
    adds_to_cart: null,
    cost_per_add_to_cart: null,
    remaining_adds_to_cart: null,
    ...extra,
  };
}

function addsProgress(extra: Partial<TestProgress> = {}): TestProgress {
  return {
    test_id: 'mp_test',
    round_id: 'mr_1',
    revision: 7,
    provisional: true,
    currency: 'USD',
    target_cost: '30.00',
    min_purchases: 20,
    min_adds_to_cart: 20,
    effective_start_date: '2026-11-26',
    effective_end_date: '2026-12-02',
    result_date: '2026-12-11',
    data_through: '2026-11-29',
    comparisons: [
      comparison('g1', 'Plug in at night', ['av_1'], {
        spend: '150.00',
        adds_to_cart: '5',
        cost_per_add_to_cart: '30.00',
        remaining_adds_to_cart: 15,
      }),
      comparison('g2', 'Safe outdoors', ['av_3'], {
        spend: '90.00',
        adds_to_cart: '0',
        cost_per_add_to_cart: null,
        remaining_adds_to_cart: 20,
      }),
    ],
    deviations: [],
    changed_ads: [],
    ...extra,
  } as unknown as TestProgress;
}

function resultOf(extra: Partial<TestResult> = {}): TestResult {
  return {
    test_id: 'mp_test',
    round_id: 'mr_1',
    schedule: {
      test_id: 'mp_test',
      round_id: 'mr_1',
      revision: 7,
      start_date: '2026-11-26',
      end_date: '2026-12-02',
      effective_start_date: '2026-11-26',
      effective_end_date: '2026-12-02',
      ended_early: false,
      result_date: '2026-12-11',
      start_movable: true,
      changes: [],
    },
    mature: false,
    min_purchases: 20,
    scope: 'these_ads',
    evaluation_id: null,
    evaluated_at: null,
    current: false,
    comparisons: [],
    ...extra,
  } as unknown as TestResult;
}

function group(over: Partial<LadderGroup> = {}): LadderGroup {
  return {
    id: 'g_a',
    label: 'Charges in 20 minutes',
    combination_ids: ['c_a'],
    outcome: 'won',
    goal: null,
    spend: '300.00',
    adds_to_cart: '40',
    purchases: null,
    estimate: '7.50',
    interval_low: '6.00',
    interval_high: '9.50',
    remaining: 0,
    reason_codes: [],
    ads: [
      {
        asset_version_id: 'av_3',
        spend: '150.00',
        adds_to_cart: '22',
        purchases: null,
        estimate: '6.80',
      },
    ],
    ...over,
  };
}
const LOSER = group({
  id: 'g_b',
  label: 'Fits any glovebox',
  outcome: 'lost',
  adds_to_cart: '20',
  estimate: '15.00',
  ads: [],
});

function ladderRound(over: Partial<LadderRound> = {}): LadderRound {
  return {
    id: 'mr_1',
    ordinal: 1,
    state: 'handoff',
    compares: 'claims',
    metric: 'cost_per_add_to_cart',
    attribution_window: '1d_click',
    start_date: '2026-11-26',
    end_date: '2026-12-02',
    effective_start_date: '2026-11-26',
    effective_end_date: '2026-12-02',
    result_date: '2026-12-11',
    evaluation_id: null,
    evaluated_at: null,
    current: false,
    result: null,
    relative_status: null,
    why_not_separated: null,
    limitations: [],
    groups: [],
    top_two: [],
    qc_changed_after_start: [],
    changed_ads: [],
    ...over,
  } as LadderRound;
}
const READ = {
  state: 'evaluated',
  evaluation_id: 'ev_1',
  evaluated_at: '2026-12-12T09:00:00Z',
  current: true,
  result: 'winner',
  groups: [group(), LOSER],
  limitations: ['Only one week of delivery.'],
} as Partial<LadderRound>;

function ladderOf(
  rounds: LadderRound[],
  extra: Partial<MarketingLadder> = {}
): MarketingLadder {
  const latest = rounds[rounds.length - 1];
  return {
    test_id: 'mp_test',
    revision: 5,
    product_id: 'prod_home',
    source_project_id: 'mp_ideas',
    execution_mode: 'byok',
    adds_to_cart_tracked: true,
    target_cost: '30.00',
    currency: 'USD',
    rounds,
    current_round_id: latest.id,
    ended: false,
    next_steps: [],
    recommended_step: null,
    cap: {
      media_budget: '3600.00',
      max_small_rounds: 3,
      spent: '1200.00',
      remaining_budget: '2400.00',
      rounds_used: rounds.length,
      remaining_rounds: 2,
    },
    standing: { kind: 'none', metric: null, groups: [] },
    ...extra,
  } as MarketingLadder;
}

/** What the server says for the latest round: arrange the five reads. */
function arrange(options: {
  ladder: MarketingLadder;
  roundIds?: string[];
  round?: TestRound;
  progress?: TestProgress;
  result?: TestResult;
}) {
  const latest = options.ladder.rounds[options.ladder.rounds.length - 1];
  const ids = options.roundIds ?? options.ladder.rounds.map((r) => r.id);
  mockGateway.getMarketingLadder.mockResolvedValue(ok(options.ladder));
  mockGateway.getMarketingTest.mockResolvedValue(ok(testOf(latest.id, ids)));
  mockGateway.getMarketingRound.mockResolvedValue(
    ok({
      id: latest.id,
      data: options.round ?? testRound(latest.id),
    })
  );
  mockGateway.getMarketingTestProgress.mockResolvedValue(
    ok(options.progress ?? addsProgress({ round_id: latest.id } as never))
  );
  mockGateway.getMarketingTestResult.mockResolvedValue(
    ok(options.result ?? resultOf({ round_id: latest.id } as never))
  );
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

function renderPage() {
  return render(
    <Fresh>
      <TestInProgress productId="prod_home" testId="mp_test" />
    </Fresh>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery = {};
  env.testLadderEnabled = true;
  mockGateway.listMarketingTests.mockResolvedValue(
    ok({ product_id: 'prod_home', tests: [], earlier_tests: [] })
  );
});
afterEach(() => {
  env.testLadderEnabled = false;
});

async function page() {
  return screen.findByTestId('ladder-run');
}

describe('a ladder test, round 1 running (adds to cart)', () => {
  beforeEach(() => {
    arrange({ ladder: ladderOf([ladderRound()]) });
  });

  it('shows the title, the summary and the progress bar', async () => {
    renderPage();
    await page();
    expect(
      screen.getByRole('heading', { name: 'Round 1: claims' })
    ).toBeInTheDocument();
    expect(
      screen.getByText('2 claims · judged by cost per add to cart')
    ).toBeInTheDocument();
    expect(screen.getByTestId('ladder-progress')).toBeInTheDocument();
    expect(
      screen.getByText(/Round 1 · \$1,200 of \$3,600 spent/)
    ).toBeInTheDocument();
    // Not today's summary, which reads orders and the round-1 plan.
    expect(screen.queryByText(/goal/i)).toBeNull();
  });

  it('asks for the adds to cart in the numbers', async () => {
    renderPage();
    await page();
    expect(mockGateway.getMarketingTestProgress).toHaveBeenCalledWith(
      expect.objectContaining({ includeAddsToCart: true })
    );
  });

  it('puts the attribution up front, in a box of its own', async () => {
    renderPage();
    await page();
    const note = screen.getByTestId('ladder-attribution');
    expect(note).toHaveTextContent(
      'This round uses 1-day click attribution. Set it on every ad set in Meta, and choose it when you export the report.'
    );
    expect(note).not.toHaveTextContent('so change it');
    expect(note.querySelector('.font-semibold')).not.toBeNull();
  });

  it('writes adds, cost per add and what is still short, never goal, orders or the minimum orders', async () => {
    renderPage();
    await page();
    const numbers = screen.getByTestId('test-numbers');
    const [first, second] =
      within(numbers).getAllByTestId('numbers-comparison');
    expect(first).toHaveTextContent('Adds to cart');
    expect(first).toHaveTextContent('Per add to cart');
    expect(first).toHaveTextContent('$30');
    expect(first).toHaveTextContent(
      '15 more adds to cart needed for a verdict (at least 20).'
    );
    expect(second).toHaveTextContent('No adds to cart yet');
    expect(numbers).not.toHaveTextContent(/goal|Orders|orders/);
    expect(numbers).toHaveTextContent('Not a conclusion');
  });

  it('says enough adds when none are short', async () => {
    arrange({
      ladder: ladderOf([ladderRound()]),
      progress: addsProgress({
        comparisons: [
          comparison('g1', 'Plug in at night', ['av_1'], {
            adds_to_cart: '25',
            cost_per_add_to_cart: '6.00',
            remaining_adds_to_cart: 0,
          }),
        ],
      } as never),
    });
    renderPage();
    await page();
    expect(screen.getByTestId('test-numbers')).toHaveTextContent(
      'Enough adds to cart for a verdict (at least 20).'
    );
  });

  it('words step 3 without orders', async () => {
    renderPage();
    await page();
    const steps = screen.getByRole('list', { name: 'Steps of the test' });
    expect(steps).toHaveTextContent(
      'Once the round is over and Meta has credited the results to the ads.'
    );
    expect(steps).not.toHaveTextContent(/order/i);
  });

  it('does not use the old result block or the order-based summary', async () => {
    renderPage();
    await page();
    expect(screen.queryByTestId('test-result')).toBeNull();
    expect(screen.queryByText(/run-result-not-yet/)).toBeNull();
    expect(screen.queryByText(/per order|The result comes from/)).toBeNull();
    expect(
      screen.getByText(
        /Round 1's result can be read from .*Meta has credited the results to the ads\./
      )
    ).toBeInTheDocument();
  });

  it('is one column, with buttons that are tall enough', async () => {
    renderPage();
    await page();
    const root = screen.getByTestId('ladder-run');
    expect(root.className).toContain('space-y-6');
    expect(root.className).not.toMatch(/\bgrid-cols-[2-9]\b|overflow-x/);
    expect(
      screen.getByRole('button', { name: 'Stop here' }).className
    ).toContain('min-h-11');
  });
});

describe('a ladder test on a later round', () => {
  it("lists the earlier rounds, newest first, folded, with each round's cards", async () => {
    const one = ladderRound({ ...READ, id: 'mr_1', ordinal: 1 });
    const two = ladderRound({
      ...READ,
      id: 'mr_2',
      ordinal: 2,
      compares: 'expressions',
      result: 'no_conclusion',
      why_not_separated: 'overlapping',
      groups: [
        group({ id: 'g_c', label: 'Easy to carry', outcome: 'not_yet' }),
      ],
    });
    const three = ladderRound({
      id: 'mr_3',
      ordinal: 3,
      compares: 'elements',
      metric: 'cpa',
      attribution_window: '7d_click_1d_view',
    });
    arrange({
      ladder: ladderOf([one, two, three]),
      progress: addsProgress({
        round_id: 'mr_3',
        comparisons: [
          comparison('g1', 'Plug in at night', ['av_1'], { spend: '10.00' }),
        ],
      } as never),
    });
    renderPage();
    await page();
    const earlier = screen.getByTestId('ladder-earlier');
    expect(
      within(earlier).getByRole('heading', { name: 'Earlier rounds' })
    ).toBeInTheDocument();
    const rounds = within(earlier).getAllByTestId('ladder-earlier-round');
    expect(rounds).toHaveLength(2);
    expect(rounds[0]).toHaveTextContent('Round 2: no clear winner');
    expect(rounds[1]).toHaveTextContent('Round 1: “Charges in 20 minutes” won');
    // Folded; opened, they hold the group cards and no buttons.
    // The sentence is on the summary only, not repeated inside.
    for (const r of rounds)
      expect(within(r).getAllByText(/^Round \d: /)).toHaveLength(1);
    expect(rounds[1].tagName).toBe('DETAILS');
    expect(rounds[1]).not.toHaveAttribute('open');
    expect(within(rounds[1]).getAllByTestId('ladder-group')).toHaveLength(2);
    expect(within(rounds[1]).queryByRole('button')).toBeNull();
    expect(within(rounds[1]).queryByTestId('ladder-next-steps')).toBeNull();
    // The element round: judged by orders, and the attribution changed.
    expect(screen.getByTestId('ladder-attribution')).toHaveTextContent(
      'The last round used 1-day click, so change it for this round.'
    );
  });

  it('adds no "change it" sentence when the attribution is the same', async () => {
    const one = ladderRound({ ...READ, id: 'mr_1', ordinal: 1 });
    const two = ladderRound({
      id: 'mr_2',
      ordinal: 2,
      compares: 'expressions',
    });
    arrange({ ladder: ladderOf([one, two]) });
    renderPage();
    await page();
    const note = screen.getByTestId('ladder-attribution');
    expect(note).toHaveTextContent('This round uses 1-day click attribution');
    expect(note).not.toHaveTextContent('change it');
  });

  it('keeps the progress bar, the attribution and the earlier rounds while the new round has no package', async () => {
    const one = ladderRound({ ...READ, id: 'mr_1', ordinal: 1 });
    const two = ladderRound({
      id: 'mr_2',
      ordinal: 2,
      compares: 'expressions',
      state: 'reviewing',
    });
    arrange({
      ladder: ladderOf([one, two]),
      round: testRound('mr_2', {
        state: 'reviewing',
        handoff: null,
      } as never),
    });
    renderPage();
    await screen.findByTestId('ladder-run');
    expect(screen.getByTestId('test-not-running')).toBeInTheDocument();
    expect(screen.getByTestId('ladder-progress')).toBeInTheDocument();
    expect(screen.getByTestId('ladder-attribution')).toBeInTheDocument();
    expect(screen.getByTestId('ladder-earlier')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Stop here' })
    ).toBeInTheDocument();
  });
});

describe('a click-rate round and an order round', () => {
  it('writes only the spend and one sentence for a click-rate round', async () => {
    arrange({
      ladder: ladderOf([ladderRound({ metric: 'ctr' })], {
        adds_to_cart_tracked: false,
      }),
      progress: addsProgress({
        min_adds_to_cart: null,
        comparisons: [
          comparison('g1', 'Plug in at night', ['av_1'], { spend: '150.00' }),
        ],
      } as never),
    });
    renderPage();
    await page();
    const numbers = screen.getByTestId('test-numbers');
    expect(numbers).toHaveTextContent('Spent');
    expect(numbers).toHaveTextContent('$150');
    expect(numbers).toHaveTextContent(
      'This round is judged by link click-through rate; clicks and impressions are counted in the result.'
    );
    expect(numbers).not.toHaveTextContent(/goal|Orders|orders|add/);
  });

  it("keeps today's numbers for an order round", async () => {
    arrange({
      ladder: ladderOf([ladderRound({ compares: 'elements', metric: 'cpa' })]),
    });
    renderPage();
    await page();
    const numbers = screen.getByTestId('test-numbers');
    expect(numbers).toHaveTextContent('Orders');
    expect(numbers).toHaveTextContent('Per order (goal $30)');
    expect(numbers).toHaveTextContent(
      '20 more orders needed for a verdict (at least 20).'
    );
    expect(
      screen.getByRole('list', { name: 'Steps of the test' })
    ).toHaveTextContent(/order/i);
  });
});

describe('the latest round has a result', () => {
  const won = ladderRound({
    ...READ,
    id: 'mr_1',
    ordinal: 1,
    qc_changed_after_start: [],
  });
  const mature = resultOf({
    mature: true,
    evaluation_id: 'ev_1',
    current: true,
  } as never);

  it('gives the sentence, the cards and the next step, and leaves the old sentences out', async () => {
    arrange({
      ladder: ladderOf([won], {
        next_steps: ['expressions', 'end'],
        recommended_step: 'expressions',
      }),
      result: mature,
    });
    renderPage();
    await page();
    expect(
      screen.getByRole('heading', {
        name: 'Round 1: “Charges in 20 minutes” won',
      })
    ).toBeInTheDocument();
    expect(screen.getAllByTestId('ladder-group')).toHaveLength(2);
    const next = screen.getByTestId('ladder-next-expressions');
    expect(next).toHaveTextContent('Suggested');
    expect(next).toHaveTextContent('Compare ways of telling');
    expect(screen.queryByText(/hasn't been read|can be read from/)).toBeNull();
    // Today's result block is not used.
    expect(screen.queryByTestId('test-result')).toBeNull();
    // The latest round's ad names come from the package.
    const ads = within(screen.getAllByTestId('ladder-group')[0]);
    expect(ads.getByText(/^Rain ad · /)).toBeInTheDocument();
  });

  it('passes the page\'s own busy state and the free "see the result" along', async () => {
    arrange({
      ladder: ladderOf([{ ...won, current: false }]),
      result: resultOf({
        mature: true,
        evaluation_id: 'ev_1',
        current: false,
      } as never),
    });
    mockGateway.evaluateMarketingRound.mockResolvedValue(ok({}));
    renderPage();
    await page();
    fireEvent.click(
      screen.getByRole('button', { name: 'See the result again' })
    );
    await waitFor(() =>
      expect(mockGateway.evaluateMarketingRound).toHaveBeenCalledWith(
        expect.objectContaining({ roundId: 'mr_1', expectedRevision: 7 })
      )
    );
  });

  it('shows "See the result" past the result date when nothing was evaluated, with the round\'s revision', async () => {
    arrange({
      ladder: ladderOf([ladderRound()]),
      result: resultOf({ mature: true } as never),
    });
    mockGateway.evaluateMarketingRound.mockResolvedValue(ok({}));
    renderPage();
    await page();
    expect(
      screen.getByText('The round is over and its result can be read.')
    ).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'See the result' });
    expect(button.className).toContain('min-h-11');
    // Both are offered: seeing the result, and stopping.
    expect(
      screen.getByRole('button', { name: 'Stop here' })
    ).toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() =>
      expect(mockGateway.evaluateMarketingRound).toHaveBeenCalledTimes(1)
    );
    expect(mockGateway.evaluateMarketingRound).toHaveBeenCalledWith(
      expect.objectContaining({ roundId: 'mr_1', expectedRevision: 7 })
    );
  });

  it('offers no next step and no recommendation when the round has no conclusion', async () => {
    arrange({
      ladder: ladderOf(
        [
          ladderRound({
            ...READ,
            result: 'no_conclusion',
            why_not_separated: 'short_of_data',
            groups: [group({ outcome: 'not_yet', remaining: 5 })],
          }),
        ],
        { next_steps: ['rerun_top_two', 'end'], recommended_step: null }
      ),
      result: mature,
    });
    renderPage();
    await page();
    expect(screen.queryByText('Suggested')).toBeNull();
    expect(
      screen.getByText(
        'No conclusion this round, so nothing is recommended. Any of these can follow:'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText("Some groups don't have enough data yet.")
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/goal|Meets/i);
  });
});

describe("the ladder is read again after the round's own commands", () => {
  const evaluated = ladderRound({
    ...READ,
    id: 'mr_1',
    ordinal: 1,
    qc_changed_after_start: [],
  });
  const mature = resultOf({
    mature: true,
    evaluation_id: 'ev_1',
    current: true,
  } as never);

  it('shows the sentence and the cards after "See the result", without a reload', async () => {
    arrange({
      ladder: ladderOf([ladderRound()]),
      result: resultOf({ mature: true } as never),
    });
    let done = false;
    mockGateway.evaluateMarketingRound.mockImplementation(async () => {
      done = true;
      return ok({});
    });
    mockGateway.getMarketingLadder.mockImplementation(async () =>
      ok(
        done
          ? ladderOf([evaluated], {
              next_steps: ['expressions', 'end'],
              recommended_step: 'expressions',
            })
          : ladderOf([ladderRound()])
      )
    );
    renderPage();
    await page();
    expect(screen.queryAllByTestId('ladder-group')).toHaveLength(0);
    const reads = mockGateway.getMarketingLadder.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'See the result' }));
    expect(
      await screen.findByRole('heading', {
        name: 'Round 1: “Charges in 20 minutes” won',
      })
    ).toBeInTheDocument();
    expect(mockGateway.getMarketingLadder.mock.calls.length).toBeGreaterThan(
      reads
    );
    expect(screen.getAllByTestId('ladder-group')).toHaveLength(2);
    expect(mockGateway.evaluateMarketingRound).toHaveBeenCalledTimes(1);
  });

  it('shows "See the result again" and no suggestion once a new report is confirmed on an evaluated round', async () => {
    arrange({
      ladder: ladderOf([evaluated], {
        next_steps: ['expressions', 'end'],
        recommended_step: 'expressions',
      }),
      result: mature,
    });
    let confirmed = false;
    mockGateway.previewMarketingTestReport.mockResolvedValue(
      ok({
        id: 'mmb_1',
        round_id: 'mr_1',
        state: 'preview',
        filename: 'acme-charge-report.csv',
        raw_hash: 'r',
        created_at: '2026-11-30T08:00:00+00:00',
        ad_account_id: '1234',
        account_timezone: 'America/Los_Angeles',
        currency: 'USD',
        attribution_window: '1d_click',
        first_date: '2026-11-26',
        last_date: '2026-11-29',
        row_count: 9,
        issues: [],
        counted_rows: 9,
        replaces_rows: 0,
        replaced_rows: 0,
        excluded: [],
      })
    );
    mockGateway.suggestMarketingTestBindings.mockResolvedValue(
      ok({
        round_id: 'mr_1',
        batch_id: 'mmb_1',
        ad_account_id: '1234',
        ad_name_column: 'Ad name',
        locked: false,
        entries: [
          {
            entry_id: 'e1',
            ad_name: ENTRIES[0].ad_name,
            display_name: null,
            asset_version_id: 'av_1',
            asset_code: 'MK-e1',
          },
        ],
        ads: [
          {
            ad_id: '2001',
            ad_names: [ENTRIES[0].ad_name],
            status: 'suggested',
            entry_id: 'e1',
            key_kind: 'ma_key',
            candidate_entry_ids: ['e1'],
            other_round_ids: [],
          },
        ],
      })
    );
    mockGateway.confirmMarketingTestBindings.mockResolvedValue(
      ok({ round_id: 'mr_1' })
    );
    mockGateway.confirmMarketingTestReport.mockImplementation(async () => {
      confirmed = true;
      return ok({
        id: 'mmb_1',
        round_id: 'mr_1',
        state: 'confirmed',
        filename: 'acme-charge-report.csv',
        counted_rows: 9,
        replaces_rows: 0,
        replaced_rows: 0,
        excluded: [],
        issues: [],
      });
    });
    mockGateway.getMarketingLadder.mockImplementation(async () =>
      ok(
        // The server stops recommending once the round's numbers are outdated.
        ladderOf([{ ...evaluated, current: !confirmed }], {
          next_steps: ['expressions', 'end'],
          recommended_step: confirmed ? null : 'expressions',
        })
      )
    );
    renderPage();
    await page();
    expect(screen.getByText('Suggested')).toBeInTheDocument();
    const CSV = 'Day,Ad ID,Ad name,Amount spent (USD)\n2026-11-26,2001,x,40\n';
    const input = (await screen.findByLabelText(
      'Report file (CSV)'
    )) as HTMLInputElement;
    const file = new File([CSV], 'acme-charge-report.csv', {
      type: 'text/csv',
    });
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(CSV) });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Meta ad account ID'), {
      target: { value: '1234' },
    });
    await waitFor(() =>
      expect(screen.getByTestId('report-upload-button')).toBeEnabled()
    );
    fireEvent.click(screen.getByTestId('report-upload-button'));
    fireEvent.click(await screen.findByTestId('binding-confirm-button'));
    fireEvent.click(await screen.findByTestId('report-confirm-button'));
    expect(
      await screen.findByRole('button', { name: 'See the result again' })
    ).toBeInTheDocument();
    expect(screen.queryByText('Suggested')).toBeNull();
  });
});

describe('notes on the round', () => {
  it('says how many ads were rejected after the round started', async () => {
    arrange({
      ladder: ladderOf([
        ladderRound({ qc_changed_after_start: ['av_1', 'av_3'] } as never),
      ]),
    });
    renderPage();
    await page();
    expect(screen.getByTestId('ladder-qc-changed')).toHaveTextContent(
      "2 ads were rejected in review after this round started. This round still uses them; the next round won't."
    );
  });

  it('says nothing about rejected ads when there are none', async () => {
    arrange({ ladder: ladderOf([ladderRound()]) });
    renderPage();
    await page();
    expect(screen.queryByTestId('ladder-qc-changed')).toBeNull();
  });

  it('says it is example data in mock mode', async () => {
    arrange({ ladder: ladderOf([ladderRound()], { execution_mode: 'mock' }) });
    renderPage();
    await page();
    expect(
      screen.getByText(
        'These are example numbers, not results of real delivery.'
      )
    ).toBeInTheDocument();
  });

  it('has no example-data note for real delivery', async () => {
    arrange({ ladder: ladderOf([ladderRound()]) });
    renderPage();
    await page();
    expect(screen.queryByText(/example numbers/)).toBeNull();
  });
});

describe('Stop here', () => {
  const ladder = ladderOf([ladderRound()]);
  beforeEach(() => {
    arrange({ ladder });
  });

  it('asks first: nothing is sent until the user confirms', async () => {
    renderPage();
    await page();
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
    expect(
      screen.getByText(/the round that's still open is closed/)
    ).toBeInTheDocument();
    expect(mockGateway.endMarketingLadder).not.toHaveBeenCalled();
    const confirm = screen.getByRole('button', { name: 'End this test' });
    expect(confirm.className).toContain('min-h-11');
    expect(confirm.className).toContain('bg-red-');
    fireEvent.click(screen.getByRole('button', { name: 'Keep going' }));
    expect(screen.queryByRole('button', { name: 'End this test' })).toBeNull();
    expect(mockGateway.endMarketingLadder).not.toHaveBeenCalled();
  });

  it('ends the test with the ladder revision and the note, and sends a double click once', async () => {
    let finish: (value: unknown) => void = () => {};
    mockGateway.endMarketingLadder.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    renderPage();
    await page();
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
    fireEvent.change(screen.getByLabelText('Anything to note (optional)'), {
      target: { value: 'Moving to a new product.' },
    });
    expect(
      screen.getByLabelText('Anything to note (optional)')
    ).toHaveAttribute('maxlength', '1000');
    const confirm = screen.getByRole('button', { name: 'End this test' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mockGateway.endMarketingLadder).toHaveBeenCalledTimes(1);
    expect(confirm).toBeDisabled();
    expect(mockGateway.endMarketingLadder).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      testId: 'mp_test',
      expectedRevision: 5,
      body: { note: 'Moving to a new product.' },
    });
    const ended = ladderOf([ladderRound({ state: 'closed' })], {
      ended: true,
      revision: 6,
      standing: { kind: 'none', metric: null, groups: [] },
    });
    mockGateway.getMarketingLadder.mockResolvedValue(ok(ended));
    await act(async () => {
      finish(ok(ended));
    });
    await screen.findByText('This test found no leading combination.');
    // The page reads the round again too.
    expect(mockGateway.getMarketingTest.mock.calls.length).toBeGreaterThan(1);
    expect(screen.queryByRole('button', { name: 'Stop here' })).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'This test has ended.' })
    ).toBeInTheDocument();
  });

  it('says so, and reads again, when the test had already ended', async () => {
    mockGateway.endMarketingLadder.mockResolvedValue(refused('ladder_ended'));
    renderPage();
    await page();
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
    fireEvent.click(screen.getByRole('button', { name: 'End this test' }));
    expect(
      await screen.findByText('This test had already ended.')
    ).toBeInTheDocument();
    expect(mockGateway.getMarketingLadder.mock.calls.length).toBeGreaterThan(1);
  });

  it('says the test just changed, and reads again, when the revision is stale', async () => {
    mockGateway.endMarketingLadder.mockResolvedValue(
      refused('stale_marketing_revision')
    );
    renderPage();
    await page();
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
    fireEvent.click(screen.getByRole('button', { name: 'End this test' }));
    expect(
      await screen.findByText('This test just changed. Take another look.')
    ).toBeInTheDocument();
    expect(mockGateway.getMarketingLadder.mock.calls.length).toBeGreaterThan(1);
  });

  it('says another refusal in its own words', async () => {
    mockGateway.endMarketingLadder.mockResolvedValue(refused('forbidden', 403));
    renderPage();
    await page();
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
    fireEvent.click(screen.getByRole('button', { name: 'End this test' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('lets the user try again, with the same action, when no answer came', async () => {
    mockGateway.endMarketingLadder
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(refused('ladder_ended'));
    renderPage();
    await page();
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
    fireEvent.click(screen.getByRole('button', { name: 'End this test' }));
    expect(
      await screen.findByText(
        'No answer came. Try again; it will not be done twice.'
      )
    ).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'End this test' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await screen.findByText('This test had already ended.');
    const [one, two] = mockGateway.endMarketingLadder.mock.calls;
    expect(two[0].actionInstanceId).toBe(one[0].actionInstanceId);
  });
});

describe('an ended test', () => {
  const closed = (extra: Partial<LadderRound> = {}) =>
    ladderRound({ ...READ, state: 'closed', ...extra });
  const endedOf = (
    standing: MarketingLadder['standing'],
    rounds = [closed()]
  ) =>
    ladderOf(rounds, {
      ended: true,
      standing,
      next_steps: ['expressions'],
      recommended_step: 'expressions',
    });
  const standingGroup = {
    id: 'g_a',
    label: 'Charges in 20 minutes',
    combination_ids: [],
    outcome: 'won',
    goal: 'meets_goal',
    spend: '600.00',
    adds_to_cart: null,
    purchases: '24',
    estimate: '25.00',
    interval_low: '20.00',
    interval_high: '31.00',
    remaining: 0,
    reason_codes: [],
    ads: [],
    round_id: 'mr_3',
    ordinal: 3,
  };

  it('lists the combinations that met the goal by orders, above the last result', async () => {
    arrange({
      ladder: endedOf(
        {
          kind: 'passed_by_orders',
          metric: 'cpa',
          groups: [standingGroup],
        } as never,
        [closed({ compares: 'elements', metric: 'cpa' })]
      ),
    });
    renderPage();
    await page();
    const standing = screen.getByTestId('ladder-standing');
    expect(standing).toHaveTextContent(
      'Combinations that met the goal by orders'
    );
    expect(standing).toHaveTextContent('Charges in 20 minutes');
    expect(standing).toHaveTextContent('$25 per order');
    expect(standing).toHaveTextContent('24 orders');
    expect(standing).toHaveTextContent('About $20–$31');
    expect(standing).toHaveTextContent(
      'Not ready to scale yet: it has to meet the goal again, with new ads, in a later round.'
    );
    // Above the latest round's result, and no next steps once ended.
    const result = screen.getByTestId('ladder-round-result');
    expect(
      standing.compareDocumentPosition(result) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByTestId('ladder-next-steps')).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'This test has ended.' })
    ).toBeInTheDocument();
    expect(screen.getAllByText('This test has ended.')).toHaveLength(1);
    expect(screen.getByTestId('ladder-progress-line')).toHaveTextContent(
      '$1,200 of $3,600 spent over 1 round'
    );
  });

  it('names the leader by adds to cart, not yet confirmed by orders', async () => {
    arrange({
      ladder: endedOf({
        kind: 'leading',
        metric: 'cost_per_add_to_cart',
        groups: [standingGroup],
      } as never),
    });
    renderPage();
    await page();
    expect(screen.getByTestId('ladder-standing')).toHaveTextContent(
      'Leading by adds to cart: Charges in 20 minutes, not yet confirmed by orders.'
    );
    expect(screen.getByTestId('ladder-standing')).not.toHaveTextContent(/goal/);
  });

  it('names the leader by click-through rate', async () => {
    arrange({
      ladder: endedOf(
        {
          kind: 'leading',
          metric: 'ctr',
          groups: [standingGroup],
        } as never,
        [closed({ metric: 'ctr' })]
      ),
    });
    renderPage();
    await page();
    expect(screen.getByTestId('ladder-standing')).toHaveTextContent(
      'Leading by link click-through rate: Charges in 20 minutes, not yet confirmed by orders.'
    );
  });

  it('says so when nothing led', async () => {
    arrange({
      ladder: endedOf({ kind: 'none', metric: null, groups: [] }),
    });
    renderPage();
    await page();
    expect(screen.getByTestId('ladder-standing')).toHaveTextContent(
      'This test found no leading combination.'
    );
    expect(screen.queryByRole('button', { name: 'Stop here' })).toBeNull();
  });

  it('shows no standing while the test is running', async () => {
    arrange({ ladder: ladderOf([ladderRound()]) });
    renderPage();
    await page();
    expect(screen.queryByTestId('ladder-standing')).toBeNull();
  });
});

describe('handing a group that met the goal by orders off to localization (#420)', () => {
  const PASSED = group({
    id: 'g_p',
    label: 'New headline',
    goal: 'meets_goal',
    purchases: '24',
    estimate: '25.00',
  });
  const orders = (id: string, ordinal: number, extra = {}) =>
    ladderRound({
      ...READ,
      id,
      ordinal,
      compares: 'elements',
      metric: 'cpa',
      result: 'passed',
      evaluation_id: `ev_${ordinal}`,
      groups: [PASSED],
      ...extra,
    });
  const passedIn = (...rounds: LadderRound[]) =>
    ({
      kind: 'passed_by_orders',
      metric: 'cpa',
      groups: rounds.map((round) => ({
        ...PASSED,
        round_id: round.id,
        ordinal: round.ordinal,
      })),
    }) as never;
  const blocks = () =>
    screen
      .queryAllByTestId('group-handoff')
      .map((block) => block.getAttribute('data-round'));

  it("sits under the round's result while the test runs", async () => {
    const three = orders('mr_3', 3);
    arrange({ ladder: ladderOf([three], { standing: passedIn(three) }) });
    renderPage();
    await page();

    const block = within(screen.getByTestId('ladder-round-result')).getByTestId(
      'group-handoff'
    );
    expect(block).toHaveAttribute('data-round', 'mr_3');
    expect(block).toHaveAttribute('data-currency', 'USD');
    expect(block).toHaveAttribute('data-stamp', 'ev_3');
    // One block for the group on the page.
    expect(blocks()).toEqual(['mr_3']);
  });

  it("sits in an earlier round's fold when a later round is running", async () => {
    const three = orders('mr_3', 3);
    const four = ladderRound({
      id: 'mr_4',
      ordinal: 4,
      compares: 'elements',
      metric: 'cpa',
    });
    arrange({ ladder: ladderOf([three, four], { standing: passedIn(three) }) });
    renderPage();
    await page();

    expect(blocks()).toEqual(['mr_3']);
    expect(
      within(screen.getByTestId('ladder-earlier-round')).getByTestId(
        'group-handoff'
      )
    ).toBeInTheDocument();
    // Not under the running round's own (unread) result, which comes first.
    expect(
      within(screen.getAllByTestId('ladder-round-result')[0]).queryByTestId(
        'group-handoff'
      )
    ).toBeNull();
  });

  it('moves under the standing once the test has ended, one for each round that passed', async () => {
    const three = orders('mr_3', 3);
    const four = orders('mr_4', 4, { state: 'closed' });
    arrange({
      ladder: ladderOf([three, four], {
        ended: true,
        standing: passedIn(three, four),
      }),
    });
    renderPage();
    await page();

    expect(blocks()).toEqual(['mr_3', 'mr_4']);
    const standing = screen.getByTestId('ladder-standing');
    expect(within(standing).getAllByTestId('group-handoff')).toHaveLength(2);
  });

  it('is not offered for a group that only leads by adds to cart or clicks', async () => {
    const one = ladderRound({ ...READ });
    arrange({
      ladder: ladderOf([one], {
        standing: {
          kind: 'leading',
          metric: 'cost_per_add_to_cart',
          groups: [{ ...group(), round_id: 'mr_1', ordinal: 1 }],
        } as never,
      }),
    });
    renderPage();
    await page();
    expect(blocks()).toEqual([]);

    // Nor for an order round none of whose groups met the goal.
    const failed = orders('mr_3', 3, {
      result: 'none_passed',
      groups: [group({ goal: 'misses_goal' })],
    });
    arrange({ ladder: ladderOf([failed]) });
    renderPage();
    await waitFor(() =>
      expect(screen.getAllByTestId('ladder-run')).toHaveLength(2)
    );
    expect(blocks()).toEqual([]);
  });
});

describe('stopped mid-round', () => {
  it('still shows the numbers so far and the standing when the round closed with no result', async () => {
    arrange({
      ladder: ladderOf([ladderRound({ state: 'closed', result: null })], {
        ended: true,
        standing: { kind: 'none', metric: null, groups: [] },
      }),
    });
    renderPage();
    await page();
    expect(screen.getByTestId('test-numbers')).toBeInTheDocument();
    expect(screen.getByTestId('ladder-standing')).toHaveTextContent(
      'This test found no leading combination.'
    );
    expect(screen.queryByRole('button', { name: 'Stop here' })).toBeNull();
    expect(screen.queryByTestId('ladder-attribution')).toBeNull();
  });
});

describe('an ended test whose latest round was never read', () => {
  it('still offers "See the result" once the result date has passed, and no next steps', async () => {
    arrange({
      ladder: ladderOf([ladderRound({ state: 'closed', result: null })], {
        ended: true,
        next_steps: ['expressions'],
        recommended_step: 'expressions',
      }),
      result: resultOf({ mature: true } as never),
    });
    mockGateway.evaluateMarketingRound.mockResolvedValue(ok({}));
    renderPage();
    await page();
    const button = screen.getByRole('button', { name: 'See the result' });
    expect(screen.queryByTestId('ladder-next-expressions')).toBeNull();
    fireEvent.click(button);
    await waitFor(() =>
      expect(mockGateway.evaluateMarketingRound).toHaveBeenCalledWith(
        expect.objectContaining({ roundId: 'mr_1', expectedRevision: 7 })
      )
    );
  });
});

describe('the ladder page, the small things', () => {
  it('shows only the metric when the round has no groups yet', async () => {
    arrange({
      ladder: ladderOf([ladderRound({ groups: [] })]),
      progress: addsProgress({ comparisons: [] }),
    });
    renderPage();
    await page();
    expect(
      screen.getByText('Judged by cost per add to cart')
    ).toBeInTheDocument();
    expect(screen.queryByText(/0 claims/)).toBeNull();
  });

  it('puts the round without a package under the title as a sub-heading', async () => {
    arrange({
      ladder: ladderOf([ladderRound({ state: 'reviewing' })]),
      round: testRound('mr_1', { handoff: null, state: 'reviewing' } as never),
    });
    renderPage();
    await page();
    const card = screen.getByTestId('test-not-running');
    expect(within(card).getByRole('heading', { level: 3 })).toBeInTheDocument();
    expect(within(card).queryByRole('heading', { level: 2 })).toBeNull();
  });

  async function openEndWarning() {
    renderPage();
    fireEvent.click(
      await screen.findByRole('button', { name: 'End this round early' })
    );
    const form = screen.getByTestId('schedule-end-form');
    fireEvent.change(within(form).getByLabelText('Last day the ads ran'), {
      target: { value: '2026-12-01' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'End early' }));
    return within(form).getByRole('alert');
  }

  it('words the end-early warning by adds to cart, without orders or a goal', async () => {
    arrange({ ladder: ladderOf([ladderRound()]) });
    const warning = await openEndWarning();
    expect(warning).toHaveTextContent('fewer adds to cart');
    expect(warning).not.toHaveTextContent(/orders|goal/);
  });

  it('words the end-early warning by clicks and impressions for a click-rate round', async () => {
    arrange({ ladder: ladderOf([ladderRound({ metric: 'ctr' })]) });
    const warning = await openEndWarning();
    expect(warning).toHaveTextContent('fewer clicks and impressions');
    expect(warning).not.toHaveTextContent(/orders|goal/);
  });

  it("keeps today's end-early warning for an order round", async () => {
    arrange({ ladder: ladderOf([ladderRound({ metric: 'cpa' })]) });
    const warning = await openEndWarning();
    expect(warning).toHaveTextContent('once the orders after it have come in');
  });

  it('moves focus into the "Stop here" confirm, and back to the button when the user keeps going', async () => {
    arrange({ ladder: ladderOf([ladderRound()]) });
    renderPage();
    await page();
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
    expect(document.activeElement).not.toBe(document.body);
    expect(
      screen.getByTestId('ladder-end').contains(document.activeElement)
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Keep going' }));
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Stop here' })
    );
  });
});

describe('what kind of test it is', () => {
  it("shows today's page, with no error, for a step-2 test (404 not a ladder)", async () => {
    mockGateway.getMarketingLadder.mockResolvedValue(
      refused('marketing_ladder_not_found', 404)
    );
    mockGateway.getMarketingTest.mockResolvedValue(
      ok(testOf('mr_1', ['mr_1']))
    );
    mockGateway.getMarketingRound.mockResolvedValue(
      ok({ id: 'mr_1', data: testRound('mr_1') })
    );
    mockGateway.getMarketingTestProgress.mockResolvedValue(ok(addsProgress()));
    mockGateway.getMarketingTestResult.mockResolvedValue(ok(resultOf()));
    renderPage();
    await screen.findByTestId('test-in-progress');
    expect(screen.queryByTestId('ladder-run')).toBeNull();
    expect(screen.queryByTestId('ladder-progress')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Test in progress' })
    ).toBeInTheDocument();
    // Today's page: the plan's own summary and result block.
    expect(screen.getByTestId('test-result')).toBeInTheDocument();
  });

  it('offers to try again when the ladder cannot be read, and reads both again', async () => {
    arrange({ ladder: ladderOf([ladderRound()]) });
    mockGateway.getMarketingLadder.mockResolvedValueOnce(
      refused('internal_error', 500)
    );
    renderPage();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByTestId('test-in-progress')).toBeNull();
    expect(screen.queryByTestId('ladder-run')).toBeNull();
    fireEvent.click(retry);
    await page();
    expect(mockGateway.getMarketingLadder).toHaveBeenCalledTimes(2);
  });

  it('waits for the ladder before choosing a page', async () => {
    arrange({ ladder: ladderOf([ladderRound()]) });
    mockGateway.getMarketingLadder.mockReturnValue(new Promise(() => {}));
    renderPage();
    await waitFor(() =>
      expect(mockGateway.getMarketingTestResult).toHaveBeenCalled()
    );
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByTestId('test-in-progress')).toBeNull();
  });
});

describe('sending the report back on a ladder round', () => {
  const CSV = 'Day,Ad ID,Ad name,Amount spent (USD)\n2026-11-26,2001,x,40\n';
  const mismatch = (row: number) => ({
    row,
    field: 'attribution_window',
    code: 'row_attribution_mismatch',
    params: { expected: '1-day click', found: '7-day click or 1-day view' },
  });

  async function uploadWith(issues: unknown[]) {
    mockGateway.previewMarketingTestReport.mockResolvedValue(
      ok({
        id: 'mmb_1',
        round_id: 'mr_1',
        state: 'preview',
        filename: 'acme-charge-report.csv',
        raw_hash: 'r',
        created_at: '2026-11-30T08:00:00+00:00',
        ad_account_id: '1234',
        account_timezone: 'America/Los_Angeles',
        currency: 'USD',
        attribution_window: '1d_click',
        first_date: '2026-11-26',
        last_date: '2026-11-29',
        row_count: 9,
        issues,
        counted_rows: 0,
        replaces_rows: 0,
        replaced_rows: 0,
        excluded: [],
      })
    );
    arrange({ ladder: ladderOf([ladderRound()]) });
    renderPage();
    await page();
    const input = (await screen.findByLabelText(
      'Report file (CSV)'
    )) as HTMLInputElement;
    const file = new File([CSV], 'acme-charge-report.csv', {
      type: 'text/csv',
    });
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(CSV) });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Meta ad account ID'), {
      target: { value: '1234' },
    });
    await waitFor(() =>
      expect(screen.getByTestId('report-upload-button')).toBeEnabled()
    );
    fireEvent.click(screen.getByTestId('report-upload-button'));
    return screen.findByTestId('report-preview');
  }

  it('words the settings in the round’s attribution, without orders', async () => {
    const preview = await uploadWith([
      {
        row: 0,
        field: 'currency',
        code: 'report_currency_mismatch',
        params: { expected: 'USD', found: 'EUR' },
      },
    ]);
    expect(preview).toHaveTextContent(
      'This round is set up for USD, the America/Los_Angeles time zone and 1-day click attribution.'
    );
    expect(preview).not.toHaveTextContent('orders counted as');
  });

  it('asks for the adds-to-cart column by name', async () => {
    const preview = await uploadWith([
      { row: 1, field: 'adds_to_cart', code: 'required_column_missing' },
    ]);
    const hint = within(preview).getByTestId('report-adds-hint');
    expect(hint).toHaveTextContent('Adds to cart');
    expect(hint).toHaveTextContent('Website adds to cart');
    expect(hint).toHaveTextContent("this round can't be judged");
  });

  it('merges the attribution problems into one line with the number of rows, values as given', async () => {
    const preview = await uploadWith([
      mismatch(1),
      mismatch(1),
      mismatch(3),
      { row: 2, field: 'spend', code: 'missing_value' },
    ]);
    const items = within(preview).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(
      '2 rows use the “7-day click or 1-day view” attribution, but this round uses “1-day click”. Export again with “1-day click”.'
    );
    expect(items[1]).toHaveTextContent('Row 2');
  });

  it('counts the lines it shows in the heading, not the raw problems', async () => {
    const preview = await uploadWith([
      mismatch(1),
      mismatch(1),
      mismatch(3),
      { row: 2, field: 'spend', code: 'missing_value' },
    ]);
    expect(preview).toHaveTextContent('2 problems to fix');
    expect(within(preview).getAllByRole('listitem')).toHaveLength(2);
  });

  it('says "1 row" for a single row, even when it was reported twice', async () => {
    const preview = await uploadWith([mismatch(4), mismatch(4)]);
    const items = within(preview).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(
      '1 row uses the “7-day click or 1-day view”'
    );
  });
});

describe('the next-step cards open into the next round (F4.5)', () => {
  const read = (extra: Partial<LadderRound> = {}) =>
    ladderRound({ ...READ, id: 'mr_1', ordinal: 1, ...extra });
  const mature = resultOf({
    mature: true,
    evaluation_id: 'ev_1',
    current: true,
  } as never);
  const STEPS = ['expressions', 'elements', 'rerun_top_two', 'new_claims'];
  const withSteps = (rounds = [read()], extra: Partial<MarketingLadder> = {}) =>
    ladderOf(rounds, { next_steps: [...STEPS, 'end'] as never, ...extra });
  const openButton = (kind: string) =>
    within(screen.getByTestId(`ladder-next-${kind}`)).queryByRole('button');

  it('gives each step but the end its own button, tall enough, closed at first', async () => {
    arrange({ ladder: withSteps(), result: mature });
    renderPage();
    await page();
    const labels: Record<string, string> = {
      expressions: 'Compare ways of telling',
      elements: 'Compare elements',
      rerun_top_two: 'Rerun the top two',
      new_claims: 'Test new claims',
    };
    for (const kind of STEPS) {
      const button = within(
        screen.getByTestId(`ladder-next-${kind}`)
      ).getByRole('button', { name: labels[kind] });
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(button.className).toContain('min-h-11');
    }
    // The end is "Stop here", never a step card.
    expect(screen.queryByTestId('ladder-next-end')).toBeNull();
    expect(screen.queryByTestId('next-round-expressions')).toBeNull();
  });

  it('opening a step writes next to the address, keeping the other keys', async () => {
    mockQuery = { tab: 'x' };
    arrange({ ladder: withSteps(), result: mature });
    renderPage();
    await page();
    fireEvent.click(openButton('rerun_top_two')!);
    expect(mockReplace).toHaveBeenCalledWith(
      {
        pathname: '/w/[slug]/p/[productId]/tests/[testId]',
        query: { tab: 'x', next: 'rerun_top_two' },
      },
      undefined,
      { shallow: true }
    );
  });

  it('opens the step the address names, with the ideas link, and the others stay closed', async () => {
    mockQuery = { next: 'new_claims' };
    arrange({ ladder: withSteps(), result: mature });
    renderPage();
    await page();
    expect(screen.getByTestId('next-round-new_claims')).toHaveAttribute(
      'data-ideas',
      '/w/acme/p/prod_home/ideas'
    );
    expect(screen.queryByTestId('next-round-expressions')).toBeNull();
    const button = openButton('new_claims')!;
    expect(button).toHaveTextContent('Close');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(openButton('expressions')).toHaveAttribute('aria-expanded', 'false');
  });

  it('the open step’s "Close" is an outline button, not a black one, and as tall (Ruling P)', async () => {
    mockQuery = { next: 'rerun_top_two' };
    arrange({ ladder: withSteps(), result: mature });
    renderPage();
    await page();
    const close = openButton('rerun_top_two')!;
    expect(close).toHaveTextContent('Close');
    const classes = close.className.split(/\s+/);
    expect(classes).not.toContain('bg-gray-900');
    expect(classes).toEqual(
      expect.arrayContaining(['bg-white', 'border-gray-300', 'min-h-11'])
    );
  });

  it('opening another step replaces the first and drops the element; closing removes both', async () => {
    mockQuery = { next: 'elements', element: 'scene', tab: 'x' };
    arrange({ ladder: withSteps(), result: mature });
    renderPage();
    await page();
    expect(screen.getByTestId('next-round-elements')).toBeInTheDocument();
    fireEvent.click(openButton('expressions')!);
    expect(mockReplace).toHaveBeenLastCalledWith(
      {
        pathname: '/w/[slug]/p/[productId]/tests/[testId]',
        query: { tab: 'x', next: 'expressions' },
      },
      undefined,
      { shallow: true }
    );
    fireEvent.click(openButton('elements')!);
    expect(mockReplace).toHaveBeenLastCalledWith(
      {
        pathname: '/w/[slug]/p/[productId]/tests/[testId]',
        query: { tab: 'x' },
      },
      undefined,
      { shallow: true }
    );
  });

  it('ignores an unknown next', async () => {
    mockQuery = { next: 'end' };
    arrange({ ladder: withSteps(), result: mature });
    renderPage();
    await page();
    expect(screen.queryByTestId(/^next-round-/)).toBeNull();
    mockQuery = { next: 'bogus' };
  });

  it('after a round of elements, the elements step reads "Change another element"', async () => {
    arrange({
      ladder: withSteps([read({ compares: 'elements', metric: 'cpa' })]),
      result: mature,
    });
    renderPage();
    await page();
    expect(
      within(screen.getByTestId('ladder-next-elements')).getByRole('button', {
        name: 'Change another element',
      })
    ).toBeInTheDocument();
    expect(openButton('expressions')).toHaveTextContent(
      'Compare ways of telling'
    );
  });

  it('has no buttons once the ladder has ended', async () => {
    mockQuery = { next: 'expressions' };
    arrange({
      ladder: withSteps([read({ state: 'closed' })], { ended: true }),
      result: mature,
    });
    renderPage();
    await page();
    expect(screen.queryByTestId('ladder-next-steps')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.queryByTestId(/^next-round-/)).toBeNull();
  });

  it('has no buttons while the round has no result', async () => {
    mockQuery = { next: 'expressions' };
    arrange({ ladder: withSteps([ladderRound()]) });
    renderPage();
    await page();
    expect(screen.queryByTestId('ladder-next-steps')).toBeNull();
    expect(screen.queryByTestId(/^next-round-/)).toBeNull();
  });

  it('has no buttons when the result is not the current one', async () => {
    mockQuery = { next: 'expressions' };
    arrange({
      ladder: withSteps([read({ current: false })]),
      result: mature,
    });
    renderPage();
    await page();
    expect(
      screen.queryByRole('button', { name: /Compare|Rerun|Test new/ })
    ).toBeNull();
    expect(screen.queryByTestId(/^next-round-/)).toBeNull();
  });
});
