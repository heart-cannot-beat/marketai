/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { LadderMake } from '@/components/tests/LadderMake';
import type { LadderMake as MakeResult } from '@/hooks/tests/useLadderMake';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import type { QuoteState } from '@/hooks/tests/useTestQuote';
import env from '@/lib/env';
import type { GenerationQuote } from '@/lib/tests/ladder-next';
import { ad, ideasDetail } from '../ideas/fixtures';

/**
 * The card that makes the next round's pictures (test ladder design
 * §5.5-§5.7, F4.3 and its fix wave): it renders what `useLadderMake` returns,
 * so the hook is driven from here, every shape and stage in turn. The real
 * hook and card together are in the hook's spec.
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
// What the list of an original's pictures reads (#398).
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'OWNER' },
  }),
}));
const mockIdeas = jest.fn();
jest.mock('@/hooks/ideas/useIdeasProject', () => ({
  useIdeasProject: (...args: unknown[]) => mockIdeas(...args),
}));
jest.mock('@/components/workspace/useMarketingImageSource', () => ({
  useMarketingImageSource: (id: string) => ({
    imageUrl: `blob:image-${id}`,
    imageFailed: false,
    onImageError: jest.fn(),
  }),
}));

const LADDER = {
  test_id: 'mt_1',
  product_id: 'prod_home',
  source_project_id: 'mp_ideas',
  rounds: [{ id: 'r_1' }],
} as unknown as MarketingLadder;
const IDEAS = '/w/acme/p/prod_home/ideas';

type Steps = GenerationQuote['steps'];
const steps = (drafting: number, images: number, checks: number): Steps => [
  {
    step: 'ways_of_telling',
    quantity: drafting,
    unit_maximum: '0.05',
    maximum_cost: '0.05',
  },
  { step: 'images', quantity: images, unit_maximum: '0.25', maximum_cost: '1' },
  { step: 'checks', quantity: checks, unit_maximum: '0.10', maximum_cost: '1' },
];
const WINNER = {
  expression_id: 'e_0',
  combination_id: 'c_0',
  images: 2,
  missing: 0,
  in_latest_round: true,
};
const OTHER = { ...WINNER, expression_id: 'e_1', combination_id: 'c_1' };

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
    ways_of_telling: [WINNER, OTHER],
    steps: steps(1, 4, 4),
    ...over,
  } as GenerationQuote;
}
/** The count 0 quote: nothing left to do unless said. */
function zeroQuote(over: Partial<GenerationQuote> = {}): GenerationQuote {
  return generation({
    count: 0,
    maximum_cost: '0.00',
    steps: steps(0, 0, 0),
    ...over,
  });
}
const refresh = jest.fn(async () => undefined);
function okQuote(
  data: GenerationQuote,
  current = true
): QuoteState<GenerationQuote> {
  return { kind: 'ok', data, current, refresh };
}
function made(over: Partial<MakeResult> = {}): MakeResult {
  const zero = zeroQuote();
  return {
    zero: okQuote(zero),
    quote: okQuote(generation()),
    known: zero,
    work: null,
    newPictures: false,
    ready: true,
    claimName: 'Charges in 20 minutes',
    clicked: null,
    stage: 'idle',
    made: { done: 0, total: 0 },
    missing: 0,
    problem: null,
    uncertain: false,
    run: jest.fn(async () => undefined),
    ...over,
  };
}
/** The hook as it answers the card: the quote of the count the card asks for. */
function serve(result: MakeResult) {
  mockUseLadderMake.mockImplementation(
    (_ladder: unknown, _kind: unknown, _element: unknown, count: number) =>
      result.quote.kind === 'ok'
        ? {
            ...result,
            quote: okQuote(
              { ...result.quote.data, count },
              result.quote.current
            ),
          }
        : result
  );
}
/** Something is left to do: `images` pictures to make, `checks` checks. */
function withWork(
  images: number,
  checks: number,
  cost = '0.70',
  over: Partial<MakeResult> = {}
): MakeResult {
  const zero = zeroQuote({
    maximum_cost: cost,
    steps: steps(0, images, checks),
  });
  return made({
    zero: okQuote(zero),
    known: zero,
    work: { images, checks },
    ...over,
  });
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
  serve(result);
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
const DRAFT_2 =
  'Think of 2 more ways of telling “Charges in 20 minutes” and make 2 ads of each · at most $1.50';
const paidButtons = () =>
  screen
    .queryAllByRole('button')
    .filter((button) => /at most/.test(button.textContent ?? ''));

beforeEach(() => {
  mockUseLadderMake.mockReset();
  refresh.mockClear();
});

describe('comparing ways of telling, nothing made yet', () => {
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

  it('names the claim and the most it costs on the only button', () => {
    renderMake(made());
    expect(screen.getByRole('button', { name: DRAFT_2 })).toBeEnabled();
    expect(paidButtons()).toHaveLength(1);
    expect(
      screen.queryByRole('link', { name: 'Review the new ads' })
    ).not.toBeInTheDocument();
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

  it('runs a pass of the count its quote was read for', () => {
    const result = made();
    renderMake(result);
    fireEvent.click(screen.getByRole('radio', { name: '3' }));
    fireEvent.click(screen.getByRole('button', { name: /Think of 3 more/ }));
    expect(result.run).toHaveBeenCalledTimes(1);
    expect(result.run).toHaveBeenCalledWith(3);
  });

  it('is a full-width, thumb-sized button', () => {
    renderMake(made());
    const button = screen.getByRole('button', { name: /Think of 2 more/ });
    expect(button).toHaveClass('min-h-11', 'w-full');
  });

  it('keeps the button off until the ideas are read (M4)', () => {
    renderMake(made({ ready: false }));
    expect(screen.getByRole('button', { name: DRAFT_2 })).toBeDisabled();
  });

  it('keeps the button off while its quote is read again', () => {
    renderMake(made({ quote: okQuote(generation(), false) }));
    expect(screen.getByRole('button', { name: DRAFT_2 })).toBeDisabled();
  });
});

describe('what is already there (Ruling J)', () => {
  it('run 6: the missing pictures first, then the count question and the drafting button, both with their cost', () => {
    const result = withWork(2, 2, '0.70', {
      newPictures: true,
      quote: okQuote(generation({ maximum_cost: '2.15' })),
    });
    renderMake(result);
    const missing = screen.getByRole('button', {
      name: 'Make the 2 missing ads · at most $0.70',
    });
    const more = screen.getByRole('button', {
      name: 'Think of 2 more ways of telling “Charges in 20 minutes” and make 2 ads of each · at most $2.15',
    });
    const question = screen.getByRole('radiogroup', {
      name: 'How many new ways of telling?',
    });
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(missing, question)).toBe(true);
    expect(follows(question, more)).toBe(true);
    expect(missing).toBeEnabled();
    expect(more).toBeEnabled();
    expect(missing).toHaveClass('min-h-11', 'w-full');
    // New pictures to review, but the sentence waits until nothing is left.
    expect(
      screen.getByRole('link', { name: 'Review the new ads' })
    ).toHaveAttribute('href', IDEAS);
    expect(screen.queryByText(/The new ads are made/)).toBeNull();

    fireEvent.click(missing);
    expect(result.run).toHaveBeenLastCalledWith(0);
    fireEvent.click(more);
    expect(result.run).toHaveBeenLastCalledWith(2);
  });

  it('a fresh claim whose winning way lacks a picture: both buttons, nothing to review', () => {
    renderMake(withWork(1, 1, '0.35'));
    expect(
      screen.getByRole('button', {
        name: 'Make the 1 missing ad · at most $0.35',
      })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: DRAFT_2 })).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('offers the checks when every picture is made', () => {
    renderMake(withWork(0, 4, '0.40', { newPictures: true }));
    expect(
      screen.getByRole('button', {
        name: 'Check the new ads · at most $0.40',
      })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: DRAFT_2 })).toBeInTheDocument();
  });

  it('nothing left and new pictures: the sentence, the review and still the drafting button', () => {
    renderMake(made({ newPictures: true }));
    expect(
      screen.getByText(
        'The new ads are made. Review them on the ad ideas page: only ads that pass go into the round.'
      )
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Review the new ads' });
    expect(link).toHaveAttribute('href', IDEAS);
    expect(link).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: DRAFT_2 })).toBeEnabled();
    expect(paidButtons()).toHaveLength(1);
  });

  it('counts the ways of telling the count 0 quote has', () => {
    const zero = zeroQuote({
      ways_of_telling: [WINNER, OTHER, { ...OTHER, combination_id: 'c_9' }],
    });
    renderMake(made({ zero: okQuote(zero), known: zero }));
    expect(
      screen.getByText(
        'With the 3 you have, round 2 compares 5 ways of telling.'
      )
    ).toBeInTheDocument();
  });

  it('keeps the missing button off while the count 0 quote is read again', () => {
    const result = withWork(2, 2);
    renderMake({
      ...result,
      zero: okQuote(result.known!, false),
    });
    expect(
      screen.getByRole('button', { name: /Make the 2 missing ads/ })
    ).toBeDisabled();
  });
});

describe('a pass in progress (I1)', () => {
  const CLICKED = generation({ maximum_cost: '1.45' });
  const planning = generation({
    available: false,
    unavailable_reason: 'planning_in_progress',
    maximum_cost: '0',
  });
  const running = (over: Partial<MakeResult> = {}) =>
    made({
      clicked: { count: 2, quote: CLICKED },
      made: { done: 1, total: 4 },
      ...over,
    });

  it.each([
    ['drafting', 'Writing the new ways of telling…'],
    ['preparing', 'Getting the ads ready…'],
    ['making', 'Making ads: 1 of 4'],
    ['waiting', 'Waiting for the ads…'],
    ['checking', 'The ads are made and being checked.'],
  ] as const)('says one sentence while %s', (stage, text) => {
    renderMake(running({ stage }));
    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(
      screen.getByRole('button', {
        name: /Think of 2 more.* · at most \$1\.45$/,
      })
    ).toBeDisabled();
    expect(screen.getByRole('radio', { name: '2' })).toBeDisabled();
  });

  it('shows the clicked cost, not the quote read now, and no reason line', () => {
    renderMake(
      running({
        stage: 'drafting',
        zero: okQuote({ ...planning, count: 0 }),
        known: { ...planning, count: 0 },
        quote: okQuote(planning),
      })
    );
    expect(
      screen.getByRole('button', {
        name: 'Think of 2 more ways of telling “Charges in 20 minutes” and make 2 ads of each · at most $1.45',
      })
    ).toBeDisabled();
    expect(paidButtons()).toHaveLength(1);
    expect(screen.queryByText(/\$0\.00/)).toBeNull();
    expect(screen.queryByText(/AI is working/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('a pass of the missing button shows that button, alone', () => {
    const missing = zeroQuote({
      maximum_cost: '0.70',
      steps: steps(0, 2, 2),
    });
    renderMake(
      withWork(2, 2, '0.70', {
        stage: 'making',
        made: { done: 0, total: 2 },
        clicked: { count: 0, quote: missing },
        newPictures: true,
      })
    );
    expect(
      screen.getByRole('button', {
        name: 'Make the 2 missing ads · at most $0.70',
      })
    ).toBeDisabled();
    expect(paidButtons()).toHaveLength(1);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('says it is getting the ads ready until it knows how many to make (M9)', () => {
    renderMake(running({ stage: 'making', made: { done: 0, total: 0 } }));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Getting the ads ready…'
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('0 of 0');
  });

  it('says the element versions are being written', () => {
    renderMake(running({ stage: 'drafting' }), {
      kind: 'elements',
      element: 'scene',
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Writing the new versions…'
    );
  });
});

describe('a pass that stopped', () => {
  it('says how many pictures are still missing, and the buttons are back', () => {
    renderMake(withWork(2, 2, '0.70', { stage: 'stopped', missing: 2 }));
    expect(screen.getByRole('status')).toHaveTextContent(
      "2 ads didn't come out. You can try again."
    );
    expect(
      screen.getByRole('button', { name: /Make the 2 missing ads/ })
    ).toBeEnabled();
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

/** A code without a sentence of its own is never shown (#383). */
describe('while passing is checking', () => {
  beforeEach(() => {
    env.passIsCheckEnabled = true;
  });
  afterEach(() => {
    env.passIsCheckEnabled = false;
  });
  const NOT_SET_UP =
    'This site has not set up the AI model for checking yet, so nothing can be checked for now. Ask your administrator.';
  const stopped = (code: string) => {
    renderMake(made({ stage: 'stopped', problem: problemOf(code) }));
    return screen.getByRole('alert');
  };

  it('a pass that found nothing to do says so', () => {
    expect(stopped('nothing_to_check')).toHaveTextContent(
      /^There's no image to check right now\. See what each one still needs on the ideas page\.$/
    );
  });

  it('a checker that is not set up reads as elsewhere', () => {
    expect(stopped('qc_not_configured')).toHaveTextContent(NOT_SET_UP);
  });

  it('drafting that costs something else now reads as on the ideas page', () => {
    expect(stopped('planner_unavailable')).toHaveTextContent(
      "What drafting costs changed, or drafting isn't available right now. Look at the new maximum and try again."
    );
  });

  it('any other reason without a sentence reads as the general one', () => {
    expect(stopped('something_new')).toHaveTextContent(
      'The action could not be completed. Refresh and try again.'
    );
  });

  it('one that has a sentence keeps it', () => {
    expect(stopped('ideas_not_ready')).toHaveTextContent(
      'Draft the claims first.'
    );
  });

  it('nor does a quote that cannot be used show its code', () => {
    const quote = generation({
      available: false,
      unavailable_reason: 'qc_not_configured',
    });
    renderMake(made({ quote: okQuote(quote) }));
    expect(screen.getByText(NOT_SET_UP)).toBeInTheDocument();
  });
});

/**
 * The elements round carries the original's pictures as they are, so nothing
 * is sold for a round they keep from starting (#398).
 */
describe("the original's pictures cannot be used", () => {
  type Refused = NonNullable<GenerationQuote['not_exportable']>[number];
  type Code = Refused['reasons'][number]['code'];
  const refusedAd = (id: string, ...codes: Code[]): Refused => ({
    asset_version_id: id,
    status: 'draft',
    reasons: codes.map((code) => ({ code })),
  });
  const heldBack = (ads: Refused[], over: Partial<GenerationQuote> = {}) =>
    generation({
      kind: 'elements',
      available: false,
      unavailable_reason: 'ads_not_exportable',
      not_exportable: ads,
      maximum_cost: '0',
      ...over,
    });
  const PICTURES = [
    refusedAd('av_1', 'facts_changed'),
    refusedAd('av_2', 'photo_unavailable'),
  ];
  const ELEMENTS = { kind: 'elements', element: 'scene' } as const;
  /** Both quotes give it: pictures of versions are missing, and more could be written. */
  const both = (over: Partial<MakeResult> = {}) => {
    const zero = heldBack(PICTURES, { count: 0, steps: steps(0, 2, 2) });
    return made({
      zero: okQuote(zero),
      known: zero,
      work: { images: 2, checks: 2 },
      quote: okQuote(heldBack(PICTURES)),
      ...over,
    });
  };
  const readIdeas = jest.fn(async () => undefined);
  const serveIdeas = (held: Refused[]) =>
    mockIdeas.mockReturnValue({
      detail: ideasDetail({
        ads: ['av_1', 'av_2'].map((id, at) =>
          ad(id, `c${at + 1}`, {
            reasons: held.find((one) => one.asset_version_id === id)?.reasons,
          })
        ),
      }),
      isLoading: false,
      failed: false,
      refresh: readIdeas,
    });
  const read = () => act(async () => undefined);
  const STOPPED =
    /^Stopped: the original's ads can't be used right now, so this round couldn't start\.$/;

  beforeEach(() => {
    mockIdeas.mockReset();
    serveIdeas(PICTURES);
  });
  afterEach(() => {
    env.passIsCheckEnabled = false;
  });

  it('says how many once and sends to the check, with no paid button', () => {
    renderMake(both(), ELEMENTS);
    expect(paidButtons()).toHaveLength(0);
    const note = screen.getByTestId('test-unavailable');
    expect(note).toHaveTextContent(
      "2 ads that passed review can't be used yet. Do the check before downloading first."
    );
    expect(within(note).getByRole('link')).toHaveAttribute(
      'href',
      `${IDEAS}?check=1`
    );
    expect(document.body.textContent).not.toMatch(/can't be downloaded/);
    expect(mockIdeas).not.toHaveBeenCalled();
  });

  it('while passing is checking names each, and what to do without a new image', async () => {
    env.passIsCheckEnabled = true;
    renderMake(both(), ELEMENTS);
    await read();
    expect(paidButtons()).toHaveLength(0);
    const rows = within(screen.getByTestId('ladder-left-out')).getAllByRole(
      'listitem'
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      "This round carries this very image, but the product facts it uses have changed since, and a new image can't take its place. Change them back in the product profile to go on, or end this test.",
      "This round carries this very image, but it can't be used any more, and a new one can't take its place. Choose another next step; if there is none, end this test and start a new one with new images.",
    ]);
    expect(mockIdeas).toHaveBeenLastCalledWith('mp_ideas', true);
    expect(document.body.textContent).not.toMatch(/av_|[a-z]_[a-z]/);
  });

  it('asks both quotes again once the ideas say something else', async () => {
    env.passIsCheckEnabled = true;
    const result = both();
    const { rerender } = renderMake(result, ELEMENTS);
    await read();
    expect(refresh).not.toHaveBeenCalled();
    serveIdeas([PICTURES[1]]);
    rerender(
      <LadderMake
        ladder={LADDER}
        {...ELEMENTS}
        onElement={jest.fn()}
        ideasHref={IDEAS}
      />
    );
    await read();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    'a pass it stopped says so (passing is checking: %s)',
    (checking) => {
      env.passIsCheckEnabled = checking;
      renderMake(
        made({ stage: 'stopped', problem: problemOf('ads_not_exportable') }),
        ELEMENTS
      );
      expect(screen.getByRole('alert')).toHaveTextContent(STOPPED);
    }
  );
});

describe('the quote cannot be used', () => {
  it('shows the wait while it loads', () => {
    renderMake(
      made({
        quote: { kind: 'loading', refresh },
        zero: { kind: 'loading', refresh },
        known: null,
      })
    );
    expect(screen.getByRole('status')).toHaveTextContent('Working it out…');
    expect(paidButtons()).toHaveLength(0);
  });

  it('says what went wrong and retries', () => {
    const quote: QuoteState<GenerationQuote> = {
      kind: 'problem',
      problem: problemOf('ideas_not_ready'),
      current: true,
      refresh,
    };
    renderMake(made({ quote, zero: quote, known: null }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Draft the claims first.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalled();
  });

  it('no OpenAI key: no drafting button and no $0.00, only the reason (Ruling M)', () => {
    const keyless = generation({
      available: false,
      unavailable_reason: 'openai_key_required',
      maximum_cost: '0',
    });
    renderMake(made({ quote: okQuote(keyless) }));
    expect(screen.queryByRole('button', { name: /Think of/ })).toBeNull();
    expect(screen.queryByText(/\$0\.00/)).toBeNull();
    expect(
      screen.getByText('Add your OpenAI key in settings before making ads.')
    ).toBeInTheDocument();
  });

  it('the key of the supplier that made the first batch is missing: the reason names it (#366)', () => {
    const keyless = (provider: string) =>
      generation({
        available: false,
        unavailable_reason: 'image_key_required',
        maximum_cost: '0',
        image_provider: provider,
        image_model: 'mango-v4',
      });
    const { unmount } = renderMake(made({ quote: okQuote(keyless('mage')) }));
    expect(screen.queryByRole('button', { name: /Think of/ })).toBeNull();
    expect(
      screen.getByText(
        "The new ads of later rounds are made by whoever made this product's first batch: Mage. Add a key for Mage in settings before making ads."
      )
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/image_key_required/);
    unmount();
    // A supplier the page has no name for is still spoken of.
    renderMake(made({ quote: okQuote(keyless('unlisted')) }));
    expect(
      screen.getByText(
        "The new ads of later rounds are made by whoever made this product's first batch: that image platform. Add a key for that image platform in settings before making ads."
      )
    ).toBeInTheDocument();
  });

  it('no OpenAI key for the missing pictures either: the reason once, no paid button', () => {
    const keyless = (count: number, work: boolean) =>
      generation({
        count,
        available: false,
        unavailable_reason: 'openai_key_required',
        maximum_cost: '0',
        steps: work ? steps(0, 2, 2) : steps(1, 6, 6),
      });
    renderMake(
      made({
        zero: okQuote(keyless(0, true)),
        known: keyless(0, true),
        work: { images: 2, checks: 2 },
        quote: okQuote(keyless(2, false)),
      })
    );
    expect(paidButtons()).toHaveLength(0);
    expect(
      screen.getAllByText('Add your OpenAI key in settings before making ads.')
    ).toHaveLength(1);
  });

  it('an original with more than 4 pictures: its own reason, no paid button (#334)', () => {
    const data = generation({
      available: false,
      unavailable_reason: 'original_pictures_too_many',
      maximum_cost: '0',
    });
    renderMake(made({ quote: okQuote(data) }));
    expect(paidButtons()).toHaveLength(0);
    expect(
      screen.getByText(
        "The winning way of telling's original had more than 4 ads in the last round. Versions are made from 4 at most, so this test can't take this step."
      )
    ).toBeInTheDocument();
  });

  it('gives the existing copy for any other reason', () => {
    const data = generation({
      available: false,
      unavailable_reason: 'ideas_not_ready',
      maximum_cost: '0',
    });
    renderMake(made({ quote: okQuote(data) }));
    expect(screen.queryByRole('button', { name: /Think of/ })).toBeNull();
    expect(screen.getByText('Draft the claims first.')).toBeInTheDocument();
  });

  it('a failed re-read after a pass keeps the review and the sentence (deferred #6)', () => {
    const quote: QuoteState<GenerationQuote> = {
      kind: 'problem',
      problem: problemOf('ideas_not_ready'),
      current: true,
      refresh,
    };
    renderMake(made({ stage: 'done', zero: quote, newPictures: true }));
    expect(
      screen.getByRole('link', { name: 'Review the new ads' })
    ).toBeInTheDocument();
    expect(screen.getByText(/The new ads are made/)).toBeInTheDocument();
  });

  it('a re-read that is still loading keeps the review and what is still missing', () => {
    renderMake(
      made({
        stage: 'stopped',
        missing: 2,
        zero: { kind: 'loading', refresh },
        quote: { kind: 'loading', refresh },
        newPictures: true,
      })
    );
    expect(
      screen.getByRole('link', { name: 'Review the new ads' })
    ).toBeInTheDocument();
    expect(screen.getByText(/2 ads didn't come out/)).toBeInTheDocument();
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
    const { onElement } = renderMake(made({ known: null }), {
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
    const result = made({ quote: okQuote(data) });
    renderMake(result, { kind: 'elements', element: 'scene' });
    expect(
      screen.getByRole('radio', { name: 'Scene (background)' })
    ).toBeChecked();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Make 2 versions with a new scene · at most $1.50',
      })
    );
    expect(result.run).toHaveBeenCalledWith(2);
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

  it('still offers 2 more versions when this element already has some (M8)', () => {
    const zero = versions({
      count: 0,
      maximum_cost: '0.00',
      steps: steps(0, 0, 0),
      versions: [
        {
          combination_id: 'cv_1',
          value: 'Night street',
          images: 3,
          missing: 0,
          missing_from: [],
        },
      ],
    });
    renderMake(
      made({
        zero: okQuote(zero),
        known: zero,
        quote: okQuote(versions()),
        newPictures: true,
      }),
      { kind: 'elements', element: 'scene' }
    );
    expect(
      screen.getByRole('button', {
        name: 'Make 2 versions with a new scene · at most $1.50',
      })
    ).toBeEnabled();
    expect(
      screen.getByRole('link', { name: 'Review the new ads' })
    ).toBeInTheDocument();
  });

  it('locks the choice while a pass runs', () => {
    const data = versions();
    renderMake(
      made({
        quote: okQuote(data),
        stage: 'making',
        made: { done: 0, total: 3 },
        clicked: { count: 2, quote: data },
      }),
      { kind: 'elements', element: 'scene' }
    );
    expect(screen.getByRole('radio', { name: 'Person' })).toBeDisabled();
    const card = screen.getByTestId('ladder-make');
    expect(
      within(card).getByRole('button', { name: /Make 2 versions/ })
    ).toBeDisabled();
  });
});
