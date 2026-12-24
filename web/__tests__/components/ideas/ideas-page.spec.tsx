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
import env from '@/lib/env';
import { IdeasPage } from '@/components/ideas/IdeasPage';
import { AdCard } from '@/components/ideas/AdCard';
import {
  ad,
  ANGLES,
  checksQuote,
  COMBINATIONS,
  generationCapabilities,
  ideasDetail,
  plannerCapabilities,
  product,
  qcState,
  reviewAd,
  reviewState,
} from './fixtures';

/**
 * The ad ideas page (ADR 0018, design §5.3, #196): ads grouped by claim, each
 * a draft that can be kept; the facts the AI read on the side, not checked
 * yet; images still being made, or that failed, in their own state.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({ asPath: '/w/acme/p/prod_home/ideas', query: {} }),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
const mockGateway = {
  getMarketingIdeas: jest.fn(),
  setMarketingAdKept: jest.fn(),
  getMarketingFirstBatch: jest.fn(),
  resumeMarketingFirstBatch: jest.fn(),
  getMarketingCapabilities: jest.fn(),
  getGenerationCapabilities: jest.fn(),
  getMarketingIdeasChecksQuote: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
  listMarketingClaimResults: jest.fn(),
  recordMarketingAdQc: jest.fn(),
  getMarketingIdeasReview: jest.fn(),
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
jest.mock('@/lib/domain-client/upload-deps', () => ({
  useBlobTransferClient: () => ({ downloadBlob: jest.fn() }),
}));
const mockRefreshProducts = jest.fn().mockResolvedValue(undefined);
jest.mock('@/hooks/products/useWorkspaceProducts', () => ({
  useWorkspaceProducts: () => ({ refresh: mockRefreshProducts }),
}));

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

async function renderPage(detail = ideasDetail(), item = product()) {
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
  const view = render(
    <Fresh>
      <IdeasPage product={item} />
    </Fresh>
  );
  await screen.findByRole('heading', { level: 2, name: /claims/ });
  return view;
}

const claim = (number: number) =>
  screen.getByRole('region', { name: new RegExp(`^Claim ${number}`) });

beforeEach(() => {
  jest.clearAllMocks();
  mockGateway.getMarketingCapabilities.mockResolvedValue(
    ok(plannerCapabilities())
  );
  mockGateway.getGenerationCapabilities.mockResolvedValue(
    ok(generationCapabilities())
  );
  mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(ok(checksQuote()));
});

describe('IdeasPage (#196)', () => {
  it('groups the ads by claim, each with its way of telling, a draft mark and a keep button', async () => {
    await renderPage();
    expect(
      screen.getByRole('heading', { level: 2, name: '3 claims, 4 ads' })
    ).toBeInTheDocument();
    expect(mockGateway.getMarketingIdeas).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      projectId: 'mp_secret',
    });

    const first = claim(1);
    expect(
      within(first).getByRole('heading', {
        level: 3,
        name: 'Plug in at night and forget about it',
      })
    ).toBeInTheDocument();
    expect(
      within(first).getByText('Way of telling: Bedtime story')
    ).toBeInTheDocument();
    expect(
      within(first).getByText('Way of telling: App demo')
    ).toBeInTheDocument();
    expect(within(first).getAllByText('Draft')).toHaveLength(2);
    expect(
      within(first).getByRole('img', { name: 'Plug in. Go to bed.' })
    ).toHaveAttribute('src', 'blob:image-av_1');
    expect(within(first).getByRole('button', { name: 'Kept' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(
      within(first).getByRole('button', { name: 'Keep this one' })
    ).toHaveAttribute('aria-pressed', 'false');

    // Why the claim is worth trying folds open; it is there to read.
    expect(
      within(first).getByText("Why it's worth trying")
    ).toBeInTheDocument();
    expect(
      within(first).getByText(
        'Owners charge at home overnight and want it to just work.'
      )
    ).toBeInTheDocument();

    // S13 (#201) adds the buttons S8 left out; step 2 takes the kept ads to a test (#256).
    expect(within(first).getAllByRole('button', { name: 'Edit' })).toHaveLength(
      2
    );
    expect(
      screen.getByRole('button', { name: 'Download images only' })
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('ideas-kept-bar')).getByRole('link', {
        name: 'Take to test',
      })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/take-to-test');
  });

  it('shows two claims when the ideas have only two, never six empty slots', async () => {
    const detail = ideasDetail({
      ads: [ad('av_1', 'c1'), ad('av_2', 'c2')],
      pending: [],
    });
    detail.ideas = {
      ...detail.ideas!,
      angles: ANGLES.slice(0, 2),
      combinations: COMBINATIONS.slice(0, 4),
    };
    await renderPage(detail);
    expect(
      screen.getByRole('heading', { level: 2, name: '2 claims, 2 ads' })
    ).toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: /^Claim \d/ })).toHaveLength(
      2
    );
    // The second claim's ads are not made yet: said so, not left blank.
    expect(within(claim(2)).getAllByText('Not made yet.')).toHaveLength(2);
  });

  it('marks an ad made without a product photo, and offers to add one (#233)', async () => {
    await renderPage();
    const second = claim(2);
    const cards = within(second).getAllByTestId('ad-card');
    expect(
      within(cards[0]).getByText('No product photo used')
    ).toBeInTheDocument();
    expect(within(cards[1]).queryByText('No product photo used')).toBeNull();
    expect(screen.getAllByText('No product photo used')).toHaveLength(1);
    expect(
      screen.getByText(
        'Some ads were made without a product photo. Add a product photo so the product in them looks more like the real thing.'
      )
    ).toBeInTheDocument();
    // Straight to adding a photo on the product's profile.
    expect(
      screen.getByRole('link', { name: 'Add a product photo' })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/profile#add-photo');
  });

  it('suggests no photo when every ad used one', async () => {
    await renderPage(ideasDetail({ ads: [ad('av_1', 'c1')], pending: [] }));
    expect(
      screen.getByRole('heading', { level: 2, name: '3 claims, 1 ad' })
    ).toBeInTheDocument();
    expect(screen.queryByText('No product photo used')).toBeNull();
    expect(
      screen.queryByRole('link', { name: 'Add a product photo' })
    ).toBeNull();
  });

  it('keeping an ad calls setMarketingAdKept and changes the count', async () => {
    const detail = ideasDetail();
    await renderPage(detail);
    expect(screen.getByTestId('ideas-kept-bar')).toHaveTextContent('1 kept');

    const kept = ideasDetail({
      ads: detail.ads.map((item) =>
        item.asset_version_id === 'av_2' ? { ...item, kept: true } : item
      ),
    });
    let answer: (value: unknown) => void = () => undefined;
    mockGateway.setMarketingAdKept.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    fireEvent.click(
      within(claim(1)).getByRole('button', { name: 'Keep this one' })
    );

    // The mark shows at once and the count follows.
    expect(screen.getByTestId('ideas-kept-bar')).toHaveTextContent('2 kept');
    // Sent once the keeps before it are answered (#285): none here.
    await waitFor(() =>
      expect(mockGateway.setMarketingAdKept).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        projectId: 'mp_secret',
        assetVersionId: 'av_2',
        body: { kept: true },
      })
    );
    await act(async () => answer(ok(kept)));
    expect(
      within(claim(1)).getAllByRole('button', { name: 'Kept' })
    ).toHaveLength(2);
    expect(screen.getByTestId('ideas-kept-bar')).toHaveTextContent('2 kept');
    await waitFor(() => expect(mockRefreshProducts).toHaveBeenCalled());

    // And back: dropping a kept ad.
    mockGateway.setMarketingAdKept.mockResolvedValue(ok(detail));
    fireEvent.click(
      within(claim(1)).getAllByRole('button', { name: 'Kept' })[1]
    );
    await waitFor(() =>
      expect(screen.getByTestId('ideas-kept-bar')).toHaveTextContent('1 kept')
    );
    expect(mockGateway.setMarketingAdKept).toHaveBeenLastCalledWith(
      expect.objectContaining({ assetVersionId: 'av_2', body: { kept: false } })
    );
  });

  it('puts the mark back and says why when keeping fails', async () => {
    await renderPage();
    mockGateway.setMarketingAdKept.mockResolvedValue({
      kind: 'problem',
      status: 404,
      problem: {
        type: 'about:blank',
        title: 'Not found',
        status: 404,
        detail: '',
        instance: '',
        code: 'ad_not_found',
        trace_id: 'trace-1',
        retryable: false,
        field_errors: [],
      },
      meta: {},
    });
    fireEvent.click(
      within(claim(1)).getByRole('button', { name: 'Keep this one' })
    );
    expect(
      await screen.findByText('This ad is no longer here. Refresh the page.')
    ).toBeInTheDocument();
    expect(screen.getByTestId('ideas-kept-bar')).toHaveTextContent('1 kept');
    expect(
      within(claim(1)).getByRole('button', { name: 'Keep this one' })
    ).toHaveAttribute('aria-pressed', 'false');
  });

  describe('two keeps clicked one right after the other', () => {
    type Detail = ReturnType<typeof ideasDetail>;
    const none = () =>
      ideasDetail({
        ads: ideasDetail().ads.map((item) => ({ ...item, kept: false })),
      });

    /**
     * A server that holds every keep it is sent until the test lets it take
     * one; taking a keep applies it and answers with every mark the server
     * holds at that moment, as `set_marketing_ad_kept` does. Overlapping
     * keeps can reach the server, and be answered, in either order.
     */
    function keepServer(start: Detail) {
      let held = start;
      const waiting: {
        id: string;
        kept: boolean;
        answer: (value: unknown) => void;
      }[] = [];
      mockGateway.setMarketingAdKept.mockImplementation(
        ({
          assetVersionId,
          body,
        }: {
          assetVersionId: string;
          body: { kept: boolean };
        }) =>
          new Promise((answer) => {
            waiting.push({ id: assetVersionId, kept: body.kept, answer });
          })
      );
      const next = async (newestFirst: boolean) => {
        await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
        return waiting.splice(newestFirst ? waiting.length - 1 : 0, 1)[0];
      };
      return {
        waiting: () => waiting.map((item) => item.id),
        /** Takes one waiting keep: the newest if several overlap. */
        async take({ newestFirst = true } = {}) {
          const mark = await next(newestFirst);
          held = {
            ...held,
            ads: held.ads.map((item) =>
              item.asset_version_id === mark.id
                ? { ...item, kept: mark.kept }
                : item
            ),
          };
          const answer = held;
          await act(async () => mark.answer(ok(answer)));
        },
        /** Refuses the oldest waiting keep: the ad is gone. */
        async refuse() {
          const mark = await next(false);
          await act(async () =>
            mark.answer({
              kind: 'problem',
              status: 404,
              problem: {
                type: 'about:blank',
                title: 'Not found',
                status: 404,
                detail: '',
                instance: '',
                code: 'ad_not_found',
                trace_id: 'trace-2',
                retryable: false,
                field_errors: [],
              },
              meta: {},
            })
          );
        },
      };
    }

    const keepFirstOf = (number: number) =>
      fireEvent.click(
        within(claim(number)).getAllByRole('button', {
          name: 'Keep this one',
        })[0]
      );

    it('shows both marks at once and keeps both once the server has answered, whichever it took first', async () => {
      await renderPage(none());
      const server = keepServer(none());
      const bar = screen.getByTestId('ideas-kept-bar');

      keepFirstOf(1);
      keepFirstOf(2);

      // The second click must not hide the first ad's mark while both wait.
      expect(bar).toHaveTextContent('2 kept');
      expect(
        within(claim(1)).getAllByRole('button', { name: 'Kept' })
      ).toHaveLength(1);
      expect(
        within(claim(2)).getAllByRole('button', { name: 'Kept' })
      ).toHaveLength(1);

      // The server takes the newest waiting keep first each time.
      await server.take();
      await server.take();
      expect(server.waiting()).toEqual([]);

      // What the page settles on is what the server holds: both kept.
      await waitFor(() => expect(bar).toHaveTextContent('2 kept'));
      expect(
        within(claim(1)).getAllByRole('button', { name: 'Kept' })
      ).toHaveLength(1);
      expect(
        within(claim(2)).getAllByRole('button', { name: 'Kept' })
      ).toHaveLength(1);
      expect(
        mockGateway.setMarketingAdKept.mock.calls.map(
          ([call]) => call.assetVersionId
        )
      ).toEqual(['av_1', 'av_3']);
    });

    it('sends the second keep once the first is answered, so each answer holds every earlier mark', async () => {
      await renderPage(none());
      const server = keepServer(none());

      keepFirstOf(1);
      keepFirstOf(2);
      await waitFor(() => expect(server.waiting()).toEqual(['av_1']));

      await server.take();
      await waitFor(() => expect(server.waiting()).toEqual(['av_3']));
      await server.take();
      expect(screen.getByTestId('ideas-kept-bar')).toHaveTextContent('2 kept');
    });

    it('a refused second keep says why and does not take back the first one', async () => {
      await renderPage(none());
      const server = keepServer(none());
      const bar = screen.getByTestId('ideas-kept-bar');

      keepFirstOf(1);
      keepFirstOf(2);
      await server.take({ newestFirst: false });
      await server.refuse();

      expect(
        await screen.findByText('This ad is no longer here. Refresh the page.')
      ).toBeInTheDocument();
      await waitFor(() => expect(bar).toHaveTextContent('1 kept'));
      expect(
        within(claim(1)).getAllByRole('button', { name: 'Kept' })
      ).toHaveLength(1);
      expect(
        within(claim(2)).queryAllByRole('button', { name: 'Kept' })
      ).toHaveLength(0);
    });
  });

  it('shows a placeholder for an image being made and a retry entry for a failed one', async () => {
    // While the first batch is still making its ads, it makes this one too:
    // trying again from here waits for it (#195, #201).
    await renderPage(
      ideasDetail({
        first_batch: {
          id: 'mfb_1',
          state: 'generating',
          needs_attention: false,
          reason: null,
        },
      })
    );
    const third = claim(3);
    const [making, failed] = within(third).getAllByTestId('ad-card');
    expect(within(making).getByRole('status')).toHaveTextContent(
      'Making this ad…'
    );
    expect(within(making).queryByRole('img')).toBeNull();
    expect(within(making).queryByRole('button', { name: /keep/i })).toBeNull();

    expect(
      within(failed).getByText("This one didn't come out.")
    ).toBeInTheDocument();
    const retry = within(failed).getByRole('button', { name: 'Try again' });
    // Only a first batch's images are tried again from here (#193, #195);
    // while it still makes its others, the entry says when it can (#204).
    expect(retry).toBeDisabled();
    expect(retry).toHaveAccessibleDescription(
      'The first batch is still making or checking its other images; you can retry here once it is done.'
    );
    expect(
      screen.getByText(
        '1 more ad is being made. It appears here when it is ready.'
      )
    ).toBeInTheDocument();
  });

  it("tries the first batch's failed ads again, the extra cost on the button (#195)", async () => {
    const stopped = {
      id: 'mfb_1',
      state: 'needs_attention' as const,
      needs_attention: true,
      reason: 'step_failed' as const,
    };
    mockGateway.getMarketingFirstBatch.mockResolvedValue(
      ok({
        id: 'mfb_1',
        state: 'needs_attention',
        attention: {
          reason: 'step_failed',
          step: 'images',
          combination_ids: ['c6'],
          resumable: true,
        },
        resume: {
          maximum_cost: '0.95',
          additional_cost: '0.04',
          currency: 'USD',
          quote_hash: 'rq_1',
          requires: [],
        },
        confirmed_max_cost: '0.91',
      })
    );
    mockGateway.resumeMarketingFirstBatch.mockResolvedValue(
      ok({ id: 'mfb_1', state: 'generating', attention: null, resume: null })
    );
    await renderPage(ideasDetail({ first_batch: stopped }));

    expect(
      screen.getByRole('link', { name: 'See what to do' })
    ).toHaveAttribute('href', '/w/acme/start/mfb_1');
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    const retry = await within(failed).findByRole('button', {
      name: 'Try again · up to $0.04 more',
    });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(mockGateway.resumeMarketingFirstBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceSlug: 'acme',
          firstBatchId: 'mfb_1',
          actionInstanceId: expect.any(String),
          body: { quote_hash: 'rq_1' },
        })
      )
    );
    // The page and the product list ask again, so the new attempt shows.
    await waitFor(() =>
      expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(2)
    );
    expect(mockRefreshProducts).toHaveBeenCalled();
  });

  it('says nothing about the first batch once its ads are made and being checked (S9, #197)', async () => {
    await renderPage(
      ideasDetail({
        first_batch: {
          id: 'mfb_1',
          state: 'checking',
          needs_attention: false,
          reason: null,
        },
      })
    );
    expect(screen.queryByTestId('ideas-first-batch')).toBeNull();
    expect(
      screen.queryByText('The first ads are still being made.')
    ).toBeNull();
  });

  it('points back to the progress while the first batch is still running (#195)', async () => {
    await renderPage(
      ideasDetail({
        first_batch: {
          id: 'mfb_1',
          state: 'generating',
          needs_attention: false,
          reason: null,
        },
      })
    );
    expect(
      screen.getByText('The first ads are still being made.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See progress' })).toHaveAttribute(
      'href',
      '/w/acme/start/mfb_1'
    );
    expect(mockGateway.getMarketingFirstBatch).not.toHaveBeenCalled();
  });

  it('asks again while images are being made, and stops when they are done', async () => {
    jest.useFakeTimers();
    try {
      const done = ideasDetail({
        ads: [...ideasDetail().ads, ad('av_5', 'c5')],
        pending: [{ combination_id: 'c6', state: 'failed' }],
      });
      mockGateway.getMarketingIdeas
        .mockResolvedValueOnce(ok(ideasDetail()))
        .mockResolvedValue(ok(done));
      render(
        <Fresh>
          <IdeasPage product={product()} />
        </Fresh>
      );
      await act(async () => {
        await Promise.resolve();
      });
      await screen.findByRole('heading', { level: 2, name: '3 claims, 4 ads' });
      await act(async () => {
        jest.advanceTimersByTime(3_500);
      });
      await screen.findByRole('heading', { level: 2, name: '3 claims, 5 ads' });
      const calls = mockGateway.getMarketingIdeas.mock.calls.length;
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });
      expect(mockGateway.getMarketingIdeas.mock.calls.length).toBe(calls);
    } finally {
      jest.useRealTimers();
    }
  });

  it('says an image with an unknown outcome needs checking and links to its record, never that it is being made (#377)', async () => {
    jest.useFakeTimers();
    try {
      mockGateway.getMarketingIdeas.mockResolvedValue(
        ok(
          ideasDetail({
            pending: [
              {
                combination_id: 'c5',
                state: 'uncertain',
                run_id: 'gr 9',
                provider: 'mage',
              },
            ],
          })
        )
      );
      render(
        <Fresh>
          <IdeasPage product={product()} />
        </Fresh>
      );
      await act(async () => {
        await Promise.resolve();
      });
      await screen.findByRole('heading', { level: 2, name: /claims/ });
      const [card] = within(claim(3)).getAllByTestId('ad-card');
      expect(within(card).queryByRole('status')).toBeNull();
      expect(
        within(card).getByText('Not known whether this one was made.')
      ).toBeInTheDocument();
      // The supplier it was sent to is named, as on the first batch's page.
      expect(within(card).getByTestId('ad-uncertain-why')).toHaveTextContent(
        'the usage records of Mage can tell'
      );
      expect(
        within(card).getByRole('link', { name: 'Check it' })
      ).toHaveAttribute('href', '/w/acme/generate/runs/gr%209');
      expect(within(card).queryByRole('button')).toBeNull();
      expect(screen.queryByText(/being made/)).toBeNull();
      // Nothing changes by itself: the page does not keep asking.
      const calls = mockGateway.getMarketingIdeas.mock.calls.length;
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });
      expect(mockGateway.getMarketingIdeas.mock.calls.length).toBe(calls);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the bottom-bar button unusable while nothing is kept', async () => {
    const none = ideasDetail({
      ads: ideasDetail().ads.map((item) => ({ ...item, kept: false })),
    });
    await renderPage(none);
    const bar = screen.getByTestId('ideas-kept-bar');
    expect(bar).toHaveTextContent('0 kept');
    expect(
      within(bar).getByRole('button', { name: 'Download images only' })
    ).toBeDisabled();
    expect(
      within(bar).getByRole('button', { name: 'Take to test' })
    ).toBeDisabled();
    expect(
      within(bar).queryByRole('link', { name: 'Take to test' })
    ).toBeNull();

    mockGateway.setMarketingAdKept.mockResolvedValue(
      ok(
        ideasDetail({
          ads: none.ads.map((item, i) =>
            i === 0 ? { ...item, kept: true } : item
          ),
        })
      )
    );
    fireEvent.click(
      within(claim(1)).getAllByRole('button', { name: 'Keep this one' })[0]
    );
    const button = within(bar).getByRole('button', {
      name: 'Download images only',
    });
    await waitFor(() => expect(button).toBeEnabled());
    expect(bar).toHaveTextContent('1 kept');
    expect(
      within(bar).getByRole('link', { name: 'Take to test' })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/take-to-test');

    // It leads to the check before downloading (#201), not to a placeholder.
    fireEvent.click(button);
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Check once before downloading',
      })
    ).toBeInTheDocument();
    expect(screen.queryByText(/aren't open yet/)).toBeNull();
  });

  it('opens on the check before downloading when "take to test" sends the user there (#256)', async () => {
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(ideasDetail()));
    render(
      <Fresh>
        <IdeasPage product={product()} startWithCheck />
      </Fresh>
    );
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Check once before downloading',
      })
    ).toBeInTheDocument();
  });

  it('?check=1 opens the ideas while the switch is on', async () => {
    env.testLadderEnabled = true;
    env.passIsCheckEnabled = true;
    try {
      const detail = ideasDetail();
      mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
      mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
      mockGateway.listMarketingClaimResults.mockResolvedValue(
        ok({ claims: [] })
      );
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        ok(
          reviewState(detail.ads.map((item) => reviewAd(item.asset_version_id)))
        )
      );
      render(
        <Fresh>
          <IdeasPage product={product()} startWithCheck />
        </Fresh>
      );
      expect(await screen.findByTestId('ideas-qc-bar')).toBeInTheDocument();
      expect(screen.getAllByTestId('ad-card').length).toBeGreaterThan(0);
      expect(screen.queryByTestId('check-sheet')).toBeNull();
      expect(
        screen.queryByRole('heading', { name: 'Check once before downloading' })
      ).toBeNull();
    } finally {
      env.testLadderEnabled = false;
      env.passIsCheckEnabled = false;
    }
  });

  it('shows the facts the AI read on the side, each not checked yet until it is', async () => {
    await renderPage();
    const panel = screen.getByRole('complementary', {
      name: 'What the AI read about the product',
    });
    const facts = within(panel).getAllByRole('listitem');
    expect(facts.map((fact) => fact.textContent)).toEqual([
      expect.stringContaining('Schedule charging in the Acme Charge app'),
      expect.stringContaining('IP55-rated enclosure'),
      expect.stringContaining('Load balancing with the home'),
    ]);
    expect(within(facts[0]).getByText('Not checked yet')).toBeInTheDocument();
    expect(within(facts[1]).getByText('Not checked yet')).toBeInTheDocument();
    expect(within(facts[2]).getByText('Checked')).toBeInTheDocument();
    expect(
      within(facts[0]).getByText(/Schedule charging from the Acme Charge app\./)
    ).toBeInTheDocument();
  });

  it('shows no competitor line without a scan, and one per claim with a scan', async () => {
    const { unmount } = await renderPage();
    expect(screen.queryByText(/competitor/i)).toBeNull();
    unmount();

    const scanned = ideasDetail();
    scanned.ideas = {
      ...scanned.ideas!,
      competitor_snapshot_id: 'snap_secret',
      angles: ANGLES.map((angle) =>
        angle.id === 'a2' ? { ...angle, competitor_overlap: ['obs_1'] } : angle
      ),
    };
    await renderPage(scanned);
    expect(
      within(claim(1)).getByText('No competitor in your scan says this yet')
    ).toBeInTheDocument();
    expect(
      within(claim(2)).getByText('Competitors in your scan say this too')
    ).toBeInTheDocument();
  });

  it('never shows an internal id', async () => {
    const { container } = await renderPage();
    const text = container.textContent ?? '';
    for (const id of [
      'mp_secret',
      'av_1',
      'c1',
      'a1',
      'e1',
      'f1',
      'pc_secret',
      'op_secret',
      'prod_home',
    ])
      expect(text).not.toContain(id);
  });

  it('says so when the product has no ad ideas yet', () => {
    render(
      <Fresh>
        <IdeasPage product={product(null)} />
      </Fresh>
    );
    expect(
      screen.getByText('This product has no ad ideas yet.')
    ).toBeInTheDocument();
    expect(mockGateway.getMarketingIdeas).not.toHaveBeenCalled();
  });

  it('gives a product with no ad ideas a way on: the start page, and what that does (#425)', () => {
    env.adsFirstEnabled = true;
    try {
      render(
        <Fresh>
          <IdeasPage product={product(null)} />
        </Fresh>
      );
      expect(
        screen.getByRole('link', { name: 'Paste its link to make ads' })
      ).toHaveAttribute('href', '/w/acme/start');
      expect(
        screen.getByText(/That makes a new product; this one stays as it is\./)
      ).toBeInTheDocument();
    } finally {
      env.adsFirstEnabled = false;
    }
  });

  it('says the ideas are still being prepared before there are any', async () => {
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok(
        ideasDetail({
          state: 'understanding_draft',
          ideas: null,
          ads: [],
          pending: [],
        })
      )
    );
    render(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    expect(
      await screen.findByText(
        'The ad ideas are still being prepared. They appear here when they are ready.'
      )
    ).toBeInTheDocument();
    // The facts already read show beside it.
    expect(
      screen.getByRole('complementary', {
        name: 'What the AI read about the product',
      })
    ).toBeInTheDocument();
  });

  it('before there are ideas, a stopped first batch says it waits for the user, not that ideas are coming (#195)', async () => {
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok(
        ideasDetail({
          state: 'understanding_draft',
          ideas: null,
          ads: [],
          pending: [],
          first_batch: {
            id: 'mfb_1',
            state: 'needs_attention',
            needs_attention: true,
            reason: 'too_few_claims',
          },
        })
      )
    );
    render(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    expect(
      await screen.findByText(
        'Making the first ads stopped and is waiting for you.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'See what to do' })
    ).toHaveAttribute('href', '/w/acme/start/mfb_1');
    expect(
      screen.queryByText(
        'The ad ideas are still being prepared. They appear here when they are ready.'
      )
    ).toBeNull();
    // Not a failed images stop: the batch itself is not read here.
    expect(mockGateway.getMarketingFirstBatch).not.toHaveBeenCalled();
  });

  it('offers to try again when the ideas could not be loaded', async () => {
    mockGateway.getMarketingIdeas.mockResolvedValueOnce({
      kind: 'problem',
      status: 503,
      problem: {
        type: 'about:blank',
        title: 'Unavailable',
        status: 503,
        detail: '',
        instance: '',
        code: 'domain_unavailable',
        trace_id: 'trace-1',
        retryable: true,
        field_errors: [],
      },
      meta: {},
    });
    render(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    expect(
      await screen.findByText("Couldn't load the ad ideas.")
    ).toBeInTheDocument();
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(ideasDetail()));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: '3 claims, 4 ads' })
    ).toBeInTheDocument();
  });
});

describe('IdeasPage: trying a failed image again (#204)', () => {
  it('says the retry is running on the card, and the button cannot be pressed again', async () => {
    mockGateway.getMarketingFirstBatch.mockResolvedValue(
      ok({
        id: 'mfb_1',
        state: 'needs_attention',
        attention: {
          reason: 'step_failed',
          step: 'images',
          combination_ids: ['c6'],
          resumable: true,
        },
        resume: {
          maximum_cost: '0.95',
          additional_cost: '0.04',
          currency: 'USD',
          quote_hash: 'rq_1',
          requires: [],
        },
        confirmed_max_cost: '0.91',
      })
    );
    let answered: (value: unknown) => void = () => undefined;
    mockGateway.resumeMarketingFirstBatch.mockReturnValue(
      new Promise((done) => (answered = done))
    );
    await renderPage(
      ideasDetail({
        first_batch: {
          id: 'mfb_1',
          state: 'needs_attention',
          needs_attention: true,
          reason: 'step_failed',
        },
      })
    );
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    fireEvent.click(
      await within(failed).findByRole('button', {
        name: 'Try again · up to $0.04 more',
      })
    );
    const busy = await within(failed).findByRole('button', {
      name: 'Retrying…',
    });
    expect(busy).toBeDisabled();
    answered(
      ok({ id: 'mfb_1', state: 'generating', attention: null, resume: null })
    );
    await waitFor(() =>
      expect(mockGateway.resumeMarketingFirstBatch).toHaveBeenCalledTimes(1)
    );
  });

  it('a batch stopped for another reason says to sort that out first', async () => {
    await renderPage(
      ideasDetail({
        first_batch: {
          id: 'mfb_1',
          state: 'needs_attention',
          needs_attention: true,
          reason: 'uncertain',
        },
      })
    );
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    expect(
      within(failed).getByRole('button', { name: 'Try again' })
    ).toHaveAccessibleDescription(
      'The first batch stopped. Sort out why on its progress page first; then you can retry here.'
    );
  });
});

describe('AdCard (#196)', () => {
  it('runs the retry a later slice hands it', () => {
    const onRetry = jest.fn();
    render(
      <AdCard
        slot={{
          kind: 'failed',
          key: 'c6',
          headline: null,
          telling: null,
          reason: null,
        }}
        onRetry={onRetry}
      />
    );
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('IdeasPage: the quality check, switch on (test ladder)', () => {
  const problem = (code: string, status = 409) => ({
    kind: 'problem' as const,
    status,
    problem: {
      type: 'about:blank',
      title: 'Refused',
      status,
      detail: '',
      instance: '',
      code,
      trace_id: 'trace-1',
      retryable: false,
      field_errors: [],
    },
    meta: {},
  });
  const bar = () => screen.getByTestId('ideas-qc-bar');

  async function renderQc(
    detail = ideasDetail(),
    marks: Parameters<typeof qcState>[1] = {}
  ) {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(detail, marks))
    );
    const view = await renderPage(detail);
    await waitFor(() =>
      expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalled()
    );
    await waitFor(() =>
      expect(within(bar()).queryByText('Loading your reviews…')).toBeNull()
    );
    return view;
  }

  beforeEach(() => {
    env.testLadderEnabled = true;
  });
  afterEach(() => {
    env.testLadderEnabled = false;
  });

  it('shows Pass and Reject on each picture instead of Keep, and no take-to-test link until one passes', async () => {
    await renderQc();
    expect(screen.queryByRole('button', { name: 'Keep this one' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Kept' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Pass' })).toHaveLength(4);
    expect(screen.getAllByRole('button', { name: 'Reject' })).toHaveLength(4);
    expect(screen.queryByTestId('ideas-kept-bar')).toBeNull();
    // Nothing passed: the same words, but a button that cannot be used.
    const take = within(bar()).getByTestId('ideas-take-to-test');
    expect(take.tagName).toBe('BUTTON');
    expect(take).toBeDisabled();
    expect(take).toHaveTextContent('Take to test');
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      projectId: 'mp_secret',
    });
  });

  it('passing sends a passed mark and the bar and the button follow at once', async () => {
    const detail = ideasDetail();
    await renderQc(detail);
    expect(bar()).toHaveTextContent(
      'Review each image: only the ones you pass go on to the check before downloading, the download and a test.'
    );
    expect(
      within(bar()).getByRole('button', { name: 'Download images only' })
    ).toBeDisabled();

    let answer: (value: unknown) => void = () => undefined;
    mockGateway.recordMarketingAdQc.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    fireEvent.click(
      within(claim(1)).getAllByRole('button', { name: 'Pass' })[0]
    );
    expect(bar()).toHaveTextContent('1 passed review, comparing 1 claim');
    expect(bar()).toHaveTextContent('3 not reviewed yet');
    const passed = within(claim(1)).getByRole('button', { name: 'Passed' });
    expect(passed).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() =>
      expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        projectId: 'mp_secret',
        assetVersionId: 'av_1',
        body: { decision: 'passed', reasons: [], note: '' },
      })
    );
    await act(async () =>
      answer(ok(qcState(detail, { av_1: { state: 'passed' } })))
    );
    expect(bar()).toHaveTextContent('1 passed review, comparing 1 claim');
    expect(
      within(bar()).getByRole('button', { name: 'Download images only' })
    ).toBeEnabled();
  });

  it('counts passed pictures and the claims they stand for, and the ones not looked at', async () => {
    await renderQc(ideasDetail(), {
      av_1: { state: 'passed' },
      av_2: { state: 'passed' },
      av_3: { state: 'passed' },
    });
    await waitFor(() =>
      expect(bar()).toHaveTextContent('3 passed review, comparing 2 claims')
    );
    expect(bar()).toHaveTextContent('1 not reviewed yet');
    // A passed picture's Pass button records nothing new.
    const passedButton = within(claim(1)).getAllByRole('button', {
      name: 'Passed',
    })[0];
    expect(passedButton).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(passedButton);
    expect(mockGateway.recordMarketingAdQc).not.toHaveBeenCalled();
  });

  it('says Rejected and lists the reasons under a rejected picture', async () => {
    await renderQc(ideasDetail(), {
      av_2: { state: 'rejected', reasons: ['text_wrong', 'unusable'] },
    });
    const rejected = await within(claim(1)).findByRole('button', {
      name: 'Rejected',
    });
    expect(rejected).toBeEnabled();
    expect(
      within(claim(1)).getByText(
        "The text on the image is wrong or doesn't match the copy, Clearly unusable (ugly, broken or unclear)"
      )
    ).toBeInTheDocument();
    expect(bar()).toHaveTextContent('3 not reviewed yet');
  });

  it('cannot pass a picture the automatic check stopped, and says why', async () => {
    const detail = ideasDetail({
      ads: ideasDetail().ads.map((item) =>
        item.asset_version_id === 'av_2'
          ? { ...item, status: 'needs_redo' as const }
          : item
      ),
    });
    await renderQc(detail);
    const second = within(claim(1)).getAllByRole('button', { name: 'Pass' })[1];
    expect(second).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(second);
    expect(mockGateway.recordMarketingAdQc).not.toHaveBeenCalled();
    const why = within(claim(1)).getByText(
      'The automatic check stopped this one; redo it before you pass it.'
    );
    expect(second.getAttribute('aria-describedby')).toBe(why.id);
    expect(
      within(claim(1)).getAllByRole('button', { name: 'Pass' })[0]
    ).toBeEnabled();
    // Reject is still open to it.
    expect(
      within(claim(1)).getAllByRole('button', { name: 'Reject' })[1]
    ).toBeEnabled();
  });

  it('puts the mark back and says why when the server refuses', async () => {
    await renderQc();
    mockGateway.recordMarketingAdQc.mockResolvedValue(
      problem('ad_not_found', 404)
    );
    fireEvent.click(
      within(claim(1)).getAllByRole('button', { name: 'Pass' })[0]
    );
    expect(
      await screen.findByText('This ad is no longer here. Refresh the page.')
    ).toBeInTheDocument();
    expect(bar()).toHaveTextContent('Review each image');
    expect(
      within(claim(1)).queryByRole('button', { name: 'Passed' })
    ).toBeNull();

    mockGateway.recordMarketingAdQc.mockResolvedValue(problem('ad_needs_redo'));
    fireEvent.click(
      within(claim(1)).getAllByRole('button', { name: 'Pass' })[0]
    );
    expect(
      await screen.findByText(/This ad needs remaking/)
    ).toBeInTheDocument();
  });

  it('says it could not confirm when the answer is lost, and that it was not saved otherwise', async () => {
    await renderQc();
    mockGateway.recordMarketingAdQc.mockResolvedValue({
      kind: 'uncertain',
      status: 0,
      meta: {},
    });
    fireEvent.click(
      within(claim(1)).getAllByRole('button', { name: 'Pass' })[0]
    );
    expect(
      await screen.findByText("We couldn't confirm this review. Click again.")
    ).toBeInTheDocument();
    expect(
      within(claim(1)).queryByRole('button', { name: 'Passed' })
    ).toBeNull();
  });

  it('opens the reject screen and goes back to the ideas', async () => {
    await renderQc();
    fireEvent.click(
      within(claim(1)).getAllByRole('button', { name: 'Reject' })[1]
    );
    const back = await screen.findByRole('button', {
      name: '← Back to the ad ideas',
    });
    expect(screen.queryByTestId('ideas-qc-bar')).toBeNull();
    fireEvent.click(back);
    expect(
      await screen.findByRole('heading', { level: 2, name: /claims/ })
    ).toBeInTheDocument();
  });
});

describe('IdeasPage: the quality check, details (test ladder)', () => {
  const bar = () => screen.getByTestId('ideas-qc-bar');
  const refusal = (code: string, status = 404) => ({
    kind: 'problem' as const,
    status,
    problem: {
      type: 'about:blank',
      title: 'Refused',
      status,
      detail: '',
      instance: '',
      code,
      trace_id: 'trace-1',
      retryable: false,
      field_errors: [],
    },
    meta: {},
  });

  beforeEach(() => {
    env.testLadderEnabled = true;
  });
  afterEach(() => {
    env.testLadderEnabled = false;
  });

  async function renderLoaded(
    detail = ideasDetail(),
    marks: Parameters<typeof qcState>[1] = {}
  ) {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(detail, marks))
    );
    await renderPage(detail);
    await waitFor(() =>
      expect(within(bar()).queryByText('Loading your reviews…')).toBeNull()
    );
  }

  it('speaks of passing and reviewing, never of keeping', async () => {
    const detail = ideasDetail();
    detail.ads = [...detail.ads, ad('av_9', 'c_gone')];
    await renderLoaded(detail);
    expect(
      screen.getByText(
        'Review each image: pass it or reject it. Only the ones you pass go on to the check before downloading.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Keep the ones you want/)).toBeNull();
    const earlier = screen.getByRole('region', {
      name: 'Ads from earlier ideas',
    });
    expect(earlier).toHaveTextContent(
      "Their claim was deleted or redrafted, so these images can't be downloaded."
    );
    expect(earlier).not.toHaveTextContent('keeping');
  });

  it('does not make Reject a toggle, and leaves a passed Pass reachable by keyboard', async () => {
    await renderLoaded(ideasDetail(), {
      av_1: { state: 'passed' },
      av_2: { state: 'rejected', reasons: ['unusable'] },
    });
    const rejected = within(claim(1)).getByRole('button', { name: 'Rejected' });
    expect(rejected).not.toHaveAttribute('aria-pressed');
    expect(
      within(claim(1)).getAllByRole('button', { name: 'Reject' })[0]
    ).not.toHaveAttribute('aria-pressed');
    const passed = within(claim(1)).getByRole('button', { name: 'Passed' });
    expect(passed).not.toBeDisabled();
    expect(passed).toHaveAttribute('aria-disabled', 'true');
    passed.focus();
    expect(passed).toHaveFocus();
  });

  it('links to the take-to-test page once a picture passed', async () => {
    const detail = ideasDetail();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(detail, { av_1: { state: 'passed' } }))
    );
    await renderPage(detail);
    await waitFor(() =>
      expect(bar()).toHaveTextContent('1 passed review, comparing 1 claim')
    );
    const take = within(bar()).getByTestId('ideas-take-to-test');
    expect(take.tagName).toBe('A');
    expect(take).toHaveAttribute('href', '/w/acme/p/prod_home/take-to-test');
    expect(take).toHaveTextContent('Take to test');
  });

  it('keeps take-to-test unusable while the marks are read or cannot be read', async () => {
    mockGateway.listMarketingIdeasQc.mockReturnValue(new Promise(() => {}));
    const loading = await renderPage();
    expect(within(bar()).getByTestId('ideas-take-to-test')).toBeDisabled();
    loading.unmount();

    mockGateway.listMarketingIdeasQc.mockReset();
    mockGateway.listMarketingIdeasQc.mockResolvedValueOnce(
      refusal('workspace_unavailable', 503)
    );
    await renderPage();
    await within(bar()).findByRole('alert');
    const take = within(bar()).getByTestId('ideas-take-to-test');
    expect(take.tagName).toBe('BUTTON');
    expect(take).toBeDisabled();
  });

  it('shows no counts and waits to pass or reject while the first read is on its way', async () => {
    mockGateway.listMarketingIdeasQc.mockReturnValue(new Promise(() => {}));
    await renderPage();
    expect(bar()).toHaveTextContent('Loading your reviews…');
    expect(bar()).not.toHaveTextContent('Review each image');
    expect(bar()).not.toHaveTextContent('not reviewed yet');
    expect(
      within(bar()).getByRole('button', { name: 'Download images only' })
    ).toBeDisabled();
    for (const button of screen.getAllByRole('button', { name: 'Pass' }))
      expect(button).toBeDisabled();
    for (const button of screen.getAllByRole('button', { name: 'Reject' }))
      expect(button).toBeDisabled();
  });

  it('says so when the marks cannot be read, with a retry that reads again', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValueOnce(
      refusal('workspace_unavailable', 503)
    );
    await renderPage();
    const alert = await within(bar()).findByRole('alert');
    expect(alert).toHaveTextContent(
      "We couldn't load which images you've reviewed."
    );
    expect(bar()).not.toHaveTextContent('Review each image');
    expect(
      within(bar()).getByRole('button', { name: 'Download images only' })
    ).toBeDisabled();
    for (const button of screen.getAllByRole('button', { name: 'Pass' }))
      expect(button).toBeDisabled();
    for (const button of screen.getAllByRole('button', { name: 'Reject' }))
      expect(button).toBeDisabled();

    const detail = ideasDetail();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(detail, { av_1: { state: 'passed' } }))
    );
    fireEvent.click(within(bar()).getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(bar()).toHaveTextContent('1 passed review, comparing 1 claim')
    );
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(2);
    expect(within(bar()).queryByRole('alert')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Reject' })[1]).toBeEnabled();
  });

  it('says why a refused retry of the failed first-batch images was refused', async () => {
    mockGateway.getMarketingFirstBatch.mockResolvedValue(
      ok({
        id: 'mfb_1',
        state: 'needs_attention',
        attention: {
          reason: 'step_failed',
          step: 'images',
          combination_ids: ['c6'],
          resumable: true,
        },
        resume: {
          maximum_cost: '0.95',
          additional_cost: '0.04',
          currency: 'USD',
          quote_hash: 'rq_1',
          requires: [],
        },
        confirmed_max_cost: '0.91',
      })
    );
    mockGateway.resumeMarketingFirstBatch.mockResolvedValue({
      kind: 'uncertain',
      status: 0,
      meta: {},
    });
    const stopped = {
      id: 'mfb_1',
      state: 'needs_attention' as const,
      needs_attention: true,
      reason: 'step_failed' as const,
    };
    const detail = ideasDetail({ first_batch: stopped });
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    await renderPage(detail);
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    fireEvent.click(
      await within(failed).findByRole('button', {
        name: 'Try again · up to $0.04 more',
      })
    );
    expect(
      await within(bar()).findByText(
        "Couldn't confirm whether that went through. Refresh the page to check."
      )
    ).toBeInTheDocument();
  });

  it('puts the focus back on the Reject button of the picture it came from', async () => {
    await renderLoaded();
    const target = within(claim(1)).getAllByRole('button', {
      name: 'Reject',
    })[1];
    fireEvent.click(target);
    fireEvent.click(
      await screen.findByRole('button', { name: '← Back to the ad ideas' })
    );
    await waitFor(() =>
      expect(
        within(claim(1)).getAllByRole('button', { name: 'Reject' })[1]
      ).toHaveFocus()
    );
  });

  it('forgets an old mark problem when the check before downloading opens', async () => {
    const detail = ideasDetail();
    await renderLoaded(detail, { av_1: { state: 'passed' } });
    mockGateway.recordMarketingAdQc.mockResolvedValue(refusal('ad_not_found'));
    fireEvent.click(
      within(claim(1)).getAllByRole('button', { name: 'Pass' })[0]
    );
    expect(
      await within(bar()).findByText(
        'This ad is no longer here. Refresh the page.'
      )
    ).toBeInTheDocument();
    fireEvent.click(
      within(bar()).getByRole('button', { name: 'Download images only' })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: '← Back to the ad ideas' })
    );
    await screen.findByTestId('ideas-qc-bar');
    expect(
      screen.queryByText('This ad is no longer here. Refresh the page.')
    ).toBeNull();
  });
});

describe('IdeasPage: switch off', () => {
  it('never asks for or records a quality mark', async () => {
    await renderPage();
    fireEvent.click(
      within(claim(1)).getByRole('button', { name: 'Keep this one' })
    );
    expect(screen.getByTestId('ideas-kept-bar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pass' })).toBeNull();
    expect(mockGateway.listMarketingIdeasQc).not.toHaveBeenCalled();
    expect(mockGateway.recordMarketingAdQc).not.toHaveBeenCalled();
    expect(mockGateway.getMarketingIdeasReview).not.toHaveBeenCalled();
  });
});

describe('IdeasPage: passing is checking, switch on (#382)', () => {
  beforeEach(() => {
    env.testLadderEnabled = true;
    env.passIsCheckEnabled = true;
  });
  afterEach(() => {
    env.testLadderEnabled = false;
    env.passIsCheckEnabled = false;
  });

  async function renderReviewed(detail = ideasDetail()) {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(
        reviewState(
          detail.ads.map((item) =>
            reviewAd(item.asset_version_id, {
              blocked_by: 'check_missing',
              check_id: null,
            })
          )
        )
      )
    );
    await renderPage(detail);
    await waitFor(() =>
      expect(
        screen.getAllByText(
          'Not checked yet. It can pass once it has been checked'
        )
      ).toHaveLength(4)
    );
  }

  it('shows the notice once, above the cards', async () => {
    await renderReviewed();
    const notice = screen.getByText(
      'Passing an ad means what it says is true and the product looks right. The facts it uses are marked as checked.'
    );
    const [first] = screen.getAllByTestId('ad-card');
    expect(
      notice.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // In place of the line that speaks of a check before downloading (U19).
    expect(screen.queryByText(/^Review each image: pass it or/)).toBeNull();
  });

  it('still checks every unchecked ad at once, and says one at a time is possible (U20)', async () => {
    await renderReviewed();
    expect(
      screen.getByText(
        "Some images haven't been checked, and can't pass until they are. Check them all at once, or one by one on their cards."
      )
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Check 2 ads · up to $0.04' })
    ).toBeEnabled();
    expect(screen.queryByText(/New images are checked only/)).toBeNull();
    expect(
      screen.getAllByRole('button', { name: 'Check · up to $0.02' })
    ).toHaveLength(4);
  });

  const panel = () =>
    within(
      screen.getByRole('complementary', {
        name: 'What the AI read about the product',
      })
    );
  const factsOf = () =>
    panel()
      .getAllByRole('listitem')
      .map((fact) => fact.textContent);
  const TICKED = 'Checked when you passed an ad';
  const NOTE =
    'A fact is marked as checked when you pass an ad that uses it. Leave the others alone.';

  it('asks nobody to check the facts beside the ads (U27, U28)', async () => {
    await renderReviewed();
    expect(panel().queryByText(/not checked yet/i)).toBeNull();
    expect(panel().queryByText('Checked')).toBeNull();
    expect(factsOf()).toEqual([
      expect.not.stringContaining(TICKED),
      expect.not.stringContaining(TICKED),
      expect.stringContaining(TICKED),
    ]);
    const line = panel().getByText(TICKED);
    expect(line).toHaveClass('text-xs');
    expect(line).not.toHaveClass('rounded-full');
    expect(panel().getByText(NOTE)).toBeInTheDocument();
    expect(panel().queryByText(/Before downloading/)).toBeNull();
    // On a phone, the way down to it names no fact still to check.
    expect(
      screen.getByRole('link', {
        name: 'See what the AI read about the product.',
      })
    ).toHaveAttribute('href', '#ideas-product-panel');
  });

  it('gives none of it the look of a warning (U45, U46)', async () => {
    await renderReviewed();
    const note = panel().getByText(NOTE);
    expect(note).toHaveClass('text-gray-600', 'dark:text-gray-400');
    expect(note.className).not.toMatch(/amber/);
    expect(panel().getByText(TICKED)).toHaveClass(
      'text-gray-600',
      'dark:text-gray-400'
    );
    // Still plainly a link, and as easy to tap.
    const jump = screen.getByRole('link', {
      name: 'See what the AI read about the product.',
    });
    expect(jump).toHaveClass('min-h-11', 'underline', 'border-gray-200');
    expect(jump.className).not.toMatch(/amber/);
  });

  it('says nothing of checking facts once every one is checked', async () => {
    const base = ideasDetail();
    await renderReviewed({
      ...base,
      understanding: {
        ...base.understanding!,
        facts: base.understanding!.facts!.map((fact) => ({
          ...fact,
          confirmation: 'confirmed' as const,
        })),
      },
    });
    expect(panel().getAllByText(TICKED)).toHaveLength(3);
    expect(panel().queryByText(NOTE)).toBeNull();
  });

  it('shows the facts the same way before there are ideas (U28)', async () => {
    const detail = ideasDetail({
      state: 'understanding_draft',
      ideas: null,
      ads: [],
      pending: [],
    });
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(reviewState([])));
    render(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    await screen.findByText(/The ad ideas are still being prepared/);
    expect(panel().getByText(TICKED)).toBeInTheDocument();
    expect(panel().queryByText(/not checked yet/i)).toBeNull();
  });

  /** When the settings chosen now reach the ads that already have an image. */
  const settingsNote = () =>
    within(screen.getByRole('region', { name: 'Image settings' })).getByText(
      /^Within one version of the ideas/
    );

  it('says a pass, not checking facts, is what moves the ideas on (#384)', async () => {
    await renderReviewed();
    expect(settingsNote()).toHaveTextContent(
      'new settings apply to those after the ideas next change (an added claim or way of telling, or a pass that marks facts as checked). Two things use the settings chosen now:'
    );
  });

  it('keeps the old note under the settings while the switch is off', async () => {
    env.passIsCheckEnabled = false;
    const detail = ideasDetail();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    await renderPage(detail);
    expect(settingsNote()).toHaveTextContent(
      'new settings apply to those after the ideas next change (an added claim or way of telling, or checked facts). Two things use the settings chosen now:'
    );
  });

  it('keeps the old panel while the switch is off', async () => {
    env.passIsCheckEnabled = false;
    const detail = ideasDetail();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    await renderPage(detail);
    expect(panel().getAllByText('Not checked yet')).toHaveLength(2);
    expect(panel().getByText('Checked')).toBeInTheDocument();
    expect(
      panel().getByText(
        'Before downloading, you check once the facts the ads that passed review use.'
      )
    ).toHaveClass('border-amber-200', 'bg-amber-50', 'text-amber-900');
    expect(panel().queryByText(TICKED)).toBeNull();
    expect(panel().queryByText(NOTE)).toBeNull();
    const jump = screen.getByRole('link', {
      name: 'See what the AI read about the product, and which facts are still to check.',
    });
    expect(jump).toHaveClass('min-h-11', 'border-amber-200', 'bg-amber-50');
    expect(jump).not.toHaveClass('underline');
  });
});

describe('IdeasPage: the rounds each claim reached (test ladder)', () => {
  const round = (
    test_id: string,
    ordinal: number,
    outcome: 'won' | 'lost' | 'retry_later' | 'not_yet' | null
  ) => ({ test_id, round_id: `${test_id}_r${ordinal}`, ordinal, outcome });

  beforeEach(() => {
    env.testLadderEnabled = true;
    mockGateway.listMarketingIdeasQc.mockImplementation(
      () => new Promise(() => {})
    );
  });
  afterEach(() => {
    env.testLadderEnabled = false;
  });

  it('labels a claim with the rounds of the newest test that had it, newest first', async () => {
    mockGateway.listMarketingClaimResults.mockResolvedValue(
      ok({
        project_id: 'mp_secret',
        claims: [
          {
            angle_id: 'a1',
            rounds: [
              round('t_new', 2, 'won'),
              round('t_new', 1, 'retry_later'),
              round('t_old', 1, 'lost'),
            ],
          },
          { angle_id: 'a2', rounds: [round('t_old', 1, 'lost')] },
          { angle_id: 'a3', rounds: [round('t_new', 1, null)] },
        ],
      })
    );
    await renderPage();
    const first = await within(claim(1)).findByText('Round 2 · won');
    const pills = within(claim(1)).getAllByTestId('ideas-claim-round');
    expect(pills.map((p) => p.textContent)).toEqual([
      'Round 2 · won',
      'Round 1 · try again later',
    ]);
    expect(first).toBeInTheDocument();
    expect(within(claim(2)).getByText('Round 1 · lost')).toBeInTheDocument();
    expect(within(claim(2)).getByText('Round 1 · lost').className).not.toMatch(
      /red/
    );
    expect(
      within(claim(3)).getByText('Round 1 · in progress')
    ).toBeInTheDocument();
  });

  it('says "can\'t tell yet" for a round with no clear answer', async () => {
    mockGateway.listMarketingClaimResults.mockResolvedValue(
      ok({
        project_id: 'mp_secret',
        claims: [{ angle_id: 'a1', rounds: [round('t', 1, 'not_yet')] }],
      })
    );
    await renderPage();
    expect(
      await within(claim(1)).findByText("Round 1 · can't tell yet")
    ).toBeInTheDocument();
  });

  it('shows no label, and the page works, when the results cannot be read', async () => {
    mockGateway.listMarketingClaimResults.mockRejectedValue(new Error('x'));
    await renderPage();
    await waitFor(() =>
      expect(mockGateway.listMarketingClaimResults).toHaveBeenCalled()
    );
    expect(screen.queryByTestId('ideas-claim-round')).toBeNull();
    expect(claim(1)).toBeInTheDocument();
  });

  it('asks for nothing while the switch is off', async () => {
    env.testLadderEnabled = false;
    await renderPage();
    expect(mockGateway.listMarketingClaimResults).not.toHaveBeenCalled();
  });
});
