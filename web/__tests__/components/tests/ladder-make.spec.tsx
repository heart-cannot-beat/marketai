/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { LadderMake } from '@/components/tests/LadderMake';
import type { LadderMake as MakeResult } from '@/hooks/tests/useLadderMake';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import type { QuoteState } from '@/hooks/tests/useTestQuote';
import type { GenerationQuote } from '@/lib/tests/ladder-next';

/**
 * The card that makes the next round's pictures (test ladder design
 * §5.5-§5.7, F4.3): it renders what `useLadderMake` returns, so the hook is
 * driven from here, every mode and stage in turn.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({
    asPath: '/w/acme/p/prod_home/tests/mp_test',
    query: {},
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));
const mockUseLadderMake = jest.fn();
jest.mock('@/hooks/tests/useLadderMake', () => ({
  useLadderMake: (...args: unknown[]) => mockUseLadderMake(...args),
}));

const LADDER = {
  test_id: 'mt_1',
  rounds: [{ id: 'r_1' }],
} as unknown as MarketingLadder;
const IDEAS = '/w/acme/p/prod_home/ideas';

function generation(over: Partial<GenerationQuote> = {}): GenerationQuote {
  return {
    test_id: 'mt_1',
    kind: 'expressions',
    claim_id: 'a_1',
    count: 2,
    images_each: 2,
    available: true,
    unavailable_reason: null,
    execution_mode: 'byok',
    maximum_cost: '1.50',
    currency: 'USD',
    image_provider: 'openai',
    image_model: 'gpt-image-2',
    ways_of_telling: [
      {
        expression_id: 'e_0',
        combination_id: 'c_0',
        images: 2,
        missing: 0,
        in_latest_round: true,
      },
      {
        expression_id: 'e_1',
        combination_id: 'c_1',
        images: 2,
        missing: 0,
        in_latest_round: true,
      },
    ],
    steps: [
      {
        step: 'ways_of_telling',
        quantity: 2,
        unit_maximum: '0.05',
        maximum_cost: '0.10',
      },
      {
        step: 'images',
        quantity: 4,
        unit_maximum: '0.25',
        maximum_cost: '1.00',
      },
      {
        step: 'checks',
        quantity: 4,
        unit_maximum: '0.10',
        maximum_cost: '0.40',
      },
    ],
    ...over,
  } as GenerationQuote;
}
const refresh = jest.fn(async () => undefined);
function okQuote(data: GenerationQuote): QuoteState<GenerationQuote> {
  return { kind: 'ok', data, current: true, refresh };
}
function made(over: Partial<MakeResult> = {}): MakeResult {
  const data = generation();
  return {
    zero: okQuote(data),
    quote: okQuote(data),
    mode: 'fresh',
    claimName: 'Charges in 20 minutes',
    stage: 'idle',
    made: { done: 0, total: 0 },
    missing: 0,
    problem: null,
    uncertain: false,
    run: jest.fn(async () => undefined),
    ...over,
  };
}
function problemOf(code: string) {
  return {
    type: 'about:blank',
    title: code,
    status: 409,
    detail: '',
    instance: '',
    code,
    trace_id: 't',
    retryable: false,
    field_errors: [],
  };
}

function renderMake(
  result: MakeResult,
  props: Partial<React.ComponentProps<typeof LadderMake>> = {}
) {
  mockUseLadderMake.mockReturnValue(result);
  const onElement = jest.fn();
  const view = render(
    <LadderMake
      ladder={LADDER}
      kind="expressions"
      element={null}
      onElement={onElement}
      ideasHref={IDEAS}
      {...props}
    />
  );
  return { ...view, onElement };
}

beforeEach(() => {
  mockUseLadderMake.mockReset();
  refresh.mockClear();
});

describe('comparing ways of telling, nothing drafted yet', () => {
  it('asks for 1 to 3 new ways, 2 by default, and says what that compares', () => {
    renderMake(made());
    const group = screen.getByRole('radiogroup', {
      name: 'How many new ways of telling?',
    });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '1' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: '2' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '3' })).not.toBeChecked();
    expect(
      screen.getByText(
        'With the 2 you have, round 2 compares 4 ways of telling.'
      )
    ).toBeInTheDocument();
    expect(mockUseLadderMake).toHaveBeenLastCalledWith(
      LADDER,
      'expressions',
      null,
      2
    );
  });

  it('names the claim and the most it costs on the button', () => {
    renderMake(made());
    expect(
      screen.getByRole('button', {
        name: 'Think of 2 more ways of telling “Charges in 20 minutes” and make 2 ads of each · at most $1.50',
      })
    ).toBeEnabled();
  });

  it('follows the choice: 3 asks the hook for 3 and the sentence adds up to 5', () => {
    renderMake(made());
    fireEvent.click(screen.getByRole('radio', { name: '3' }));
    expect(screen.getByRole('radio', { name: '3' })).toBeChecked();
    expect(mockUseLadderMake).toHaveBeenLastCalledWith(
      LADDER,
      'expressions',
      null,
      3
    );
    expect(
      screen.getByText(
        'With the 2 you have, round 2 compares 5 ways of telling.'
      )
    ).toBeInTheDocument();
  });

  it('says "1 more way" for one', () => {
    renderMake(made());
    fireEvent.click(screen.getByRole('radio', { name: '1' }));
    expect(
      screen.getByRole('button', {
        name: /Think of 1 more way of telling “Charges in 20 minutes” and make 2 ads of it/,
      })
    ).toBeInTheDocument();
  });

  it('runs the pass when the button is clicked', () => {
    const result = made();
    renderMake(result);
    fireEvent.click(screen.getByRole('button', { name: /Think of 2 more/ }));
    expect(result.run).toHaveBeenCalledTimes(1);
  });

  it('is a full-width, thumb-sized button', () => {
    renderMake(made());
    const button = screen.getByRole('button', { name: /Think of 2 more/ });
    expect(button).toHaveClass('min-h-11', 'w-full');
  });
});

describe('resuming a pass', () => {
  const resume = (steps: GenerationQuote['steps']) =>
    made({
      mode: 'resume',
      quote: okQuote(generation({ steps })),
      zero: okQuote(generation({ steps })),
    });
  const STEP = (step: 'images' | 'checks', quantity: number) => ({
    step,
    quantity,
    unit_maximum: '0.1',
    maximum_cost: '0.50',
  });

  it('has no count question and offers the missing pictures', () => {
    renderMake(resume([STEP('images', 3), STEP('checks', 3)]));
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Make the 3 missing ads · at most $1.50',
      })
    ).toBeInTheDocument();
  });

  it('says "1 missing ad" for one', () => {
    renderMake(resume([STEP('images', 1), STEP('checks', 1)]));
    expect(
      screen.getByRole('button', { name: /Make the 1 missing ad ·/ })
    ).toBeInTheDocument();
  });

  it('offers only the checks when every picture is made', () => {
    renderMake(resume([STEP('images', 0), STEP('checks', 4)]));
    expect(
      screen.getByRole('button', {
        name: 'Check the new ads · at most $1.50',
      })
    ).toBeInTheDocument();
  });
});

describe('when everything is made', () => {
  it('has no button, only the sentence and the way to the review', () => {
    renderMake(made({ mode: 'done' }));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'The new ads are made. Review them on the ad ideas page: only ads that pass go into the round.'
      )
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Review the new ads' });
    expect(link).toHaveAttribute('href', IDEAS);
    expect(link).toHaveClass('min-h-11');
  });

  it('shows the same once a pass has finished', () => {
    renderMake(made({ stage: 'done' }));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Review the new ads' })
    ).toBeInTheDocument();
  });
});

describe('a pass in progress', () => {
  it.each([
    ['drafting', 'Writing the new ways of telling…'],
    ['preparing', 'Making ads: 1 of 4'],
    ['making', 'Making ads: 1 of 4'],
    ['waiting', 'Waiting for the ads…'],
    ['checking', 'The ads are made and being checked.'],
  ] as const)('says one sentence while %s', (stage, text) => {
    renderMake(made({ stage, made: { done: 1, total: 4 } }));
    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(screen.getByRole('button', { name: /Think of/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '2' })).toBeDisabled();
  });

  it('says the element versions are being written', () => {
    renderMake(made({ stage: 'drafting' }), {
      kind: 'elements',
      element: 'scene',
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Writing the new versions…'
    );
  });
});

describe('a pass that stopped', () => {
  it('says how many pictures are still missing', () => {
    renderMake(made({ stage: 'stopped', missing: 2 }));
    expect(screen.getByRole('status')).toHaveTextContent(
      "2 ads didn't come out. You can try again."
    );
    expect(screen.getByRole('button', { name: /Think of/ })).toBeEnabled();
  });

  it('says "1 ad" for one', () => {
    renderMake(made({ stage: 'stopped', missing: 1 }));
    expect(screen.getByRole('status')).toHaveTextContent(
      "1 ad didn't come out."
    );
  });

  it('gives the reason it was refused', () => {
    renderMake(
      made({
        stage: 'stopped',
        problem: problemOf('ideas_not_ready'),
      })
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Draft the claims first.'
    );
  });

  it('says no answer came when the last command got none', () => {
    renderMake(made({ stage: 'stopped', uncertain: true }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No answer came. Try again; it will not be done twice.'
    );
  });
});

describe('the quote cannot be used', () => {
  it('shows the wait while it loads', () => {
    renderMake(
      made({
        quote: { kind: 'loading', refresh },
        zero: { kind: 'loading', refresh },
        mode: null,
      })
    );
    expect(screen.getByRole('status')).toHaveTextContent('Working it out…');
    expect(screen.queryByRole('button', { name: /Think of/ })).toBeNull();
  });

  it('says what went wrong and retries', () => {
    const quote: QuoteState<GenerationQuote> = {
      kind: 'problem',
      problem: problemOf('ideas_not_ready'),
      current: true,
      refresh,
    };
    renderMake(made({ quote, zero: quote, mode: null }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Draft the claims first.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('disables the button and says the OpenAI key is missing', () => {
    const data = generation({
      available: false,
      unavailable_reason: 'openai_key_required',
    });
    renderMake(made({ quote: okQuote(data), zero: okQuote(data), mode: null }));
    expect(screen.getByRole('button', { name: /Think of/ })).toBeDisabled();
    expect(
      screen.getByText('Add your OpenAI key in settings before making ads.')
    ).toBeInTheDocument();
  });

  it('gives the existing copy for any other reason', () => {
    const data = generation({
      available: false,
      unavailable_reason: 'ideas_not_ready',
    });
    renderMake(made({ quote: okQuote(data), zero: okQuote(data), mode: null }));
    expect(screen.getByRole('button', { name: /Think of/ })).toBeDisabled();
    expect(screen.getByText('Draft the claims first.')).toBeInTheDocument();
  });
});

describe('comparing elements', () => {
  const versions = (over: Partial<GenerationQuote> = {}) =>
    generation({
      kind: 'elements',
      element: 'scene',
      expression_id: 'e_9',
      base_asset_version_ids: ['av_1', 'av_2', 'av_3'],
      versions: [],
      ways_of_telling: [],
      ...over,
    });

  it('asks what to change and shows nothing else until it is chosen', () => {
    const { onElement } = renderMake(made(), {
      kind: 'elements',
      element: null,
    });
    expect(
      screen.getByRole('radiogroup', { name: 'What to change?' })
    ).toBeInTheDocument();
    for (const label of ['Scene (background)', 'Person', 'Headline'])
      expect(screen.getByRole('radio', { name: label })).not.toBeChecked();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('radiogroup', {
        name: 'How many new ways of telling?',
      })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Person' }));
    expect(onElement).toHaveBeenCalledWith('person');
  });

  it('names the element and the pictures it starts from, always 2 versions', () => {
    const data = versions();
    renderMake(
      made({ quote: okQuote(data), zero: okQuote(data), mode: 'fresh' }),
      { kind: 'elements', element: 'scene' }
    );
    expect(
      screen.getByRole('radio', { name: 'Scene (background)' })
    ).toBeChecked();
    expect(
      screen.getByRole('button', {
        name: 'Make 2 versions with a new scene · at most $1.50',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Each version changes only the scene, once in each of the 3 original ads; everything else stays.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: '3' })).not.toBeInTheDocument();
    expect(mockUseLadderMake).toHaveBeenLastCalledWith(
      LADDER,
      'elements',
      'scene',
      2
    );
  });

  it('locks the choice while a pass runs', () => {
    const data = versions();
    renderMake(
      made({
        quote: okQuote(data),
        zero: okQuote(data),
        stage: 'making',
        made: { done: 0, total: 3 },
      }),
      { kind: 'elements', element: 'scene' }
    );
    expect(screen.getByRole('radio', { name: 'Person' })).toBeDisabled();
  });
});
