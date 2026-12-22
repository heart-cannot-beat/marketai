/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { LadderNextRound } from '@/components/tests/LadderNextRound';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import type { TestInProgress } from '@/hooks/tests/useTestInProgress';

/**
 * What a next-step card holds once it is open (test ladder design
 * §5.5-§5.11, F4.5): the pictures card and "Start round N" for the two
 * picture steps, the two names for "rerun the top two", and for new claims
 * the explanation, the link and the claims that can be added back. The two
 * big cards are stubbed: only what the page hands them is asserted.
 */
const PICK = 'pick person';
let mockQuery: Record<string, string> = {};
const mockReplace = jest.fn();
jest.mock('next/router', () => ({
  useRouter: () => ({
    pathname: '/w/[slug]/p/[productId]/tests/[testId]',
    asPath: '/w/acme/p/prod_home/tests/mt_1',
    query: mockQuery,
    push: jest.fn(),
    replace: mockReplace,
  }),
}));
const mockMake = jest.fn();
jest.mock('@/components/tests/LadderMake', () => ({
  LadderMake: (props: Record<string, unknown>) => {
    mockMake(props);
    return (
      <div data-testid="make">
        <button
          type="button"
          onClick={() => (props.onElement as (e: string) => void)('person')}
        >
          {PICK}
        </button>
      </div>
    );
  },
}));
const mockStart = jest.fn();
jest.mock('@/components/tests/LadderRoundStart', () => ({
  LadderRoundStart: (props: Record<string, unknown>) => {
    mockStart(props);
    return <div data-testid="start" />;
  },
}));
let mockIdeas: { detail?: unknown; isLoading: boolean; failed: boolean } = {
  isLoading: false,
  failed: false,
};
jest.mock('@/hooks/ideas/useIdeasProject', () => ({
  useIdeasProject: () => mockIdeas,
}));

const IDEAS = '/w/acme/p/prod_home/ideas';
const TAKE = '/w/acme/p/prod_home/take-to-test';
const RUN = { refresh: jest.fn() } as unknown as TestInProgress;

function group(id: string, label: string, combination: string) {
  return { id, label, combination_ids: [combination] };
}
function ladderWith(compares = 'claims'): MarketingLadder {
  return {
    test_id: 'mt_1',
    source_project_id: 'mp_ideas',
    rounds: [
      {
        id: 'r_1',
        ordinal: 1,
        compares,
        top_two: ['g_a', 'g_b'],
        groups: [
          group('g_a', 'Charges in 20 minutes', 'c_a'),
          group('g_b', 'Fits any glovebox', 'c_b'),
          group('g_c', 'Works in the rain', 'c_c'),
          group('g_d', 'Cheaper than a station', 'c_d'),
        ],
      },
    ],
  } as unknown as MarketingLadder;
}
const DETAIL = {
  ideas: {
    combinations: [
      { id: 'c_a', angle_id: 'a_a' },
      { id: 'c_b', angle_id: 'a_b' },
      { id: 'c_c', angle_id: 'a_c' },
      { id: 'c_d', angle_id: 'a_d' },
    ],
  },
};

function open(step: string, ladder = ladderWith()) {
  return render(
    <LadderNextRound
      ladder={ladder}
      step={step as never}
      run={RUN}
      takeHref={TAKE}
      ideasHref={IDEAS}
    />
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery = {};
  mockIdeas = { detail: DETAIL, isLoading: false, failed: false };
});

describe('LadderNextRound', () => {
  it('ways of telling: the pictures card, then start round N, no element', () => {
    open('expressions');
    expect(mockMake).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'expressions',
        element: null,
        ideasHref: IDEAS,
      })
    );
    expect(mockStart).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'expressions',
        element: null,
        takeHref: TAKE,
        ideasHref: IDEAS,
        run: RUN,
      })
    );
    const make = screen.getByTestId('make');
    const start = screen.getByTestId('start');
    expect(
      make.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('elements: no element in the address means none chosen; picking one writes it to the address and keeps the other keys', () => {
    mockQuery = { next: 'elements', tab: 'x' };
    open('elements');
    expect(mockMake).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'elements', element: null })
    );
    expect(mockStart).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'elements', element: null })
    );
    fireEvent.click(screen.getByRole('button', { name: 'pick person' }));
    expect(mockReplace).toHaveBeenCalledWith(
      {
        pathname: '/w/[slug]/p/[productId]/tests/[testId]',
        query: { next: 'elements', tab: 'x', element: 'person' },
      },
      undefined,
      { shallow: true }
    );
  });

  it('elements: the element in the address is passed to both cards', () => {
    mockQuery = { next: 'elements', element: 'scene' };
    open('elements');
    expect(mockMake).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'elements', element: 'scene' })
    );
    expect(mockStart).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'elements', element: 'scene' })
    );
  });

  it('an element that is not one of ours counts as none chosen', () => {
    mockQuery = { next: 'elements', element: 'lighting' };
    open('elements');
    expect(mockStart).toHaveBeenLastCalledWith(
      expect.objectContaining({ element: null })
    );
  });

  it('rerun the top two: names the two groups, then goes straight to start round N', () => {
    open('rerun_top_two');
    expect(
      screen.getByText(
        'The two best groups compete again with the same ads: Charges in 20 minutes, Fits any glovebox.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId('make')).toBeNull();
    expect(mockStart).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'rerun_top_two', element: null })
    );
  });

  describe('new claims', () => {
    it('explains, links to the ad ideas page and offers the other claims, never the top two', () => {
      open('new_claims');
      expect(
        screen.getByText(/First add new claims on the ad ideas page/)
      ).toBeInTheDocument();
      const link = screen.getByRole('link', { name: 'Add claims' });
      expect(link).toHaveAttribute('href', IDEAS);
      expect(link.className).toContain('min-h-11');
      // White in the dark theme too, so its words are dark in both (#384).
      expect(link).toHaveClass('text-gray-900', 'hover:bg-gray-100');
      const boxes = screen.getByRole('group', {
        name: 'Add back other claims from the last round (optional)',
      });
      expect(within(boxes).getAllByRole('checkbox')).toHaveLength(2);
      expect(
        within(boxes).getByRole('checkbox', { name: 'Works in the rain' })
      ).not.toBeChecked();
      expect(
        within(boxes).getByRole('checkbox', {
          name: 'Cheaper than a station',
        })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('checkbox', { name: 'Charges in 20 minutes' })
      ).toBeNull();
      expect(screen.queryByTestId('make')).toBeNull();
      expect(mockStart).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'new_claims', claimIds: [] })
      );
    });

    it('a ticked claim goes to the quote and the start as claimIds, and unticking takes it out', () => {
      open('new_claims');
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Works in the rain' })
      );
      expect(mockStart).toHaveBeenLastCalledWith(
        expect.objectContaining({ claimIds: ['a_c'] })
      );
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Cheaper than a station' })
      );
      expect(mockStart).toHaveBeenLastCalledWith(
        expect.objectContaining({ claimIds: ['a_c', 'a_d'] })
      );
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Works in the rain' })
      );
      expect(mockStart).toHaveBeenLastCalledWith(
        expect.objectContaining({ claimIds: ['a_d'] })
      );
    });

    it.each([
      ['loading', { isLoading: true, failed: false }],
      ['unreadable', { isLoading: false, failed: true }],
    ])(
      'while the ideas are %s: no checkboxes, the rest still shows',
      (_name, state) => {
        mockIdeas = state;
        open('new_claims');
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(screen.queryByRole('group')).toBeNull();
        expect(
          screen.getByRole('link', { name: 'Add claims' })
        ).toBeInTheDocument();
        expect(screen.getByTestId('start')).toBeInTheDocument();
      }
    );
  });
});
