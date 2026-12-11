/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { LadderProgress } from '@/components/tests/LadderProgress';
import { LadderRoundResult } from '@/components/tests/LadderRoundResult';
import type {
  LadderGroup,
  LadderRound,
  MarketingLadder,
} from '@/lib/tests/ladder-run';

/**
 * The ladder's progress bar and one round's result (test ladder design
 * §5.4-§5.8): adds-to-cart and click-rate rounds never say "goal".
 */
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
        asset_version_id: 'av_1',
        spend: '150.00',
        adds_to_cart: '22',
        purchases: null,
        estimate: '6.80',
      },
      {
        asset_version_id: 'av_2',
        spend: '150.00',
        adds_to_cart: '18',
        purchases: null,
        estimate: '8.30',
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

function round(over: Partial<LadderRound> = {}): LadderRound {
  return {
    id: 'r_1',
    ordinal: 1,
    state: 'evaluated',
    compares: 'claims',
    metric: 'cost_per_add_to_cart',
    attribution_window: '1d_click',
    start_date: '2026-12-01',
    end_date: '2026-12-07',
    effective_start_date: '2026-12-01',
    effective_end_date: '2026-12-07',
    result_date: '2026-12-09',
    evaluation_id: 'ev_1',
    evaluated_at: '2026-12-10T09:00:00Z',
    current: true,
    result: 'winner',
    relative_status: 'separated_under_observed_conditions',
    why_not_separated: null,
    limitations: ['Only two weeks of delivery.'],
    groups: [group(), LOSER],
    top_two: ['g_a', 'g_b'],
    qc_changed_after_start: [],
    changed_ads: [],
    ...over,
  };
}

function renderResult(
  r: LadderRound,
  props: Partial<React.ComponentProps<typeof LadderRoundResult>> = {}
) {
  return render(<LadderRoundResult round={r} currency="USD" due {...props} />);
}

describe('an adds-to-cart round with a winner', () => {
  it('names the winner and gives each group its status', () => {
    renderResult(round());
    expect(
      screen.getByRole('heading', {
        name: 'Round 1: “Charges in 20 minutes” won',
      })
    ).toBeInTheDocument();
    const [first, second] = screen.getAllByTestId('ladder-group');
    expect(within(first).getByText('Won')).toBeInTheDocument();
    expect(within(second).getByText('Lost')).toBeInTheDocument();
  });

  it('shows the cost per add, the range and the adds, and the scope', () => {
    renderResult(round());
    const [first] = screen.getAllByTestId('ladder-group');
    expect(first).toHaveTextContent('$7.50 per add to cart');
    expect(first).toHaveTextContent('About $6–$9.50');
    expect(first).toHaveTextContent('40 adds to cart');
    expect(
      screen.getByText(
        "This is about these ads only, under this round's delivery conditions."
      )
    ).toBeInTheDocument();
  });

  it('never says the goal was met', () => {
    const { container } = renderResult(round());
    expect(container.textContent).not.toMatch(/goal|Meets/i);
  });

  it('lists the limitations as given', () => {
    renderResult(round());
    expect(
      screen.getByRole('heading', { name: "What this round can't tell you" })
    ).toBeInTheDocument();
    expect(screen.getByText('Only two weeks of delivery.')).toBeInTheDocument();
  });

  it('keeps each ad in a folded list, named when it is known', () => {
    renderResult(round(), { adNames: { av_1: 'Glovebox charger' } });
    const [first] = screen.getAllByTestId('ladder-group');
    const details = first.querySelector('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(
      within(details).getByText("Each ad's numbers (for reference only)")
    ).toBeInTheDocument();
    expect(details).toHaveTextContent(
      'Glovebox charger · $150 · 22 adds to cart · $6.80'
    );
    expect(details).toHaveTextContent('Ad 2 · $150 · 18 adds to cart · $8.30');
  });
});

describe('a round without a conclusion', () => {
  const none = round({
    result: 'no_conclusion',
    why_not_separated: 'uneven_spend',
    groups: [
      group({ outcome: 'retry_later' }),
      group({
        id: 'g_b',
        label: 'Fits any glovebox',
        outcome: 'not_yet',
        remaining: 3,
        estimate: null,
        interval_low: null,
        interval_high: null,
      }),
    ],
  });

  it('says there is no winner and why', () => {
    renderResult(none);
    expect(
      screen.getByRole('heading', { name: 'Round 1: no clear winner' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The groups spent very different amounts, so the comparison isn't fair."
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Try again later')).toBeInTheDocument();
  });

  it('says how many adds a group still needs', () => {
    renderResult(none);
    expect(screen.getByText('3 adds to cart short')).toBeInTheDocument();
  });

  it('gives a reason, not "0 more", when nothing is short', () => {
    renderResult(
      round({
        result: 'no_conclusion',
        groups: [
          group({
            outcome: 'not_yet',
            remaining: 0,
            reason_codes: ['insufficient_spend'],
          }),
        ],
      })
    );
    expect(
      screen.getByText('Spend is still below the minimum.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/short/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\b0\b.*(more|short)/)).not.toBeInTheDocument();
  });

  it('gives a plain reason for a code it does not know, and when there is none', () => {
    renderResult(
      round({
        result: 'no_conclusion',
        groups: [
          group({
            outcome: 'not_yet',
            remaining: null,
            reason_codes: ['brand_new_code'],
          }),
          group({
            id: 'g_b',
            outcome: 'not_yet',
            remaining: null,
            reason_codes: [],
          }),
        ],
      })
    );
    expect(
      screen.getAllByText('Not enough data for a verdict yet.')
    ).toHaveLength(2);
    expect(screen.queryByText(/brand_new_code/)).not.toBeInTheDocument();
  });
});

describe('a click-rate round', () => {
  const ctr = round({
    metric: 'ctr',
    groups: [
      group({
        adds_to_cart: null,
        purchases: null,
        estimate: '0.0231',
        interval_low: '0.0200',
        interval_high: '0.0262',
        remaining: null,
        ads: [],
      }),
    ],
  });

  it('writes the estimate as a percentage and the numbers without adds or orders', () => {
    const { container } = renderResult(ctr);
    const card = screen.getByTestId('ladder-group');
    expect(card).toHaveTextContent('Link click-through rate 2.31%');
    expect(card).toHaveTextContent('About 2.00%–2.62%');
    expect(card).toHaveTextContent('Spent $300');
    expect(card).not.toHaveTextContent(/add to cart|adds to cart|order/i);
    expect(container.textContent).not.toMatch(/short|goal|Meets/);
  });
});

describe('an order round (elements)', () => {
  const orders = round({
    ordinal: 3,
    compares: 'elements',
    metric: 'cpa',
    result: 'passed',
    groups: [
      group({
        outcome: 'won',
        goal: 'meets_goal',
        adds_to_cart: null,
        purchases: '12',
        estimate: '21.00',
        remaining: 0,
        ads: [],
      }),
      group({
        id: 'g_b',
        label: 'Fits any glovebox',
        outcome: 'retry_later',
        goal: 'misses_goal',
        adds_to_cart: null,
        purchases: '4',
        estimate: '48.00',
        remaining: 5,
        ads: [],
      }),
      group({
        id: 'g_c',
        label: 'Plug in and go',
        outcome: 'not_yet',
        goal: 'not_clear',
        adds_to_cart: null,
        purchases: '1',
        estimate: null,
        interval_low: null,
        interval_high: null,
        remaining: 2,
        ads: [],
      }),
    ],
  });

  it('reads the goal, not the outcome, and says the winner is apart from the rest', () => {
    renderResult(orders);
    expect(
      screen.getByRole('heading', {
        name: 'Round 3: “Charges in 20 minutes” met the goal by orders',
      })
    ).toBeInTheDocument();
    const [a, b, c] = screen.getAllByTestId('ladder-group');
    expect(a).toHaveTextContent('Meets the goal');
    expect(a).toHaveTextContent('Clearly apart from the other groups');
    expect(a).toHaveTextContent('12 orders');
    expect(a).toHaveTextContent('$21 per order');
    expect(b).toHaveTextContent('Misses the goal');
    expect(b).not.toHaveTextContent('Clearly apart');
    expect(b).toHaveTextContent('5 orders short');
    expect(c).toHaveTextContent("Can't tell yet");
  });

  it('says when nothing met the goal', () => {
    renderResult(round({ ...orders, result: 'none_passed' }));
    expect(
      screen.getByRole('heading', {
        name: 'Round 3: nothing met the goal by orders yet',
      })
    ).toBeInTheDocument();
  });
});

describe('before there is a result', () => {
  const waiting = round({
    state: 'awaiting_data',
    evaluation_id: null,
    evaluated_at: null,
    result: null,
    relative_status: null,
    why_not_separated: null,
    limitations: [],
    groups: [],
    top_two: [],
  });

  it('says the day, with no button, before the result date', () => {
    renderResult(waiting, { due: false, onSeeResult: jest.fn() });
    expect(
      screen.getByText(/Round 1's result can be read from December 9, 2026/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers the free button after the result date', () => {
    const see = jest.fn();
    renderResult(waiting, { due: true, onSeeResult: see });
    expect(
      screen.getByText('The round is over and its result can be read.')
    ).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'See the result' });
    expect(button).toHaveClass('min-h-11');
    fireEvent.click(button);
    expect(see).toHaveBeenCalledTimes(1);
  });

  it('shows an out-of-date result and offers to see it again', () => {
    const see = jest.fn();
    renderResult(round({ current: false }), { due: true, onSeeResult: see });
    expect(
      screen.getByText(/changed since you last looked/)
    ).toBeInTheDocument();
    expect(screen.getAllByTestId('ladder-group')).toHaveLength(2);
    fireEvent.click(
      screen.getByRole('button', { name: 'See the result again' })
    );
    expect(see).toHaveBeenCalledTimes(1);
  });

  it('disables the button while it is being read', () => {
    renderResult(waiting, { due: true, onSeeResult: jest.fn(), seeing: true });
    expect(
      screen.getByRole('button', { name: 'See the result' })
    ).toBeDisabled();
  });
});

describe('what next', () => {
  it('puts the recommended step first and marks it', () => {
    renderResult(round(), {
      next: { steps: ['expressions', 'end'], recommended: 'expressions' },
    });
    const cards = within(screen.getByTestId('ladder-next-steps')).getAllByRole(
      'listitem'
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('Suggested');
    expect(cards[0]).toHaveTextContent('Compare ways of telling');
    expect(
      screen.queryByText(/No conclusion this round/)
    ).not.toBeInTheDocument();
  });

  it('puts the recommendation ahead of the others', () => {
    renderResult(round(), {
      next: {
        steps: ['new_claims', 'expressions'],
        recommended: 'expressions',
      },
    });
    const [first, second] = within(
      screen.getByTestId('ladder-next-steps')
    ).getAllByRole('listitem');
    expect(first).toHaveTextContent('Compare ways of telling');
    expect(second).not.toHaveTextContent('Suggested');
  });

  it('recommends nothing when the round has no conclusion', () => {
    renderResult(round({ result: 'no_conclusion' }), {
      next: {
        steps: ['rerun_top_two', 'new_claims', 'end'],
        recommended: null,
      },
    });
    expect(
      screen.getByText(
        'No conclusion this round, so nothing is recommended. Any of these can follow:'
      )
    ).toBeInTheDocument();
    const steps = screen.getByTestId('ladder-next-steps');
    expect(within(steps).getAllByRole('listitem')).toHaveLength(2);
    expect(steps).toHaveTextContent('Rerun the top two');
    expect(steps).toHaveTextContent('Test new claims');
    expect(steps).not.toHaveTextContent('Suggested');
    expect(steps).not.toHaveTextContent('Stop here');
  });

  it('words an elements round as another element, with no talk of a missing conclusion', () => {
    renderResult(
      round({ compares: 'elements', metric: 'cpa', result: 'none_passed' }),
      {
        next: { steps: ['elements', 'end'], recommended: null },
      }
    );
    expect(screen.getByText(/Compare another element/)).toBeInTheDocument();
    expect(screen.queryByText(/No conclusion/)).not.toBeInTheDocument();
    expect(screen.queryByText('Suggested')).not.toBeInTheDocument();
  });

  it('puts what renderStep returns inside each card', () => {
    renderResult(round({ result: 'no_conclusion' }), {
      next: { steps: ['rerun_top_two', 'new_claims'], recommended: null },
      renderStep: (step) => (
        <button type="button" aria-label={`start-${step}`} />
      ),
    });
    const rerun = screen.getByTestId('ladder-next-rerun_top_two');
    expect(
      within(rerun).getByRole('button', { name: 'start-rerun_top_two' })
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('ladder-next-new_claims')).getByRole('button')
    ).toBeInTheDocument();
  });

  it('shows no next steps on an earlier round', () => {
    renderResult(round());
    expect(screen.queryByTestId('ladder-next-steps')).not.toBeInTheDocument();
    expect(screen.queryByText('What next')).not.toBeInTheDocument();
  });

  it('shows none when only stopping is left', () => {
    renderResult(round({ current: false }), {
      next: { steps: ['end'], recommended: null },
    });
    expect(screen.queryByTestId('ladder-next-steps')).not.toBeInTheDocument();
  });
});

describe('on a phone', () => {
  it('stacks the group cards in one column and lets long words wrap', () => {
    renderResult(round({ groups: [group({ label: 'A'.repeat(80) }), LOSER] }));
    const list = screen.getAllByTestId('ladder-group')[0].parentElement!;
    expect(list).toHaveClass('grid-cols-1');
    expect(list).not.toHaveClass('sm:grid-cols-2');
    expect(screen.getByText('A'.repeat(80))).toHaveClass('break-words');
    expect(screen.getAllByTestId('ladder-group')[0]).toHaveClass('min-w-0');
  });
});

function ladder(
  rounds: LadderRound[],
  over: Partial<MarketingLadder> = {}
): MarketingLadder {
  return {
    test_id: 't_1',
    revision: 4,
    product_id: 'prod_1',
    source_project_id: 'proj_1',
    execution_mode: 'byok',
    adds_to_cart_tracked: true,
    target_cost: '25.00',
    currency: 'USD',
    rounds,
    current_round_id: rounds[rounds.length - 1].id,
    ended: false,
    next_steps: [],
    recommended_step: null,
    cap: {
      media_budget: '1500.00',
      max_small_rounds: 4,
      spent: '600.00',
      remaining_budget: '900.00',
      rounds_used: rounds.length,
      remaining_rounds: 3,
    },
    standing: { kind: 'none', metric: null, groups: [] },
    ...over,
  } as MarketingLadder;
}

describe('the progress bar', () => {
  it('marks the claims stage as the current one in round 1', () => {
    render(
      <LadderProgress ladder={ladder([round({ state: 'awaiting_data' })])} />
    );
    const stages = within(
      screen.getByRole('list', { name: "The test's three stages" })
    ).getAllByRole('listitem');
    expect(stages.map((s) => s.textContent)).toEqual([
      'Claims',
      'Ways of telling',
      'Elements',
    ]);
    expect(stages[0]).toHaveAttribute('aria-current', 'step');
    expect(stages[1]).not.toHaveAttribute('aria-current');
  });

  it('marks claims as done once the round compares ways of telling', () => {
    render(
      <LadderProgress
        ladder={ladder([
          round(),
          round({ id: 'r_2', ordinal: 2, compares: 'expressions' }),
        ])}
      />
    );
    const stages = screen.getAllByRole('listitem');
    expect(stages[1]).toHaveAttribute('aria-current', 'step');
    expect(stages[0]).not.toHaveAttribute('aria-current');
    expect(stages[0]).toHaveTextContent('done');
    expect(stages[1]).not.toHaveTextContent('done');
  });

  it('keeps the stage for a rerun of the same kind', () => {
    render(
      <LadderProgress
        ladder={ladder([
          round(),
          round({ id: 'r_2', ordinal: 2, compares: 'expressions' }),
          round({ id: 'r_3', ordinal: 3, compares: 'expressions' }),
        ])}
      />
    );
    expect(screen.getAllByRole('listitem')[1]).toHaveAttribute(
      'aria-current',
      'step'
    );
  });

  it('reads the round, the money spent and the rounds left from the cap', () => {
    render(
      <LadderProgress
        ladder={ladder([round(), round({ id: 'r_2', ordinal: 2 })])}
      />
    );
    expect(screen.getByTestId('ladder-progress-line')).toHaveTextContent(
      'Round 2 · $600 of $1,500 spent · 3 more rounds allowed'
    );
  });

  it('says one more round in the singular', () => {
    const l = ladder([round()]);
    render(
      <LadderProgress
        ladder={{ ...l, cap: { ...l.cap, remaining_rounds: 1 } }}
      />
    );
    expect(screen.getByTestId('ladder-progress-line')).toHaveTextContent(
      '1 more round allowed'
    );
  });

  it('has no current stage once the test has ended, and the line under the bar is about the money', () => {
    render(<LadderProgress ladder={ladder([round()], { ended: true })} />);
    for (const stage of screen.getAllByRole('listitem'))
      expect(stage).not.toHaveAttribute('aria-current');
    expect(screen.queryByText(/more rounds? allowed/)).not.toBeInTheDocument();
    // The page title says it ended; the line says what was spent.
    expect(screen.queryByText('This test has ended.')).not.toBeInTheDocument();
    expect(screen.getByTestId('ladder-progress-line')).toHaveTextContent(
      '$600 of $1,500 spent over 1 round'
    );
  });

  it('counts the rounds used on an ended test, in the plural', () => {
    render(
      <LadderProgress
        ladder={ladder([round(), round({ id: 'r_2', ordinal: 2 })], {
          ended: true,
        })}
      />
    );
    expect(screen.getByTestId('ladder-progress-line')).toHaveTextContent(
      '$600 of $1,500 spent over 2 rounds'
    );
  });

  it('marks a stage done after the end only when its round was read', () => {
    const read = round({
      id: 'r_2',
      ordinal: 2,
      compares: 'expressions',
      result: 'winner',
    });
    const first = round({ result: 'winner' });
    const { rerender } = render(
      <LadderProgress ladder={ladder([first, read], { ended: true })} />
    );
    let stages = screen.getAllByRole('listitem');
    expect(stages[0]).toHaveTextContent('done');
    expect(stages[1]).toHaveTextContent('done');
    expect(stages[2]).not.toHaveTextContent('done');

    // Stopped before the latest round had a result: that stage stays open.
    rerender(
      <LadderProgress
        ladder={ladder([first, { ...read, result: null }], { ended: true })}
      />
    );
    stages = screen.getAllByRole('listitem');
    expect(stages[0]).toHaveTextContent('done');
    expect(stages[1]).not.toHaveTextContent('done');
  });

  it('shows a tick on a done stage, not colour alone', () => {
    render(
      <LadderProgress
        ladder={ladder([
          round(),
          round({ id: 'r_2', ordinal: 2, compares: 'expressions' }),
        ])}
      />
    );
    const stages = screen.getAllByRole('listitem');
    expect(stages[0]).toHaveTextContent('✓');
    expect(stages[1]).not.toHaveTextContent('✓');
  });

  it('keeps the three stages on one row on a phone', () => {
    render(<LadderProgress ladder={ladder([round()])} />);
    const row = screen.getByRole('list', { name: "The test's three stages" });
    expect(row).toHaveClass('flex');
    expect(row).not.toHaveClass('flex-wrap');
    expect(screen.getAllByRole('listitem')[0]).toHaveClass('min-w-0', 'flex-1');
  });
});
