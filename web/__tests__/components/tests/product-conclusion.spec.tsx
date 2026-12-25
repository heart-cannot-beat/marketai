/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { SWRConfig } from 'swr';
import { ProductConclusion } from '@/components/tests/ProductConclusion';
import type { WorkspaceProduct } from '@/lib/products/workspace-products';
import type {
  ConclusionRound,
  ConclusionTest,
  ProductConclusion as Conclusion,
} from '@/lib/tests/product-conclusion';

/**
 * A product's Results view (step 3 design §5.2, #421): the sentence for the
 * test shown, each round with its groups, what can follow a pass and what
 * the product's tests have compared. Every number on the page is one the
 * read gave; the page holds links only, and no internal id shows.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({
    asPath: '/w/acme/p/prod_home/results',
    query: {},
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'MEMBER' },
  }),
}));
const mockGateway = { getMarketingProductConclusion: jest.fn() };
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}

function problem(code: string, status = 503) {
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

type Group = ConclusionRound['groups'][number];

const group = (extra: Partial<Group> = {}): Group => ({
  id: 'group_1',
  label: 'New headline: one charger for the trip',
  combination_ids: ['c1_1'],
  outcome: 'retry_later',
  goal: null,
  spend: '702.00',
  adds_to_cart: null,
  purchases: null,
  estimate: null,
  interval_low: null,
  interval_high: null,
  remaining: 0,
  reason_codes: [],
  ads: [],
  ...extra,
});

const PASSED = group({
  goal: 'meets_goal',
  purchases: '26',
  estimate: '27.000000000000',
  interval_low: '22.400000000000',
  interval_high: '29.100000000000',
});
const ORIGINAL = group({
  id: 'group_2',
  label: 'Original',
  outcome: 'not_yet',
  goal: 'not_clear',
  spend: '714.00',
  purchases: '21',
  estimate: '34.000000000000',
  interval_low: '28.500000000000',
  interval_high: '41.200000000000',
  remaining: 4,
});
const TRIP = group({
  id: 'group_3',
  label: 'On a business trip',
  outcome: 'won',
  spend: '300.00',
  adds_to_cart: '120',
  estimate: '2.500000000000',
  interval_low: '2.100000000000',
  interval_high: '2.900000000000',
});
const DESK = group({
  id: 'group_4',
  label: 'At the desk',
  outcome: 'lost',
  spend: '310.00',
  adds_to_cart: '40',
  estimate: '7.750000000000',
  interval_low: '6.400000000000',
  interval_high: '9.300000000000',
});

const round = (extra: Partial<ConclusionRound> = {}): ConclusionRound => ({
  id: 'mround_3',
  ordinal: 3,
  compares: 'elements',
  metric: 'cpa',
  attribution_window: '7d_click_1d_view',
  start_date: '2026-12-09',
  end_date: '2026-12-22',
  result_date: '2026-12-25',
  status: 'read',
  outdated: false,
  result: 'passed',
  why_not_separated: null,
  groups: [PASSED, ORIGINAL],
  ...extra,
});

const WAYS = round({
  id: 'mround_2',
  ordinal: 2,
  compares: 'expressions',
  metric: 'cost_per_add_to_cart',
  attribution_window: '1d_click',
  start_date: '2026-11-27',
  end_date: '2026-12-05',
  result_date: '2026-12-06',
  result: 'winner',
  groups: [TRIP, DESK],
});

const test = (extra: Partial<ConclusionTest> = {}): ConclusionTest => ({
  id: 'mp_test_new',
  ladder: true,
  execution_mode: 'byok',
  currency: 'USD',
  target_cost: '30.00',
  ended: false,
  summary: {
    kind: 'passed_by_orders',
    metric: 'cpa',
    groups: [{ ...PASSED, round_id: 'mround_3', ordinal: 3 }],
    remaining: null,
  },
  open_round: null,
  rounds: [round(), WAYS],
  handoffs: [
    {
      round_id: 'mround_3',
      ordinal: 3,
      group_id: 'group_1',
      label: PASSED.label,
      state: 'can_hand_off',
      handed: 0,
      available: 2,
      reason: null,
      params: null,
      decision_id: null,
    },
  ],
  ...extra,
});

const conclusion = (extra: Partial<Conclusion> = {}): Conclusion => ({
  product_id: 'prod_home',
  empty: null,
  waiting: null,
  tests: [
    {
      id: 'mp_test_new',
      started_on: '2026-12-01',
      rounds: 3,
      execution_mode: 'byok',
    },
    {
      id: 'mp_test_old',
      started_on: '2026-10-01',
      rounds: 1,
      execution_mode: 'byok',
    },
  ],
  test: test(),
  findings: [
    {
      kind: 'expression',
      label: TRIP.label,
      metric: 'cost_per_add_to_cart',
      outcome: 'won',
      goal: null,
      test_id: 'mp_test_new',
      started_on: '2026-12-01',
      round_id: 'mround_2',
      ordinal: 2,
      execution_mode: 'byok',
    },
    {
      kind: 'claim',
      label: 'Half full in 30 minutes',
      metric: 'cost_per_add_to_cart',
      outcome: 'lost',
      goal: null,
      test_id: 'mp_test_new',
      started_on: '2026-12-01',
      round_id: 'mround_1',
      ordinal: 1,
      execution_mode: 'byok',
    },
  ],
  ...extra,
});

const leading = (): ConclusionTest =>
  test({
    summary: {
      kind: 'leading',
      metric: 'cost_per_add_to_cart',
      groups: [{ ...TRIP, round_id: 'mround_2', ordinal: 2 }],
      remaining: null,
    },
    rounds: [WAYS],
    handoffs: [],
  });

const PRODUCT: WorkspaceProduct = {
  productId: 'prod_home',
  name: 'Acme Charge Home',
  ideas: { projectId: 'mp_ideas', adCount: 6, keptCount: 2 },
  test: null,
  signals: {
    needsAttention: false,
    reportMissing: false,
    conclusionUnseen: false,
    testInProgress: false,
    keptUntested: 2,
    draftsUnhandled: 4,
    hasIdeas: true,
  },
  step: 'kept_untested',
  stepCount: 2,
};

function renderConclusion() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
  return render(<ProductConclusion product={PRODUCT} />, { wrapper });
}

/** The page reads `data`, whatever test is asked for. */
function reads(data: Conclusion) {
  mockGateway.getMarketingProductConclusion.mockResolvedValue(ok(data));
}

const links = (within_: HTMLElement) =>
  within(within_)
    .queryAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);

beforeEach(() => {
  mockGateway.getMarketingProductConclusion.mockReset();
});

describe('ProductConclusion (#421)', () => {
  it('says what the test found, with the numbers the read gave', async () => {
    reads(conclusion());
    renderConclusion();

    expect(
      await screen.findByRole('heading', { name: 'Results' })
    ).toBeInTheDocument();
    expect(mockGateway.getMarketingProductConclusion).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      productId: 'prod_home',
      testId: undefined,
    });

    const summary = await screen.findByTestId('conclusion-summary');
    expect(summary).toHaveAttribute('data-kind', 'passed_by_orders');
    expect(
      within(summary).getByTestId('conclusion-sentence')
    ).toHaveTextContent(
      'In this test, “New headline: one charger for the trip” met the goal by orders: its cost per order is probably between $22.40 and $29.10, and the goal is $30.'
    );
    expect(summary).toHaveTextContent(
      'This holds only for these ads, under these delivery conditions.'
    );
    expect(links(summary)).toEqual([
      ['Continue on the test page', '/w/acme/p/prod_home/tests/mp_test_new'],
    ]);
    expect(screen.queryByTestId('conclusion-mock')).not.toBeInTheDocument();

    const rounds = screen.getAllByTestId('conclusion-round');
    expect(rounds).toHaveLength(2);
    const [elements, ways] = rounds;
    expect(elements).toHaveTextContent(
      'Round 3 · Elements · judged by cost per order · 7-day click or 1-day view · December 9, 2026 – December 22, 2026'
    );
    expect(
      within(elements).getByTestId('conclusion-round-sentence')
    ).toHaveTextContent(
      '“New headline: one charger for the trip” met the goal by orders.'
    );
    const [passed, original] = within(elements).getAllByTestId('ladder-group');
    expect(passed).toHaveTextContent('Meets the goal');
    expect(passed).toHaveTextContent('Spent $702 · 26 orders');
    expect(passed).toHaveTextContent('$27 per order');
    expect(passed).toHaveTextContent('About $22.40–$29.10');
    expect(original).toHaveTextContent("Can't tell yet");
    expect(original).toHaveTextContent('Spent $714 · 21 orders');
    expect(original).toHaveTextContent('$34 per order');
    expect(original).toHaveTextContent('About $28.50–$41.20');
    expect(original).toHaveTextContent('4 orders short');

    expect(ways).toHaveTextContent(
      'Round 2 · Ways of telling · judged by cost per add to cart · 1-day click · November 27, 2026 – December 5, 2026'
    );
    expect(
      within(ways).getByTestId('conclusion-round-sentence')
    ).toHaveTextContent('“On a business trip” won.');
    const [won, lost] = within(ways).getAllByTestId('ladder-group');
    expect(won).toHaveTextContent('Won');
    expect(won).toHaveTextContent('Spent $300 · 120 adds to cart');
    expect(won).toHaveTextContent('$2.50 per add to cart');
    expect(won).toHaveTextContent('About $2.10–$2.90');
    expect(lost).toHaveTextContent('Lost');
    // A round judged by adds to cart never says a group met the goal.
    expect(ways).not.toHaveTextContent('Meets the goal');
    expect(ways).not.toHaveTextContent('met the goal');

    const findings = screen.getAllByTestId('conclusion-finding');
    expect(findings.map((finding) => finding.textContent)).toEqual([
      'Way of tellingOn a business tripWonTest started December 1, 2026 · round 2',
      'ClaimHalf full in 30 minutesLostTest started December 1, 2026 · round 1',
    ]);
  });

  it('shows the newest test with a result and switches to another', async () => {
    reads(conclusion());
    renderConclusion();

    const choice = await screen.findByTestId('conclusion-switch');
    expect(choice).toHaveAccessibleName('Test shown');
    expect(choice).toHaveValue('mp_test_new');
    expect(
      within(choice)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual([
      'Test started December 1, 2026 · 3 rounds',
      'Test started October 1, 2026 · 1 round',
    ]);

    let arrive: (value: unknown) => void = () => undefined;
    mockGateway.getMarketingProductConclusion.mockReturnValue(
      new Promise((resolve) => {
        arrive = resolve;
      })
    );
    fireEvent.change(choice, { target: { value: 'mp_test_old' } });
    await waitFor(() =>
      expect(
        mockGateway.getMarketingProductConclusion
      ).toHaveBeenLastCalledWith({
        workspaceSlug: 'acme',
        productId: 'prod_home',
        testId: 'mp_test_old',
      })
    );
    // While it is read: the choice shows the test asked for, the page says
    // it is reading, and what stays on screen is still the earlier test's.
    expect(screen.getByTestId('conclusion-switch')).toHaveValue('mp_test_old');
    expect(await screen.findByTestId('conclusion-switching')).toHaveTextContent(
      'Reading the results…'
    );
    expect(screen.getByTestId('conclusion-body')).toHaveAttribute(
      'aria-busy',
      'true'
    );
    expect(links(screen.getByTestId('conclusion-summary'))).toEqual([
      ['Continue on the test page', '/w/acme/p/prod_home/tests/mp_test_new'],
    ]);

    arrive(
      ok(
        conclusion({
          test: {
            ...leading(),
            id: 'mp_test_old',
            ended: true,
          },
        })
      )
    );
    await waitFor(() =>
      expect(screen.queryByTestId('conclusion-switching')).toBeNull()
    );
    expect(screen.getByTestId('conclusion-body')).toHaveAttribute(
      'aria-busy',
      'false'
    );
    expect(screen.getByTestId('conclusion-switch')).toHaveValue('mp_test_old');
    expect(links(screen.getByTestId('conclusion-summary'))).toEqual([
      ['Open the test page', '/w/acme/p/prod_home/tests/mp_test_old'],
    ]);
  });

  it('goes back to the newest test when the one chosen is gone', async () => {
    reads(conclusion());
    renderConclusion();
    const choice = await screen.findByTestId('conclusion-switch');

    mockGateway.getMarketingProductConclusion.mockImplementation(
      async ({ testId }: { testId?: string }) =>
        testId ? problem('marketing_test_not_found', 404) : ok(conclusion())
    );
    fireEvent.change(choice, { target: { value: 'mp_test_old' } });
    await waitFor(() =>
      expect(
        mockGateway.getMarketingProductConclusion
      ).toHaveBeenLastCalledWith({
        workspaceSlug: 'acme',
        productId: 'prod_home',
        testId: undefined,
      })
    );
    expect(screen.getByTestId('conclusion-switch')).toHaveValue('mp_test_new');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('names one test without a list to choose from', async () => {
    reads(
      conclusion({
        tests: [conclusion().tests[0]],
      })
    );
    renderConclusion();
    expect(await screen.findByTestId('conclusion-only-test')).toHaveTextContent(
      'Test started December 1, 2026 · 3 rounds'
    );
    expect(screen.queryByTestId('conclusion-switch')).not.toBeInTheDocument();
  });

  it('calls a winner by adds to cart only leading, with nothing to hand off', async () => {
    reads(conclusion({ test: leading() }));
    renderConclusion();

    const summary = await screen.findByTestId('conclusion-summary');
    expect(
      within(summary).getByTestId('conclusion-sentence')
    ).toHaveTextContent(
      'So far in this test, “On a business trip” leads by adds to cart. Orders haven’t confirmed it yet.'
    );
    const after = screen.getByTestId('conclusion-after-pass');
    expect(screen.queryByTestId('conclusion-handoff')).not.toBeInTheDocument();
    expect(
      within(after).getByTestId('conclusion-no-handoff')
    ).toHaveTextContent(
      '“On a business trip” leads by adds to cart and orders haven’t confirmed it, so it can’t be handed off to localization.'
    );
    expect(links(after)).toEqual([]);
    // Nothing on the page says the leader met the goal.
    for (const part of ['conclusion-summary', 'conclusion-rounds'])
      expect(screen.getByTestId(part)).not.toHaveTextContent(
        /met the goal|Meets the goal/
      );
    expect(after).not.toHaveTextContent(
      /“On a business trip” met|Meets the goal/
    );
  });

  it('says where each group that passed stands with localization', async () => {
    const handoff = conclusion().test!.handoffs[0];
    reads(
      conclusion({
        test: test({
          handoffs: [
            handoff,
            {
              ...handoff,
              group_id: 'group_5',
              label: 'Handed',
              state: 'handed_off',
              handed: 1,
              available: 1,
              decision_id: 'dec_handed',
            },
            {
              ...handoff,
              group_id: 'group_6',
              label: 'Lapsed',
              state: 'needs_reconfirm',
              reason: 'handoff_commercial_version_unavailable',
            },
            {
              ...handoff,
              group_id: 'group_7',
              label: 'Elsewhere',
              state: 'cannot',
              available: 0,
              reason: 'handoff_source_market_not_accepted',
            },
          ],
        }),
      })
    );
    renderConclusion();

    await screen.findByTestId('conclusion-after-pass');
    const rows = screen.getAllByTestId('conclusion-handoff');
    expect(rows.map((row) => row.getAttribute('data-state'))).toEqual([
      'can_hand_off',
      'handed_off',
      'needs_reconfirm',
      'cannot',
    ]);
    const [can, handed, lapsed, cannot] = rows;
    const testPage = '/w/acme/p/prod_home/tests/mp_test_new';
    expect(can).toHaveTextContent(
      '“New headline: one charger for the trip” can be handed off to localization.'
    );
    expect(links(can)).toEqual([['Confirm on the test page', testPage]]);
    expect(handed).toHaveTextContent(
      '“Handed” is handed off to localization (1 ad).1 more ad can be handed off.'
    );
    expect(links(handed)).toEqual([
      ['Open localization', '/w/acme/localization?source=dec_handed'],
      ['Confirm on the test page', testPage],
    ]);
    expect(lapsed).toHaveTextContent(
      '“Lapsed” needs confirming again: The product or offer version is unpublished, withdrawn or unavailable.'
    );
    expect(links(lapsed)).toEqual([['Confirm on the test page', testPage]]);
    // One round only: no line says which round.
    expect(screen.getByTestId('conclusion-localization')).not.toHaveTextContent(
      'Round 3'
    );
    expect(cannot).toHaveTextContent(
      '“Elsewhere” can’t be handed off to localization: Localization currently accepts only US-market, English, US-dollar ads as sources.'
    );
    expect(links(cannot)).toEqual([]);
  });

  it('keeps the handoffs that stand in sight when another needs confirming again', async () => {
    const handoff = conclusion().test!.handoffs[0];
    reads(
      conclusion({
        test: test({
          handoffs: [
            {
              ...handoff,
              state: 'needs_reconfirm',
              handed: 1,
              available: 1,
              reason: 'handoff_commercial_version_unavailable',
              decision_id: 'dec_standing',
            },
          ],
        }),
      })
    );
    renderConclusion();
    const row = await screen.findByTestId('conclusion-handoff');
    expect(row).toHaveTextContent(
      '“New headline: one charger for the trip” needs confirming again: The product or offer version is unpublished, withdrawn or unavailable.1 other ad is still handed off to localization.'
    );
    expect(links(row)).toEqual([
      ['Confirm on the test page', '/w/acme/p/prod_home/tests/mp_test_new'],
      ['Open localization', '/w/acme/localization?source=dec_standing'],
    ]);
  });

  it('still speaks of a handoff whose group no longer passes', async () => {
    const handoff = conclusion().test!.handoffs[0];
    reads(
      conclusion({
        test: {
          ...leading(),
          rounds: [round({ result: 'none_passed', groups: [ORIGINAL] }), WAYS],
          handoffs: [
            {
              ...handoff,
              state: 'needs_reconfirm',
              available: 0,
              reason: 'marketing_evidence_stale',
            },
          ],
        },
      })
    );
    renderConclusion();
    const row = await screen.findByTestId('conclusion-handoff');
    expect(row).toHaveAttribute('data-state', 'needs_reconfirm');
    expect(row).toHaveTextContent(
      '“New headline: one charger for the trip” needs confirming again: The evaluation no longer reflects current real results. Correct the data and evaluate again.'
    );
    // The page does not say there is nothing to hand off.
    expect(screen.queryByTestId('conclusion-no-handoff')).toBeNull();
  });

  it('says which round a group belongs to when groups of two rounds are listed', async () => {
    const handoff = conclusion().test!.handoffs[0];
    const earlier = round({ id: 'mround_2b', ordinal: 2 });
    reads(
      conclusion({
        test: test({
          ladder: false,
          summary: {
            kind: 'passed_by_orders',
            metric: 'cpa',
            groups: [
              { ...PASSED, round_id: 'mround_3', ordinal: 3 },
              { ...PASSED, round_id: 'mround_2b', ordinal: 2 },
            ],
            remaining: null,
          },
          rounds: [round(), earlier],
          handoffs: [
            handoff,
            { ...handoff, round_id: 'mround_2b', ordinal: 2 },
          ],
        }),
      })
    );
    renderConclusion();
    const summary = await screen.findByTestId('conclusion-summary');
    expect(
      within(summary)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      '“New headline: one charger for the trip”: cost per order probably between $22.40 and $29.10 (round 3)',
      '“New headline: one charger for the trip”: cost per order probably between $22.40 and $29.10 (round 2)',
    ]);
    expect(
      screen.getAllByTestId('conclusion-handoff').map((row) => row.textContent)
    ).toEqual([
      'Round 3“New headline: one charger for the trip” can be handed off to localization.Confirm on the test page',
      'Round 2“New headline: one charger for the trip” can be handed off to localization.Confirm on the test page',
    ]);
  });

  it('keeps the last result of an earlier round whose data changed and says so', async () => {
    reads(
      conclusion({
        test: test({ rounds: [round(), { ...WAYS, outdated: true }] }),
      })
    );
    renderConclusion();
    const [latest, ways] = await screen.findAllByTestId('conclusion-round');
    expect(
      within(latest).queryByTestId('conclusion-round-outdated')
    ).toBeNull();
    expect(
      within(ways).getByTestId('conclusion-round-outdated')
    ).toHaveTextContent(
      'This round’s data changed after its result was last read. The result below is from that reading.'
    );
    // Its numbers stay, and nothing sends the reader to a page that cannot read it again.
    expect(within(ways).getAllByTestId('ladder-group')).toHaveLength(2);
    expect(links(ways)).toEqual([]);
  });

  it('always says scaling is not possible yet, with two reasons and no link', async () => {
    reads(conclusion());
    const { unmount } = renderConclusion();
    let scale = await screen.findByTestId('conclusion-scale');
    expect(scale).toHaveTextContent('Not yet.');
    expect(
      within(scale)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'This combination has met the goal once. It is ready to scale only after it meets the goal again in another round with new ads.',
      'Scaling reads delivery data from Meta, and that isn’t open to your workspace yet.',
    ]);
    expect(links(scale)).toEqual([]);
    unmount();

    reads(conclusion({ test: leading() }));
    renderConclusion();
    scale = await screen.findByTestId('conclusion-scale');
    expect(scale).toHaveTextContent('Not yet.');
    expect(within(scale).getAllByRole('listitem')).toHaveLength(2);
    expect(scale).toHaveTextContent(
      'No combination has met the goal by orders yet.'
    );
    expect(links(scale)).toEqual([]);
  });

  it('shows only that a result can be read when the latest report is not evaluated', async () => {
    const ready = round({
      status: 'ready',
      result: null,
      groups: [],
    });
    reads(
      conclusion({
        test: {
          ...leading(),
          open_round: {
            ordinal: 3,
            result_date: '2026-12-25',
            status: 'ready',
          },
          rounds: [ready, WAYS],
        },
      })
    );
    renderConclusion();

    const [latest] = await screen.findAllByTestId('conclusion-round');
    expect(latest).toHaveAttribute('data-status', 'ready');
    expect(
      within(latest).getByTestId('conclusion-round-sentence')
    ).toHaveTextContent('Round 3’s result can be read now.');
    expect(
      within(latest).queryByTestId('ladder-group')
    ).not.toBeInTheDocument();
    expect(latest).not.toHaveTextContent('$');
    expect(links(latest)).toEqual([
      [
        'See the result on the test page',
        '/w/acme/p/prod_home/tests/mp_test_new',
      ],
    ]);
    const summary = screen.getByTestId('conclusion-summary');
    expect(
      within(summary).getByTestId('conclusion-open-round')
    ).toHaveTextContent('Round 3’s result can be read now.');
    // The summary keeps the test page's own link.
    expect(links(summary)).toEqual([
      ['Continue on the test page', '/w/acme/p/prod_home/tests/mp_test_new'],
    ]);
  });

  it('does not say an ended test reached no conclusion while its last round can be read', async () => {
    reads(
      conclusion({
        test: test({
          ended: true,
          summary: { kind: 'none', metric: null, groups: [], remaining: null },
          open_round: {
            ordinal: 3,
            result_date: '2026-12-25',
            status: 'ready',
          },
          rounds: [round({ status: 'ready', result: null, groups: [] })],
          handoffs: [],
        }),
      })
    );
    renderConclusion();
    const summary = await screen.findByTestId('conclusion-summary');
    expect(
      within(summary).getByTestId('conclusion-sentence')
    ).toHaveTextContent('This test has no result yet.');
    expect(
      within(summary).getByTestId('conclusion-open-round')
    ).toHaveTextContent('Round 3’s result can be read now.');
    expect(summary).not.toHaveTextContent('reached no conclusion');
  });

  it('says what a test without a leader has come to', async () => {
    const none = {
      kind: 'none' as const,
      metric: null,
      groups: [],
      remaining: null,
    };
    const undecided = round({
      id: 'mround_1',
      ordinal: 1,
      compares: 'claims',
      metric: 'cost_per_add_to_cart',
      attribution_window: '1d_click',
      result: 'no_conclusion',
      why_not_separated: 'overlapping',
      groups: [
        { ...TRIP, outcome: 'retry_later' },
        { ...DESK, outcome: 'retry_later' },
      ],
    });
    const sentence = async () =>
      (await screen.findByTestId('conclusion-sentence')).textContent;

    reads(
      conclusion({
        test: test({
          summary: none,
          rounds: [undecided],
          handoffs: [],
          ended: true,
        }),
      })
    );
    let view = renderConclusion();
    expect(await sentence()).toBe('This test reached no conclusion.');
    const [only] = screen.getAllByTestId('conclusion-round');
    expect(only).toHaveTextContent('No clear winner.');
    expect(only).toHaveTextContent(
      "The groups' ranges overlap, so none is clearly better."
    );
    expect(screen.getByTestId('conclusion-no-handoff')).toHaveTextContent(
      'No group has met the goal by orders yet, so there is nothing to hand off to localization.'
    );
    view.unmount();

    reads(
      conclusion({
        test: test({ summary: none, rounds: [undecided], handoffs: [] }),
      })
    );
    view = renderConclusion();
    expect(await sentence()).toBe('So far, no group leads in this test.');
    view.unmount();

    // A step-2 test: every round is judged by orders.
    reads(
      conclusion({
        test: test({
          ladder: false,
          summary: { ...none, kind: 'not_clear', metric: 'cpa', remaining: 4 },
          rounds: [round({ result: 'none_passed', groups: [ORIGINAL] })],
          handoffs: [],
        }),
      })
    );
    view = renderConclusion();
    expect(await sentence()).toBe(
      'This test can’t tell yet: the closest group is 4 orders short.'
    );
    view.unmount();

    reads(
      conclusion({
        test: test({
          ladder: false,
          summary: { ...none, kind: 'none_passed', metric: 'cpa' },
          rounds: [
            round({
              result: 'none_passed',
              groups: [{ ...ORIGINAL, goal: 'misses_goal', remaining: 0 }],
            }),
          ],
          handoffs: [],
        }),
      })
    );
    renderConclusion();
    expect(await sentence()).toBe('No group in this test met the goal.');
    expect(screen.getByTestId('ladder-group')).toHaveTextContent(
      'Misses the goal'
    );
  });

  it('lists several groups that passed from the lowest cost up', async () => {
    const second = {
      ...PASSED,
      id: 'group_8',
      label: 'New scene: hotel desk',
      interval_low: '24.000000000000',
      interval_high: '29.900000000000',
    };
    reads(
      conclusion({
        test: test({
          summary: {
            kind: 'passed_by_orders',
            metric: 'cpa',
            groups: [
              { ...PASSED, round_id: 'mround_3', ordinal: 3 },
              { ...second, round_id: 'mround_3', ordinal: 3 },
            ],
            remaining: null,
          },
        }),
      })
    );
    renderConclusion();
    const summary = await screen.findByTestId('conclusion-summary');
    expect(
      within(summary).getByTestId('conclusion-sentence')
    ).toHaveTextContent(
      'In this test, 2 groups met the goal by orders; the goal is $30 per order. From the lowest cost per order up:'
    );
    expect(
      within(summary)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      '“New headline: one charger for the trip”: cost per order probably between $22.40 and $29.10',
      '“New scene: hotel desk”: cost per order probably between $24 and $29.90',
    ]);
  });

  it('marks example data wherever it shows', async () => {
    const real = conclusion();
    reads(
      conclusion({
        tests: [{ ...real.tests[0], execution_mode: 'mock' }, real.tests[1]],
        test: test({
          execution_mode: 'mock',
          handoffs: [
            {
              ...real.test!.handoffs[0],
              state: 'cannot',
              available: 0,
              reason: 'marketing_group_not_qualified',
            },
          ],
        }),
        findings: [
          { ...real.findings[0], execution_mode: 'mock' },
          { ...real.findings[1], test_id: 'mp_test_old' },
        ],
      })
    );
    renderConclusion();
    expect(await screen.findByTestId('conclusion-mock')).toHaveTextContent(
      'These are example numbers, not results of real delivery.'
    );
    expect(
      within(screen.getByTestId('conclusion-switch'))
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual([
      'Test started December 1, 2026 · 3 rounds (example data)',
      'Test started October 1, 2026 · 1 round',
    ]);
    // What another test found on real delivery is not marked; the example is.
    expect(
      screen
        .getAllByTestId('conclusion-finding-source')
        .map((source) => source.textContent)
    ).toEqual([
      'Test started December 1, 2026 · round 2 (example data)',
      'Test started December 1, 2026 · round 1',
    ]);
    // Nothing of example data is offered to Localization or called ready to scale.
    const after = screen.getByTestId('conclusion-after-pass');
    expect(screen.queryByTestId('conclusion-handoff')).toBeNull();
    expect(screen.queryByTestId('conclusion-no-handoff')).toBeNull();
    expect(
      within(after).getByTestId('conclusion-handoff-mock')
    ).toHaveTextContent(
      'This is example data, not real delivery, so nothing can be handed off to localization.'
    );
    expect(
      within(screen.getByTestId('conclusion-scale'))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'This is example data, not real delivery, so it can’t back scaling.',
      'Scaling reads delivery data from Meta, and that isn’t open to your workspace yet.',
    ]);
    expect(after).not.toHaveTextContent(/met the goal once|hasn't passed/);
    expect(links(after)).toEqual([]);
  });

  describe('with nothing to show', () => {
    const nothing = (extra: Partial<Conclusion>): Conclusion =>
      conclusion({ tests: [], test: null, findings: [], ...extra });
    const empty = async () => {
      const box = await screen.findByTestId('conclusion-empty');
      return [box.getAttribute('data-empty'), box.textContent, links(box)];
    };

    it('sends a product without tests to its ad ideas', async () => {
      reads(nothing({ empty: 'no_tests' }));
      renderConclusion();
      expect(await empty()).toEqual([
        'no_tests',
        'No tests yet. Start in Ad ideas by picking the ads to test.Go to ad ideas',
        [['Go to ad ideas', '/w/acme/p/prod_home/ideas']],
      ]);
      expect(screen.queryByTestId('conclusion-after-pass')).toBeNull();
      expect(screen.queryByTestId('conclusion-findings')).toBeNull();
      expect(screen.queryByTestId('conclusion-switch')).toBeNull();
    });

    it('reads a product without a card of its own as one without tests', async () => {
      mockGateway.getMarketingProductConclusion.mockResolvedValue(
        problem('product_not_found', 404)
      );
      renderConclusion();
      expect((await empty())[0]).toBe('no_tests');
    });

    it('says when the first result of a running test is expected', async () => {
      const waiting = {
        test_id: 'mp_test_new',
        ordinal: 1,
        result_date: '2026-12-10',
        status: 'waiting' as const,
        package_made: true,
      };
      reads(nothing({ empty: 'waiting', waiting }));
      let view = renderConclusion();
      expect(await empty()).toEqual([
        'waiting',
        'Round 1’s result is expected on December 10, 2026.Open the test',
        [['Open the test', '/w/acme/p/prod_home/tests/mp_test_new']],
      ]);
      view.unmount();

      // Its checks still run: it opens on the "take to test" screen.
      reads(
        nothing({
          empty: 'waiting',
          waiting: { ...waiting, package_made: false },
        })
      );
      view = renderConclusion();
      expect((await empty())[2]).toEqual([
        ['Open the test', '/w/acme/p/prod_home/take-to-test'],
      ]);
      view.unmount();

      reads(
        nothing({
          empty: 'waiting',
          waiting: { ...waiting, status: 'report_missing' },
        })
      );
      view = renderConclusion();
      expect((await empty())[1]).toBe(
        'Round 1 is past its result date and no report has been sent back.Open the test'
      );
      view.unmount();

      reads(
        nothing({ empty: 'waiting', waiting: { ...waiting, status: 'ready' } })
      );
      renderConclusion();
      expect(await empty()).toEqual([
        'waiting',
        'Round 1’s result can be read now.See the result on the test page',
        [
          [
            'See the result on the test page',
            '/w/acme/p/prod_home/tests/mp_test_new',
          ],
        ],
      ]);
    });

    it('sends a product whose tests all ended without a result to its test history', async () => {
      reads(nothing({ empty: 'none_reported' }));
      renderConclusion();
      expect(await empty()).toEqual([
        'none_reported',
        'None of this product’s tests has had a result.See the test history',
        [['See the test history', '/w/acme/p/prod_home/tests']],
      ]);
    });
  });

  it('offers to read again when the read fails', async () => {
    mockGateway.getMarketingProductConclusion.mockResolvedValue(
      problem('service_unavailable')
    );
    renderConclusion();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t read the results.');

    reads(conclusion());
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('conclusion-summary')).toBeInTheDocument();
    expect(mockGateway.getMarketingProductConclusion).toHaveBeenCalledTimes(2);
  });

  it('holds links only and shows no internal id', async () => {
    const handoff = conclusion().test!.handoffs[0];
    reads(
      conclusion({
        test: test({
          handoffs: [
            {
              ...handoff,
              state: 'handed_off',
              handed: 2,
              available: 0,
              decision_id: 'dec_handed',
            },
          ],
        }),
      })
    );
    renderConclusion();
    const page = await screen.findByTestId('product-conclusion');
    await screen.findByTestId('conclusion-summary');

    // The only control is the choice of the test shown; nothing is a button.
    expect(within(page).queryAllByRole('button')).toEqual([]);
    expect(within(page).queryAllByRole('checkbox')).toEqual([]);
    expect(within(page).queryAllByRole('textbox')).toEqual([]);
    expect(within(page).getAllByRole('combobox')).toHaveLength(1);
    expect(page.querySelector('form')).toBeNull();
    expect(page.textContent).not.toMatch(
      /mp_|mround_|group_\d|dec_|prod_|c1_1|cost_per_add_to_cart|7d_click|meets_goal/
    );
  });
});
