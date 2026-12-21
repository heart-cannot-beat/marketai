import {
  addBackCandidates,
  capPrefill,
  LADDER_ELEMENTS,
  newPicturesOf,
  picturesToMake,
  roundAnswersOf,
  roundFormProblems,
  roundQueryOf,
  ROUND_DEFAULT_DAYS,
  workOf,
  type GenerationQuote,
  type LadderCapData,
  type RoundForm,
} from '@/lib/tests/ladder-next';

function form(over: Partial<RoundForm> = {}): RoundForm {
  return { budget: '400', days: '7', claimIds: [], ...over };
}

describe('LADDER_ELEMENTS', () => {
  it('lists the three elements and the default days are a week', () => {
    expect([...LADDER_ELEMENTS].sort()).toEqual([
      'headline',
      'person',
      'scene',
    ]);
    expect(ROUND_DEFAULT_DAYS).toBe('7');
  });
});

describe('roundFormProblems', () => {
  it('has none for a budget and 7 to 90 days', () => {
    expect(roundFormProblems(form())).toEqual({});
    expect(roundFormProblems(form({ days: '90' }))).toEqual({});
  });

  it('requires the budget and rejects 0, negatives and text', () => {
    expect(roundFormProblems(form({ budget: '' })).budget).toBe('required');
    expect(roundFormProblems(form({ budget: '  ' })).budget).toBe('required');
    for (const budget of ['0', '-1', 'abc'])
      expect(roundFormProblems(form({ budget })).budget).toBe('invalid');
  });

  it('rejects days outside 7 to 90 and fractions, and requires them', () => {
    for (const days of ['6', '91', '7.5'])
      expect(roundFormProblems(form({ days })).days).toBe('invalid');
    expect(roundFormProblems(form({ days: '' })).days).toBe('required');
  });
});

describe('roundAnswersOf', () => {
  it('is null for an answer with a problem', () => {
    expect(
      roundAnswersOf('expressions', form({ budget: '' }), null)
    ).toBeNull();
  });

  it('needs an element to compare elements, and sends it only then', () => {
    expect(roundAnswersOf('elements', form(), null)).toBeNull();
    expect(roundAnswersOf('elements', form(), 'scene')).toEqual({
      kind: 'elements',
      round_budget: '400',
      duration_days: 7,
      element: 'scene',
    });
    expect(roundAnswersOf('expressions', form(), 'scene')).toEqual({
      kind: 'expressions',
      round_budget: '400',
      duration_days: 7,
    });
  });

  it('sends claim_ids for new claims only', () => {
    const ids = form({ claimIds: ['a_1', 'a_2'] });
    expect(roundAnswersOf('new_claims', ids, null)).toEqual({
      kind: 'new_claims',
      round_budget: '400',
      duration_days: 7,
      claim_ids: ['a_1', 'a_2'],
    });
    expect(roundAnswersOf('rerun_top_two', ids, 'scene')).toEqual({
      kind: 'rerun_top_two',
      round_budget: '400',
      duration_days: 7,
    });
  });

  it('reads amounts with separators', () => {
    expect(
      roundAnswersOf('rerun_top_two', form({ budget: '1,200' }), null)
        ?.round_budget
    ).toBe('1200');
  });
});

describe('roundQueryOf', () => {
  it('keeps claim_ids as an array and writes the numbers as text', () => {
    expect(
      roundQueryOf({
        kind: 'new_claims',
        round_budget: '400',
        duration_days: 7,
        claim_ids: ['a_1', 'a_2'],
      })
    ).toEqual({
      kind: 'new_claims',
      round_budget: '400',
      duration_days: '7',
      claim_ids: ['a_1', 'a_2'],
    });
  });

  it('leaves out what is not given', () => {
    const query = roundQueryOf({
      kind: 'elements',
      round_budget: 400,
      duration_days: 7,
      element: 'person',
      start_date: undefined,
    });
    expect(query).toEqual({
      kind: 'elements',
      round_budget: '400',
      duration_days: '7',
      element: 'person',
    });
    expect('start_date' in query).toBe(false);
  });
});

function cap(over: Partial<LadderCapData> = {}): LadderCapData {
  return {
    media_budget: '1000.00',
    max_small_rounds: 3,
    spent: '234.20',
    remaining_budget: '765.80',
    rounds_used: 1,
    remaining_rounds: 2,
    ...over,
  };
}

describe('capPrefill', () => {
  it('raises the budget to spent plus the round, rounded up to a whole unit', () => {
    expect(capPrefill(cap(), 'ladder_budget_short', '1000')).toEqual({
      budget: '1235',
      rounds: '3',
    });
  });

  it('never goes below the current budget', () => {
    expect(capPrefill(cap(), 'ladder_budget_short', '100').budget).toBe('1000');
    expect(
      capPrefill(cap({ media_budget: '1000.50' }), 'ladder_budget_short', '1')
        .budget
    ).toBe('1001');
  });

  it('adds a round only when the rounds are used up', () => {
    expect(capPrefill(cap(), 'ladder_rounds_used_up', '100').rounds).toBe('4');
    expect(capPrefill(cap(), 'plan_invalid', '100').rounds).toBe('3');
    expect(capPrefill(cap(), 'ladder_budget_short', '100').rounds).toBe('3');
  });

  it('keeps the current budget when the round budget is not a number', () => {
    expect(capPrefill(cap(), 'ladder_budget_short', 'abc').budget).toBe('1000');
    expect(capPrefill(cap(), 'ladder_budget_short', '').budget).toBe('1000');
  });
});

function zero(over: Partial<GenerationQuote> = {}): GenerationQuote {
  return {
    kind: 'expressions',
    count: 0,
    steps: [],
    ways_of_telling: [],
    versions: [],
    base_asset_version_ids: [],
    ...over,
  } as unknown as GenerationQuote;
}
const step = (quantity: number) => ({
  step: 'images' as const,
  quantity,
  unit_maximum: '0.1',
  maximum_cost: '1',
});
const way = (inLatest: boolean, missing = 0, n = 1) => ({
  expression_id: `e_${n}`,
  combination_id: `c_${n}`,
  images: 2 - missing,
  missing,
  in_latest_round: inLatest,
});

describe('workOf', () => {
  const steps = (images: number, checks: number) => [
    {
      step: 'ways_of_telling' as const,
      quantity: 0,
      unit_maximum: '0.05',
      maximum_cost: '0',
    },
    step(images),
    { ...step(checks), step: 'checks' as const },
  ];

  it('is nothing when no step of the count 0 quote has anything to do', () => {
    expect(workOf(zero({ steps: steps(0, 0) }))).toBeNull();
    expect(workOf(zero())).toBeNull();
  });

  it('counts the pictures to make and the checks to run', () => {
    expect(workOf(zero({ steps: steps(3, 3) }))).toEqual({
      images: 3,
      checks: 3,
    });
    expect(workOf(zero({ steps: steps(0, 4) }))).toEqual({
      images: 0,
      checks: 4,
    });
  });
});

describe('newPicturesOf', () => {
  it('is a way of telling the latest round did not use that has a picture', () => {
    expect(
      newPicturesOf(zero({ ways_of_telling: [way(true), way(false, 2, 2)] }))
    ).toBe(false);
    expect(
      newPicturesOf(zero({ ways_of_telling: [way(true), way(false, 1, 2)] }))
    ).toBe(true);
    // The winner's own pictures are not new, even when one is missing.
    expect(newPicturesOf(zero({ ways_of_telling: [way(true, 1)] }))).toBe(
      false
    );
  });

  it('is, for elements, a version with a picture', () => {
    const version = (images: number) => ({
      combination_id: 'c_9',
      value: 'Night street',
      images,
      missing: 2 - images,
      missing_from: images > 0 ? ['av_2'] : ['av_1', 'av_2'],
    });
    expect(newPicturesOf(zero({ kind: 'elements' }))).toBe(false);
    expect(
      newPicturesOf(zero({ kind: 'elements', versions: [version(0)] }))
    ).toBe(false);
    expect(
      newPicturesOf(zero({ kind: 'elements', versions: [version(1)] }))
    ).toBe(true);
  });
});

describe('picturesToMake', () => {
  it('lists the same draft once per missing picture of a way of telling', () => {
    const quote = zero({
      ways_of_telling: [way(true, 0, 1), way(false, 2, 2)],
    });
    expect(
      picturesToMake(quote, [
        { combination_id: 'c_1', draft_id: 'd_1' },
        { combination_id: 'c_2', draft_id: 'd_2' },
      ])
    ).toEqual({
      items: [
        { combinationId: 'c_2', draftId: 'd_2' },
        { combinationId: 'c_2', draftId: 'd_2' },
      ],
      unmatched: 0,
    });
  });

  it('counts a missing picture with no draft as unmatched', () => {
    const quote = zero({ ways_of_telling: [way(false, 2, 2)] });
    expect(picturesToMake(quote, [])).toEqual({ items: [], unmatched: 2 });
  });

  it('takes, for each version, the draft of each original it lacks a picture from', () => {
    const quote = zero({
      kind: 'elements',
      base_asset_version_ids: ['av_1', 'av_2'],
      versions: [
        {
          combination_id: 'c_7',
          value: 'Night street',
          images: 1,
          missing: 1,
          missing_from: ['av_2'],
        },
        {
          combination_id: 'c_8',
          value: 'Garage',
          images: 0,
          missing: 2,
          missing_from: ['av_1', 'av_2'],
        },
      ],
    });
    const drafts = [
      { combination_id: 'c_7', draft_id: 'd_7a' },
      { combination_id: 'c_7', draft_id: 'd_7b' },
      { combination_id: 'c_8', draft_id: 'd_8a' },
      { combination_id: 'c_8', draft_id: 'd_8b' },
    ];
    expect(picturesToMake(quote, drafts)).toEqual({
      items: [
        { combinationId: 'c_7', draftId: 'd_7b', base: 'av_2' },
        { combinationId: 'c_8', draftId: 'd_8a', base: 'av_1' },
        { combinationId: 'c_8', draftId: 'd_8b', base: 'av_2' },
      ],
      unmatched: 0,
    });
    expect(picturesToMake(quote, drafts.slice(0, 3)).unmatched).toBe(1);
  });
});

describe('addBackCandidates', () => {
  const latest = {
    top_two: ['g_1', 'g_2'],
    groups: [
      { id: 'g_1', label: 'Charge faster', combination_ids: ['c_1'] },
      { id: 'g_2', label: 'Charge anywhere', combination_ids: ['c_2'] },
      { id: 'g_3', label: 'Charge cheaper', combination_ids: ['c_3', 'c_4'] },
      { id: 'g_4', label: 'Charge quietly', combination_ids: ['c_5'] },
    ],
  } as unknown as Parameters<typeof addBackCandidates>[0];

  it('lists the groups outside the top two, by label, with the first combination’s claim', () => {
    const angles: Record<string, string> = {
      c_3: 'a_3',
      c_4: 'a_x',
      c_5: 'a_5',
    };
    expect(addBackCandidates(latest, (id) => angles[id])).toEqual([
      { angleId: 'a_3', label: 'Charge cheaper' },
      { angleId: 'a_5', label: 'Charge quietly' },
    ]);
  });

  it('skips a group whose combination is not found', () => {
    expect(
      addBackCandidates(latest, (id) => (id === 'c_5' ? 'a_5' : undefined))
    ).toEqual([{ angleId: 'a_5', label: 'Charge quietly' }]);
  });
});
