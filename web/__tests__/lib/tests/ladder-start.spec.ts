import {
  emptyLadderForm,
  ladderFormProblems,
  ladderQueryOf,
  ladderQuoteQuery,
  type LadderForm,
} from '@/lib/tests/ladder-start';
import { emptyForm, formProblems } from '@/lib/tests/take-to-test';

function form(over: Partial<LadderForm> = {}): LadderForm {
  return { ...emptyLadderForm('UTC'), ...over };
}

describe('emptyLadderForm', () => {
  it('records adds to cart by default and has no attribution window', () => {
    const empty = emptyLadderForm('UTC');
    expect(empty.addsToCartTracked).toBe(true);
    expect(empty).not.toHaveProperty('attributionWindow');
  });
});

describe('ladderQuoteQuery', () => {
  it('is null until the three answers are given and valid', () => {
    expect(ladderQuoteQuery(form())).toBeNull();
    expect(ladderQuoteQuery(form({ targetCost: '40' }))).toBeNull();
    expect(
      ladderQuoteQuery(
        form({ targetCost: '40', roundBudget: '400', durationDays: '3' })
      )
    ).toBeNull();
    expect(
      ladderQuoteQuery(form({ targetCost: 'abc', roundBudget: '400' }))
    ).toBeNull();
  });

  it('carries the answers, leaving unset options out', () => {
    expect(
      ladderQuoteQuery(
        form({ targetCost: '40', roundBudget: '400', accountTimezone: '' })
      )
    ).toEqual({
      target_cost: '40',
      round_budget: '400',
      duration_days: 7,
      adds_to_cart_tracked: true,
    });
  });

  it('sends false when the store does not record adds to cart', () => {
    expect(
      ladderQuoteQuery(
        form({
          targetCost: '40',
          roundBudget: '400',
          accountTimezone: '',
          addsToCartTracked: false,
        })
      )
    ).toMatchObject({ adds_to_cart_tracked: false });
  });

  it('carries the budget cap and the round count when given, never an attribution window', () => {
    const answers = ladderQuoteQuery(
      form({
        targetCost: '1,040',
        roundBudget: '400',
        accountTimezone: '',
        mediaBudget: '1,800',
        maxSmallRounds: '2',
        landingPage: ' https://shop.example/charger ',
      })
    );
    expect(answers).toEqual({
      target_cost: '1040',
      round_budget: '400',
      duration_days: 7,
      adds_to_cart_tracked: true,
      media_budget: '1800',
      max_small_rounds: 2,
      landing_page: 'https://shop.example/charger',
    });
    expect(answers).not.toHaveProperty('attribution_window');
  });
});

describe('ladderQueryOf', () => {
  it('writes every value as text, booleans as true or false', () => {
    expect(
      ladderQueryOf({
        target_cost: '40',
        round_budget: '400',
        duration_days: 7,
        adds_to_cart_tracked: false,
        max_small_rounds: 2,
      })
    ).toEqual({
      target_cost: '40',
      round_budget: '400',
      duration_days: '7',
      adds_to_cart_tracked: 'false',
      max_small_rounds: '2',
    });
    expect(
      ladderQueryOf({
        target_cost: '40',
        round_budget: '400',
        duration_days: 7,
        adds_to_cart_tracked: true,
      }).adds_to_cart_tracked
    ).toBe('true');
  });

  it('leaves out null and missing values', () => {
    const query = ladderQueryOf({
      target_cost: '40',
      round_budget: '400',
      duration_days: 7,
      adds_to_cart_tracked: true,
      audience: null,
      offer: undefined,
    });
    expect(query).not.toHaveProperty('audience');
    expect(query).not.toHaveProperty('offer');
  });
});

describe('ladderFormProblems', () => {
  const long = 'x'.repeat(2001);
  const cases: Array<[string, Partial<LadderForm>, boolean]> = [
    ['nothing given', {}, false],
    [
      'no landing page where required',
      { targetCost: '3', roundBudget: '9' },
      true,
    ],
    ['bad money', { targetCost: 'abc', roundBudget: '0' }, false],
    [
      'bad days',
      { targetCost: '3', roundBudget: '9', durationDays: '3' },
      false,
    ],
    [
      'bad rounds and cap',
      {
        targetCost: '3',
        roundBudget: '9',
        maxSmallRounds: '30',
        mediaBudget: 'x',
      },
      false,
    ],
    [
      'bad landing page and too long text',
      {
        targetCost: '3',
        roundBudget: '9',
        landingPage: 'acme',
        audience: long,
      },
      false,
    ],
  ];

  it.each(cases)('says what step 2 says: %s', (_name, over, required) => {
    const { addsToCartTracked, ...shared } = form(over);
    void addsToCartTracked;
    expect(ladderFormProblems(form(over), required)).toEqual(
      formProblems(
        { ...emptyForm('UTC'), ...shared, attributionWindow: '' },
        required
      )
    );
  });

  it('is not empty for the cases above, so the comparison means something', () => {
    for (const [, over, required] of cases)
      expect(
        Object.keys(ladderFormProblems(form(over), required)).length
      ).toBeGreaterThan(0);
  });
});
