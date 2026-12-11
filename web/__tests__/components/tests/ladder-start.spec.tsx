/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { LadderQuotePanel } from '@/components/tests/LadderQuote';
import type { UseLadderQuote } from '@/hooks/tests/useTestQuote';
import { readNamespace } from '../../locales/locale-files';
import type { LadderQuote } from '@/lib/tests/ladder-start';

/**
 * The ladder's start page (test ladder design §5.3, §5.9, §5.11): the quote
 * side for round 1, which compares claims. This file renders the quote side
 * only; the page's own tests are added beside it.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({
    asPath: '/w/acme/p/prod_home/take-to-test',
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
    expect(step).toHaveTextContent(/1-day click/);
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

  it.each(['no_passed_ads', 'passed_claims_too_few'] as const)(
    'sends %s back to the ad ideas',
    (reason) => {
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
      expect(note.getByText(/passed/i)).toBeInTheDocument();
    }
  );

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
