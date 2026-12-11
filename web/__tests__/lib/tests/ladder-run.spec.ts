import type { components } from '@/lib/domain-client/generated/domain-v1';
import {
  LADDER_OUTCOMES,
  LADDER_REASONS,
  LADDER_RESULTS,
  LADDER_STEPS,
  LADDER_WHY,
  estimateText,
} from '@/lib/tests/ladder-run';

type Round = components['schemas']['MarketingLadderRound'];

describe('estimateText', () => {
  it('writes adds to cart and orders as money', () => {
    expect(
      estimateText('cost_per_add_to_cart', '6.250000000000', 'USD', 'en')
    ).toBe('$6.25');
    expect(estimateText('cpa', '30.000000000000', 'USD', 'en')).toBe('$30');
    expect(estimateText('cpa', '31.5', 'EUR', 'en')).toBe('€31.50');
  });

  it('writes the click rate as a percentage with two decimals', () => {
    expect(estimateText('ctr', '0.012345000000', 'USD', 'en')).toBe('1.23%');
    expect(estimateText('ctr', '0.02', 'USD', 'en')).toBe('2.00%');
  });

  it('writes nothing when there is no estimate', () => {
    expect(estimateText('cpa', null, 'USD', 'en')).toBe('');
    expect(estimateText('ctr', null, 'USD', 'en')).toBe('');
    expect(estimateText('cost_per_add_to_cart', undefined, 'USD', 'en')).toBe(
      ''
    );
  });
});

describe('the code tables', () => {
  it('list every code of the contract, once', () => {
    expect([...LADDER_OUTCOMES].sort()).toEqual([
      'lost',
      'not_yet',
      'retry_later',
      'won',
    ]);
    expect([...LADDER_RESULTS].sort()).toEqual([
      'no_conclusion',
      'none_passed',
      'passed',
      'winner',
    ]);
    expect([...LADDER_WHY].sort()).toEqual([
      'observational',
      'overlapping',
      'short_of_data',
      'uneven_spend',
      'unsteady_daily_numbers',
    ]);
    expect([...LADDER_STEPS].sort()).toEqual([
      'elements',
      'end',
      'expressions',
      'new_claims',
      'rerun_top_two',
    ]);
    expect(LADDER_REASONS).toHaveLength(15);
    expect(new Set(LADDER_REASONS).size).toBe(15);
    expect(LADDER_REASONS).toContain('insufficient_adds_to_cart');
    expect(LADDER_REASONS).toContain('degenerate_daily_uncertainty');
  });

  it('are keyed by the generated unions', () => {
    // A compile-time check: a code the contract adds or drops breaks this file.
    const result: Record<NonNullable<Round['result']>, true> = {
      winner: true,
      no_conclusion: true,
      passed: true,
      none_passed: true,
    };
    expect(Object.keys(result).sort()).toEqual([...LADDER_RESULTS].sort());
  });
});
