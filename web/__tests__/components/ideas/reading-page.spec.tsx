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
import env from '@/lib/env';
import { ReadingPage } from '@/components/ideas/ReadingPage';
import type { FirstBatch } from '@/lib/ideas/first-batch-view';
import { ideasDetail, photo } from './fixtures';

/**
 * The reading page (ADR 0018, design §5.2, #195): the first batch's progress,
 * what was read with where it was read, and what to do when it stops. Once
 * the ads are made, the product list is refreshed before the ad ideas open.
 */
const mockReplace = jest.fn().mockResolvedValue(true);
const mockPush = jest.fn().mockResolvedValue(true);
jest.mock('next/router', () => ({
  useRouter: () => ({
    asPath: '/w/acme/start/mfb_1',
    query: { batchId: 'mfb_1' },
    push: mockPush,
    replace: mockReplace,
  }),
}));
let mockRole = 'OWNER';
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: mockRole },
  }),
}));
const mockGateway = {
  // The start form on an ended batch asks who can make the images (#366).
  getGenerationCapabilities: jest.fn().mockResolvedValue({
    kind: 'ok',
    status: 200,
    data: { provider_options: [] },
    meta: {},
  }),
  getMarketingFirstBatch: jest.fn(),
  resumeMarketingFirstBatch: jest.fn(),
  getMarketingIdeas: jest.fn(),
  getProductIntake: jest.fn(),
  getMarketingFirstBatchQuote: jest.fn(),
  startMarketingFirstBatch: jest.fn(),
  // A read photo's picture (#204): no link comes back here, so none is shown.
  createProductIntakeImageDownloadIntent: jest.fn().mockResolvedValue({
    kind: 'problem',
    status: 404,
    problem: { code: 'intake_image_not_found', field_errors: [] },
    meta: {},
  }),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));
jest.mock('@/hooks/domain/useUpload', () => ({
  useUpload: () => ({ startUpload: jest.fn() }),
}));
// Showing a read photo needs the browser's storage client (#204); nothing here loads one.
jest.mock('@/lib/domain-client/upload-deps', () => ({
  useBlobTransferClient: () => ({ downloadBlob: jest.fn() }),
  useFileDigest: () => jest.fn(),
}));
const mockRefreshProducts = jest.fn().mockResolvedValue(undefined);
jest.mock('@/hooks/products/useWorkspaceProducts', () => ({
  useWorkspaceProducts: () => ({ refresh: mockRefreshProducts }),
}));

function ok<T>(data: T, status = 200, kind = 'ok') {
  return { kind, status, data, meta: {} };
}

function batch(extra: Partial<FirstBatch> = {}): FirstBatch {
  return {
    id: 'mfb_1',
    operation_id: 'op_secret',
    state: 'reading',
    needs_attention: false,
    attention: null,
    resume: null,
    intake_id: 'pi_secret',
    product_id: null,
    project_id: null,
    market: 'US',
    ad_language: 'en-US',
    strategy_language: 'en-US',
    execution_mode: 'byok',
    selected_variant: null,
    confirmed_max_cost: '0.8625',
    reserved_total: '0.0125',
    currency: 'USD',
    image_provider: 'openai',
    image_model: 'image-model',
    ads_planned: null,
    created_at: '2026-11-17T08:00:00+00:00',
    updated_at: '2026-11-17T08:00:00+00:00',
    ...extra,
  };
}

const READ = {
  product_id: 'prod_home',
  project_id: 'mp_secret',
};

function intake(
  input = {
    url: 'https://acmecharge.example/products/home',
    text_chars: 0,
    upload_count: 0,
  }
) {
  return ok({
    intake_id: 'pi_secret',
    status: 'ready',
    execution_mode: 'byok',
    input,
    card: { name: 'Acme Charge Home', requires_variant_selection: false },
    replayed: false,
  });
}

const RESUME = {
  maximum_cost: '0.95',
  additional_cost: '0.0875',
  currency: 'USD' as const,
  quote_hash: 'rq_1',
  requires: [] as ('selected_variant' | 'additional_text')[],
};

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

async function renderPage(first: FirstBatch) {
  mockGateway.getMarketingFirstBatch.mockResolvedValue(ok(first));
  const view = render(
    <Fresh>
      <ReadingPage batchId="mfb_1" />
    </Fresh>
  );
  await screen.findByRole('heading', { level: 1 });
  return view;
}

const stepStates = () =>
  within(screen.getByTestId('reading-progress'))
    .getAllByRole('listitem')
    .map((item) => item.getAttribute('data-state'));

beforeEach(() => {
  jest.clearAllMocks();
  mockGateway.getProductIntake.mockResolvedValue(intake());
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(ideasDetail()));
  mockGateway.getMarketingFirstBatchQuote.mockResolvedValue(
    ok({
      available: true,
      unavailable_reason: null,
      execution_mode: 'byok',
      maximum_cost: '0.8625',
      currency: 'USD',
      quote_hash: 'qh_1',
      image_provider: 'openai',
      image_model: 'image-model',
      steps: [],
    })
  );
});

describe('ReadingPage (#195)', () => {
  it('shows the progress while reading, and that the page can be closed', async () => {
    await renderPage(batch());
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Reading Acme Charge Home',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'You can close this page; it keeps going. Come back any time to see how far it got.'
      )
    ).toBeInTheDocument();
    expect(stepStates()).toEqual(['active', 'pending', 'pending', 'pending']);
    expect(
      screen.getByText(
        'Facts about the product appear here as soon as they are read.'
      )
    ).toBeInTheDocument();
    expect(mockGateway.getMarketingFirstBatch).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      firstBatchId: 'mfb_1',
    });
    expect(screen.queryByTestId('reading-stop')).toBeNull();
    // Internal ids never show.
    expect(document.body.textContent).not.toMatch(/mfb_|pi_|mp_|prod_|op_/);
  });

  it('lists the facts read, each with its source, and the claims once there are some', async () => {
    await renderPage(batch({ ...READ, state: 'ideas' }));
    const facts = await screen.findByTestId('reading-facts');
    expect(
      within(facts).getByText('Schedule charging in the Acme Charge app')
    ).toBeInTheDocument();
    expect(
      within(facts).getByText(
        'Source: “Schedule charging from the Acme Charge app.”'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "None of these is checked yet. That doesn't hold anything up; you check them once before downloading."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText('Plug in at night and forget about it')
    ).toBeInTheDocument();
    expect(stepStates()).toEqual(['done', 'done', 'active', 'pending']);
    // The new product is put in the sidebar as soon as it exists.
    await waitFor(() => expect(mockRefreshProducts).toHaveBeenCalled());
  });

  it('gives the note of unchecked facts its warning look only while the switch is off (U45, #382)', async () => {
    const off = await renderPage(batch({ ...READ, state: 'ideas' }));
    expect(
      await screen.findByText(/^None of these is checked yet/)
    ).toHaveClass('border-amber-200', 'bg-amber-50', 'text-amber-900');
    off.unmount();
    env.testLadderEnabled = true;
    env.passIsCheckEnabled = true;
    try {
      await renderPage(batch({ ...READ, state: 'ideas' }));
      const note = await screen.findByText(/^None of these is checked yet/);
      expect(note).toHaveClass('text-gray-600', 'dark:text-gray-400');
      expect(note.className).not.toMatch(/amber/);
    } finally {
      env.testLadderEnabled = false;
      env.passIsCheckEnabled = false;
    }
  });

  it('says passing an ad checks the facts it uses, while passing is checking (U43, #382)', async () => {
    env.testLadderEnabled = true;
    env.passIsCheckEnabled = true;
    try {
      await renderPage(batch({ ...READ, state: 'ideas' }));
      expect(
        await screen.findByText(
          "None of these is checked yet, and that doesn't hold anything up. They're marked as checked when you pass an ad that uses them."
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/you check them once before downloading/)
      ).toBeNull();
    } finally {
      env.testLadderEnabled = false;
      env.passIsCheckEnabled = false;
    }
  });

  it('lists what was read without a source, saying no ad will use it (#224)', async () => {
    const detail = ideasDetail();
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok({
        ...detail,
        understanding: {
          ...detail.understanding!,
          unsupported_claims: [
            { id: 'u1', text: 'Charges 3x faster than a wall socket' },
          ],
        },
      })
    );
    await renderPage(batch({ ...READ, state: 'ideas' }));
    const unsourced = await screen.findByTestId('reading-unsourced');
    expect(unsourced).toHaveTextContent(
      '“Charges 3x faster than a wall socket” has no source, so no ad will use it.'
    );
    expect(
      within(screen.getByTestId('reading-facts')).queryByText(
        /Charges 3x faster/
      )
    ).toBeNull();
  });

  it('says a fact came from the uploaded images when only images were pasted', async () => {
    mockGateway.getProductIntake.mockResolvedValue(
      intake({ url: null as unknown as string, text_chars: 0, upload_count: 2 })
    );
    await renderPage(batch({ ...READ, state: 'ideas' }));
    expect(
      await screen.findByText(
        'From your uploaded images: “Schedule charging from the Acme Charge app.”'
      )
    ).toBeInTheDocument();
  });

  it('counts the ads by what was planned, never a fixed six', async () => {
    const detail = ideasDetail();
    await renderPage(batch({ ...READ, state: 'generating', ads_planned: 4 }));
    await screen.findByTestId('reading-facts');
    expect(
      await screen.findByText(`Make the ads (${detail.ads.length} of 4)`)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'See the ads made so far' })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/ideas');
  });

  it('refreshes the product list, then opens the ad ideas, once the ads are made', async () => {
    await renderPage(batch({ ...READ, state: 'done', ads_planned: 6 }));
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith('/w/acme/p/prod_home/ideas')
    );
    const refreshed = mockRefreshProducts.mock.invocationCallOrder;
    expect(refreshed.length).toBeGreaterThan(0);
    expect(Math.max(...refreshed)).toBeLessThan(
      mockReplace.mock.invocationCallOrder[0]
    );
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(stepStates()).toEqual(['done', 'done', 'done', 'done']);
  });

  it('once the ads are made and being checked, opens the ad ideas like when done (S9, #197)', async () => {
    await renderPage(
      batch({
        ...READ,
        state: 'checking',
        ads_planned: 6,
      })
    );
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith('/w/acme/p/prod_home/ideas')
    );
    expect(
      Math.max(...mockRefreshProducts.mock.invocationCallOrder)
    ).toBeLessThan(mockReplace.mock.invocationCallOrder[0]);
    expect(stepStates()).toEqual(['done', 'done', 'done', 'done']);
  });

  it('a stop at the check: says which step, links to the made ads, offers to try again (S9, #197)', async () => {
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        ads_planned: 6,
        attention: {
          reason: 'step_failed',
          step: 'checks',
          combination_ids: ['c1', 'c2'],
          resumable: true,
        },
        resume: RESUME,
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop).getByRole('heading', { name: "“Check the ads” didn't work" })
    ).toBeInTheDocument();
    expect(
      within(stop).getByText(
        'It may be a passing problem. Trying again repeats only this step.'
      )
    ).toBeInTheDocument();
    expect(within(stop).queryByText(/ads? didn't come out/)).toBeNull();
    expect(
      within(stop).getByRole('button', { name: 'Try again · up to $0.09 more' })
    ).toBeEnabled();
    expect(
      screen.getByRole('link', { name: 'See the ads made so far' })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/ideas');
    expect(stepStates()).toEqual(['done', 'done', 'done', 'done', 'stopped']);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('several models: choose one, then continue with it', async () => {
    mockGateway.resumeMarketingFirstBatch.mockResolvedValue(
      ok(batch({ state: 'reading' }))
    );
    await renderPage(
      batch({
        state: 'needs_attention',
        needs_attention: true,
        attention: {
          reason: 'several_models',
          step: 'reading',
          variants: ['7 kW', '11 kW'],
          resumable: true,
        },
        resume: {
          ...RESUME,
          additional_cost: '0',
          requires: ['selected_variant'],
        },
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop).getByRole('heading', {
        name: 'This link has several models',
      })
    ).toBeInTheDocument();
    const go = within(stop).getByRole('button', {
      name: 'Continue with this model',
    });
    expect(go).toBeDisabled();
    expect(stepStates()[0]).toBe('stopped');
    fireEvent.click(within(stop).getByRole('radio', { name: '11 kW' }));
    fireEvent.click(go);
    await waitFor(() =>
      expect(mockGateway.resumeMarketingFirstBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          firstBatchId: 'mfb_1',
          actionInstanceId: expect.any(String),
          body: { quote_hash: 'rq_1', selected_variant: '11 kW' },
        })
      )
    );
    // The answer is shown at once: reading again, the stop gone.
    await waitFor(() => expect(stepStates()[0]).toBe('active'));
    expect(screen.queryByTestId('reading-stop')).toBeNull();
  });

  it('page could not be read: paste a description or a screenshot and start again', async () => {
    await renderPage(
      batch({
        state: 'failed',
        attention: {
          reason: 'page_unreadable',
          step: 'reading',
          code: 'not_product_page',
          resumable: false,
        },
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop).getByRole('heading', { name: "We couldn't read this page" })
    ).toBeInTheDocument();
    expect(
      within(stop).getByLabelText('Product description or screenshots')
    ).toBeInTheDocument();
    // Starting again is a new start with its own maximum on the button.
    expect(
      await within(stop).findByRole('button', { name: 'Start · up to $0.87' })
    ).toBeInTheDocument();
    expect(
      within(stop).queryByRole('button', { name: /^Continue/ })
    ).toBeNull();
    expect(
      within(stop).queryByRole('button', { name: /^Try again/ })
    ).toBeNull();
  });

  it('too little to go on: add material and continue, the extra cost on the button', async () => {
    mockGateway.resumeMarketingFirstBatch.mockResolvedValue(
      ok(batch({ ...READ, state: 'understanding' }))
    );
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: { reason: 'too_few_claims', step: 'ideas', resumable: true },
        resume: { ...RESUME, requires: ['additional_text'] },
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop).getByText(/No ads were made, so nothing was spent on images/)
    ).toBeInTheDocument();
    const go = within(stop).getByRole('button', {
      name: 'Add and continue · up to $0.09 more',
    });
    expect(go).toBeDisabled();
    fireEvent.change(within(stop).getByLabelText('More about the product'), {
      target: { value: 'Works with any electric car sold in the US.' },
    });
    fireEvent.click(go);
    await waitFor(() =>
      expect(mockGateway.resumeMarketingFirstBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          body: {
            quote_hash: 'rq_1',
            additional_text: 'Works with any electric car sold in the US.',
          },
        })
      )
    );
  });

  it('ads that did not come out: try again for those, the extra cost on the button', async () => {
    mockGateway.resumeMarketingFirstBatch.mockResolvedValue(
      ok(batch({ ...READ, state: 'generating' }))
    );
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        ads_planned: 6,
        attention: {
          reason: 'step_failed',
          step: 'images',
          combination_ids: ['c5', 'c6'],
          resumable: true,
        },
        resume: RESUME,
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop).getByRole('heading', { name: "2 ads didn't come out" })
    ).toBeInTheDocument();
    fireEvent.click(
      within(stop).getByRole('button', {
        name: 'Try again · up to $0.09 more',
      })
    );
    await waitFor(() =>
      expect(mockGateway.resumeMarketingFirstBatch).toHaveBeenCalledWith(
        expect.objectContaining({ body: { quote_hash: 'rq_1' } })
      )
    );
  });

  it.each([
    [
      'over_budget',
      'The next step would go over your maximum',
      'Continue · up to $0.09 more',
    ],
    [
      'ideas_refused',
      "The claims didn't pass our checks twice",
      'Continue · up to $0.09 more',
    ],
    [
      'step_failed',
      "“Think of claims to try” didn't work",
      'Try again · up to $0.09 more',
    ],
  ] as const)(
    '%s: says what stopped and offers to continue',
    async (reason, title, action) => {
      await renderPage(
        batch({
          ...READ,
          state: 'needs_attention',
          needs_attention: true,
          attention: { reason, step: 'ideas', resumable: true },
          resume: RESUME,
        })
      );
      const stop = screen.getByTestId('reading-stop');
      expect(
        within(stop).getByRole('heading', { name: title })
      ).toBeInTheDocument();
      expect(within(stop).getByRole('button', { name: action })).toBeEnabled();
      expect(
        within(stop).getByText('Everything done so far is kept.')
      ).toBeInTheDocument();
    }
  );

  it('keeps the progress on screen and keeps asking when a re-read fails', async () => {
    mockGateway.getMarketingFirstBatch
      .mockResolvedValueOnce(ok(batch()))
      .mockResolvedValue({
        kind: 'problem',
        status: 502,
        problem: {
          type: 'about:blank',
          title: 'x',
          status: 502,
          detail: 'x',
          instance: '/x',
          code: 'invalid_domain_response',
          trace_id: 'tr',
          retryable: false,
          field_errors: [],
        },
        meta: {},
      });
    render(
      <Fresh>
        <ReadingPage batchId="mfb_1" />
      </Fresh>
    );
    await screen.findByRole('heading', { level: 1 });
    // The next poll fails; what was shown stays.
    await waitFor(
      () =>
        expect(
          mockGateway.getMarketingFirstBatch.mock.calls.length
        ).toBeGreaterThan(1),
      { timeout: 4000 }
    );
    expect(screen.getByTestId('reading-progress')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load the progress.")).toBeNull();
  });

  it('an error of ours says so, and trying again costs nothing more (#269)', async () => {
    mockGateway.resumeMarketingFirstBatch.mockResolvedValue(
      ok(batch({ ...READ, state: 'ideas' }))
    );
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: { reason: 'fault', step: 'understanding', resumable: true },
        resume: { ...RESUME, maximum_cost: '0.8625', additional_cost: '0.00' },
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(stop).toHaveAttribute('data-reason', 'fault');
    expect(
      within(stop).getByRole('heading', {
        name: 'Something went wrong on our side at “Sort out the product facts”',
      })
    ).toBeInTheDocument();
    expect(
      within(stop).getByText(
        /The error is in our system, not in what you gave us/
      )
    ).toHaveTextContent(
      "trying again now will most likely fail the same way until we fix it; you may want to tell your administrator. Trying again doesn't raise the maximum you confirmed."
    );
    expect(within(stop).queryByText(/passing problem/)).toBeNull();
    expect(
      within(stop).getByText('Everything done so far is kept.')
    ).toBeInTheDocument();
    fireEvent.click(within(stop).getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(mockGateway.resumeMarketingFirstBatch).toHaveBeenCalledWith(
        expect.objectContaining({ body: { quote_hash: 'rq_1' } })
      )
    );
  });

  it('an images stop with no ad admitted reads as a failed step, with its reason', async () => {
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: {
          reason: 'step_failed',
          step: 'images',
          code: 'budget_exceeded',
          resumable: true,
        },
        resume: RESUME,
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop).getByRole('heading', { name: "“Make the ads” didn't work" })
    ).toBeInTheDocument();
    expect(
      within(stop).getByText(
        "It would have gone over the workspace's spending limit. The Owner can raise it in Settings."
      )
    ).toBeInTheDocument();
    expect(within(stop).queryByText(/ads? didn't come out/)).toBeNull();
  });

  it('an uncertain call offers no retry until it has been checked', async () => {
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: { reason: 'uncertain', step: 'images', resumable: false },
        resume: null,
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop).getByRole('heading', {
        name: "We don't know yet whether a step went through",
      })
    ).toBeInTheDocument();
    expect(within(stop).queryByRole('button')).toBeNull();
    // Nothing clears this on its own, and without a run to reconcile there is
    // no place on the page to check it (#204).
    expect(
      within(stop).getByText(
        "To avoid paying twice, it is never sent again on its own. An administrator has to check against the AI provider's records whether it went through; there is no place on the page to check it yourself yet, so ask your administrator. Once it has been checked, you can continue here."
      )
    ).toBeInTheDocument();
    expect(within(stop).queryByRole('link')).toBeNull();
    expect(
      within(stop).getByText(
        'Waiting for that check. This page looks again every few seconds.'
      )
    ).toBeInTheDocument();
  });

  it('an uncertain image points at the existing check of its image run (#204)', async () => {
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: {
          reason: 'uncertain',
          step: 'images',
          combination_ids: ['c1'],
          run_ids: ['run_7'],
          resumable: false,
        },
        resume: null,
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop).getByText(
        'To avoid paying twice, the image is never asked for again on its own. Choose Check it and say in the image record whether it was made (the usage records of OpenAI can tell); then come back here to continue.'
      )
    ).toBeInTheDocument();
    expect(
      within(stop).getByRole('link', { name: 'Check it' })
    ).toHaveAttribute('href', '/w/acme/generate/runs/run_7');
    expect(within(stop).queryByRole('button')).toBeNull();
  });

  it('the uncertain image notice names the platform that makes the images (#364)', async () => {
    const uncertain = {
      ...READ,
      state: 'needs_attention' as const,
      needs_attention: true,
      attention: {
        reason: 'uncertain' as const,
        step: 'images' as const,
        combination_ids: ['c1'],
        run_ids: ['run_7'],
        resumable: false,
      },
      resume: null,
    };
    const { unmount } = await renderPage(
      batch({ ...uncertain, image_provider: 'mage' })
    );
    const mageText = within(screen.getByTestId('reading-stop')).getByText(
      /^To avoid paying twice/
    ).textContent;
    expect(mageText).toContain('the usage records of Mage');
    expect(mageText).not.toContain('OpenAI');
    unmount();
    // A platform the page has no name for reads as "the image platform".
    await renderPage(batch({ ...uncertain, image_provider: 'unlisted' }));
    expect(
      within(screen.getByTestId('reading-stop')).getByText(
        /^To avoid paying twice/
      ).textContent
    ).toContain('the usage records of the image platform');
  });

  it('several uncertain images each get their own check (#204)', async () => {
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: {
          reason: 'uncertain',
          step: 'images',
          combination_ids: ['c1', 'c2'],
          run_ids: ['run_7', 'run_8'],
          resumable: false,
        },
        resume: null,
      })
    );
    const stop = screen.getByTestId('reading-stop');
    expect(
      within(stop)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')])
    ).toEqual([
      ['Check image 1', '/w/acme/generate/runs/run_7'],
      ['Check image 2', '/w/acme/generate/runs/run_8'],
    ]);
  });

  it('images refused for the key say what to do in the OpenAI account (#204)', async () => {
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: {
          reason: 'step_failed',
          step: 'images',
          code: 'credential_rejected',
          combination_ids: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
          resumable: true,
        },
        resume: RESUME,
      })
    );
    expect(
      within(screen.getByTestId('reading-stop')).getByText(
        "OpenAI refused to make images with this key. Usually the key's OpenAI organization hasn't been verified yet (its image models need verification), or the key has no image permission. Sort it out in your OpenAI account, then try again."
      )
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/credential_rejected/);
  });

  describe('images OpenAI refused say which kind of refusal (#309)', () => {
    const refused = (code: string, step: 'images' | 'checks' = 'images') =>
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: {
          reason: 'step_failed',
          step,
          code,
          combination_ids: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
          resumable: true,
        },
        resume: RESUME,
      });
    const SAFETY =
      "OpenAI's safety check refused to make these images. Something in the product photos or the ad wording set it off, so trying again as it is will most likely be refused again.";
    const REFUSED =
      'OpenAI turned the image request down, so nothing was made and nothing was charged. If trying again fails the same way, tell the administrator.';

    it.each([
      ['moderation_blocked', SAFETY],
      ['openai_400', REFUSED],
      ['openai_422', REFUSED],
    ])('%s says why, in words', async (code, why) => {
      await renderPage(refused(code));
      const stop = screen.getByTestId('reading-stop');
      expect(within(stop).getByText(why)).toBeInTheDocument();
      expect(
        within(stop).queryByRole('link', { name: 'Change the key' })
      ).toBeNull();
      expect(document.body.textContent).not.toMatch(new RegExp(code));
    });

    it('an OpenAI account out of balance says so and leads the Owner to the key', async () => {
      await renderPage(refused('quota_exhausted'));
      const stop = screen.getByTestId('reading-stop');
      expect(
        within(stop).getByText(
          "The OpenAI account behind the workspace's key has run out of balance or quota. Top it up in OpenAI, or the Owner can save another key in Settings."
        )
      ).toBeInTheDocument();
      expect(
        within(stop).getByRole('link', { name: 'Change the key' })
      ).toBeInTheDocument();
    });

    it('an OpenAI status from the checks says nothing about images', async () => {
      await renderPage(refused('openai_400', 'checks'));
      const stop = screen.getByTestId('reading-stop');
      expect(within(stop).queryByText(REFUSED)).toBeNull();
      expect(within(stop).queryByText(SAFETY)).toBeNull();
    });
  });

  describe('images another supplier did not make say so in its name (#366)', () => {
    const refused = (
      code: string,
      provider = 'mage',
      step: 'images' | 'checks' = 'images'
    ) =>
      batch({
        ...READ,
        image_provider: provider,
        image_model: 'mango-v4',
        state: 'needs_attention',
        needs_attention: true,
        attention: {
          reason: 'step_failed',
          step,
          code,
          combination_ids: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
          resumable: true,
        },
        resume: RESUME,
      });

    it.each([
      [
        'credential_rejected',
        "Mage refused the workspace's key: it may be mistyped, expired or revoked. The Owner can save a new Mage key in Settings.",
        true,
      ],
      [
        'credential_required',
        "The workspace's Mage key can't be used. The Owner can check it in Settings.",
        true,
      ],
      [
        'quota_exhausted',
        "The Mage account behind the workspace's key has run out of balance or quota. Top it up at Mage, or the Owner can save another key in Settings.",
        true,
      ],
      [
        'moderation_blocked',
        "Mage's safety check refused to make these images. Something in the product photos or the ad wording set it off, so trying again as it is will most likely be refused again.",
        false,
      ],
      [
        'mage_payment_required',
        "Mage opens image making through its API only to accounts that have paid once, and the account behind the workspace's key has not. No image was accepted and nothing was charged. Pay once at Mage, then try again.",
        false,
      ],
      [
        'mage_upload_failed',
        'The product photos could not be handed to Mage, so no image was requested and nothing was charged. Try again; if it fails the same way, tell the administrator.',
        false,
      ],
      [
        'mage_429',
        'Mage said this account already has as many images in the making as it allows, so these were not accepted and nothing was charged. Try again once its other images are done.',
        false,
      ],
      [
        'mage_400',
        'Mage turned the image request down, so nothing was made and nothing was charged. If trying again fails the same way, tell the administrator.',
        false,
      ],
    ])('%s says why, in words', async (code, why, keyLink) => {
      await renderPage(refused(code));
      const stop = screen.getByTestId('reading-stop');
      expect(within(stop).getByText(why)).toBeInTheDocument();
      expect(
        within(stop).queryAllByRole('link', { name: 'Change the key' })
      ).toHaveLength(keyLink ? 1 : 0);
      expect(stop.textContent).not.toMatch(/OpenAI/);
      expect(document.body.textContent).not.toMatch(new RegExp(code));
    });

    it.each([
      [
        'quota_exhausted',
        "Krea's API balance is too low, so these images were not accepted and nothing was charged. The API balance is separate from the credits on Krea's website; top it up on Krea's API billing page, then try again.",
      ],
      [
        'krea_upload_failed',
        'The product photos could not be handed to Krea, so no image was requested and nothing was charged. Try again; if it fails the same way, tell the administrator.',
      ],
      [
        'krea_429',
        'Krea said this account already has as many images in the making as it allows, so these were not accepted and nothing was charged. Try again once its other images are done.',
      ],
      [
        'krea_422',
        'Krea turned the image request down, so nothing was made and nothing was charged. If trying again fails the same way, tell the administrator.',
      ],
    ])('Krea: %s names Krea', async (code, why) => {
      await renderPage(refused(code, 'krea'));
      const stop = screen.getByTestId('reading-stop');
      expect(within(stop).getByText(why)).toBeInTheDocument();
      expect(stop.textContent).not.toMatch(/OpenAI|Mage/);
      expect(document.body.textContent).not.toMatch(new RegExp(code));
    });

    it("Krea's empty-balance sentence is Krea's alone", async () => {
      await renderPage(refused('quota_exhausted', 'mage'));
      expect(screen.getByTestId('reading-stop').textContent).not.toMatch(
        /API balance is separate/
      );
    });

    it('images the platform took and then failed never say that nothing was charged (#364)', async () => {
      await renderPage(refused('provider_reported_failure'));
      const stop = screen.getByTestId('reading-stop');
      expect(
        within(stop).getByText(
          "Mage accepted these images and then said it could not make them. Whether it charged for them is in Mage's own records. Trying again submits these images once more."
        )
      ).toBeInTheDocument();
      expect(stop.textContent).not.toMatch(/nothing was charged/i);
      expect(document.body.textContent).not.toMatch(
        /provider_reported_failure/
      );
      // The way on is still there: the six are made again.
      expect(
        within(stop).getByRole('heading', {
          name: "6 ads didn't come out",
        })
      ).toBeInTheDocument();
    });

    it("another supplier's status says nothing in this one's name, and a supplier without its own name is still named", async () => {
      await renderPage(refused('mage_400', 'gemini'));
      expect(screen.getByTestId('reading-stop').textContent).not.toMatch(
        /turned the image request down/
      );
    });

    it('OpenAI batches keep their own words', async () => {
      await renderPage(refused('credential_rejected', 'openai'));
      expect(
        within(screen.getByTestId('reading-stop')).getByText(
          /^OpenAI refused to make images with this key\./
        )
      ).toBeInTheDocument();
    });

    it('a stop at the checks says nothing about the image supplier', async () => {
      await renderPage(refused('mage_429', 'mage', 'checks'));
      expect(screen.getByTestId('reading-stop').textContent).not.toMatch(
        /Mage/
      );
    });
  });

  describe('a reading stopped by the OpenAI key (#291)', () => {
    afterEach(() => {
      mockRole = 'OWNER';
    });

    const stopped = (code: string) =>
      batch({
        state: 'failed',
        attention: {
          reason: 'reading_failed',
          step: 'reading',
          code,
          resumable: false,
        },
      });

    it.each([
      [
        'credential_rejected',
        "OpenAI refused the workspace's key",
        'The key may have expired or been revoked. The Owner can save a new OpenAI key in Settings; then start again.',
      ],
      [
        'quota_exhausted',
        'The OpenAI key has no credit left',
        "The OpenAI account behind the workspace's key has run out of balance or quota. Top it up in OpenAI, or the Owner can save another key in Settings; then start again.",
      ],
      [
        'credential_unavailable',
        "The workspace's OpenAI key can't be used",
        'The Owner can save the OpenAI key again in Settings; then start again.',
      ],
    ])(
      '%s says it is the key, not the page, and how to start again',
      async (code, title, body) => {
        await renderPage(stopped(code));
        const stop = screen.getByTestId('reading-stop');
        expect(
          within(stop).getByRole('heading', { name: title })
        ).toBeInTheDocument();
        expect(within(stop).getByText(body)).toBeInTheDocument();
        expect(stop).not.toHaveTextContent(
          "We couldn't make a product from what we read"
        );
        expect(
          within(stop).getByRole('link', { name: 'Change the key' })
        ).toHaveAttribute('href', '/w/acme/settings#provider-credentials');
        // Once the key is changed, the same link can be pasted and started again.
        expect(
          within(stop).getByLabelText('Product link, description or images')
        ).toBeInTheDocument();
        expect(
          await within(stop).findByRole('button', {
            name: 'Start · up to $0.87',
          })
        ).toBeInTheDocument();
        expect(document.body.textContent).not.toContain(code);
      }
    );

    it('a member reads the same reason but gets no way to Settings', async () => {
      mockRole = 'MEMBER';
      await renderPage(stopped('credential_rejected'));
      const stop = screen.getByTestId('reading-stop');
      expect(
        within(stop).getByRole('heading', {
          name: "OpenAI refused the workspace's key",
        })
      ).toBeInTheDocument();
      expect(
        within(stop).queryByRole('link', { name: 'Change the key' })
      ).toBeNull();
    });

    it('any other reading failure still asks for a description or screenshots', async () => {
      await renderPage(stopped('extraction_invalid'));
      const stop = screen.getByTestId('reading-stop');
      expect(
        within(stop).getByRole('heading', {
          name: "We couldn't make a product from what we read",
        })
      ).toBeInTheDocument();
      expect(
        within(stop).queryByRole('link', { name: 'Change the key' })
      ).toBeNull();
    });

    it.each(['openai_404', 'unknown_model', 'provider_timeout'])(
      'a reading the AI service failed (%s) does not blame the link or ask for a description (#348)',
      async (code) => {
        await renderPage(stopped(code));
        const stop = screen.getByTestId('reading-stop');
        expect(
          within(stop).getByRole('heading', {
            name: "The AI service couldn't finish reading it",
          })
        ).toBeInTheDocument();
        expect(
          within(stop).getByText(
            "The problem was on the AI service's side, not with your link or what you pasted. Start again in a while."
          )
        ).toBeInTheDocument();
        expect(stop).not.toHaveTextContent(
          "We couldn't make a product from what we read"
        );
        expect(stop).not.toHaveTextContent('Paste the product');
        expect(
          within(stop).queryByRole('link', { name: 'Change the key' })
        ).toBeNull();
        // The same link can be started again from here.
        expect(
          within(stop).getByLabelText('Product link, description or images')
        ).toBeInTheDocument();
        expect(document.body.textContent).not.toContain(code);
      }
    );
  });

  it.each([
    [
      'planner_credential_rejected',
      "OpenAI refused the workspace's key: it may have expired or been revoked. The Owner can save a new OpenAI key in Settings.",
    ],
    [
      'planner_quota_exhausted',
      "The OpenAI account behind the workspace's key has run out of balance or quota. Top it up in OpenAI, or the Owner can save another key in Settings.",
    ],
  ])(
    'a drafting step stopped by the key (%s) says why and links to the key (#291)',
    async (code, why) => {
      await renderPage(
        batch({
          ...READ,
          state: 'needs_attention',
          needs_attention: true,
          attention: {
            reason: 'step_failed',
            step: 'understanding',
            code,
            resumable: true,
          },
          resume: RESUME,
        })
      );
      const stop = screen.getByTestId('reading-stop');
      expect(within(stop).getByText(why)).toBeInTheDocument();
      expect(
        within(stop).getByRole('link', { name: 'Change the key' })
      ).toHaveAttribute('href', '/w/acme/settings#provider-credentials');
      expect(document.body.textContent).not.toContain(code);
    }
  );

  it('a spending-limit stop gives the Owner the way to the limits (#204)', async () => {
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: {
          reason: 'step_failed',
          step: 'checks',
          code: 'budget_exceeded',
          resumable: true,
        },
        resume: RESUME,
      })
    );
    expect(
      within(screen.getByTestId('reading-stop')).getByRole('link', {
        name: 'Change the limits',
      })
    ).toHaveAttribute('href', '/w/acme/settings#spend-guardrail');
  });

  it('says a reading that takes longer than usual is still going (#204)', async () => {
    const started = new Date(Date.now() - 3 * 60_000).toISOString();
    await renderPage(batch({ created_at: started, updated_at: started }));
    expect(screen.getByTestId('reading-slow')).toHaveTextContent(
      'This is taking longer than usual. It is still reading and nothing failed: you can close this page and come back to see the progress.'
    );
  });

  it('says nothing of that while a reading is still quick (#204)', async () => {
    const started = new Date(Date.now() - 20_000).toISOString();
    await renderPage(batch({ created_at: started, updated_at: started }));
    expect(screen.queryByTestId('reading-slow')).toBeNull();
  });

  it('lists the AI guesses and the photos the ads may use, all unchecked (#204)', async () => {
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok(ideasDetail({ photos: [photo('ph_1')] }))
    );
    await renderPage(batch({ ...READ, state: 'ideas' }));
    const guesses = await screen.findByTestId('reading-guesses');
    expect(guesses).toHaveTextContent('Electric car owners with a driveway.');
    expect(guesses).toHaveTextContent(
      'Owners want charging to need no attention.'
    );
    expect(guesses).toHaveTextContent(
      'Nobody has checked these; they are never written into ads as facts.'
    );
    const photos = screen.getByTestId('reading-photos');
    expect(photos).toHaveTextContent('Not checked yet');
    expect(document.body.textContent).not.toMatch(/ph_1|pin_|img_/);
  });

  it('a new stop starts with an empty panel (#204)', async () => {
    const stopped = (at: string) =>
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: { reason: 'too_few_claims', step: 'ideas', resumable: true },
        resume: { ...RESUME, requires: ['additional_text'] },
        updated_at: at,
      });
    mockGateway.resumeMarketingFirstBatch.mockResolvedValue({
      kind: 'problem',
      status: 409,
      problem: { code: 'first_batch_quote_changed', field_errors: [] },
      meta: {},
    });
    await renderPage(stopped('2026-11-17T08:00:00+00:00'));
    const field = within(screen.getByTestId('reading-stop')).getByLabelText(
      'More about the product'
    );
    fireEvent.change(field, { target: { value: 'Works with any car.' } });
    // The next read is a later stop of the same kind.
    mockGateway.getMarketingFirstBatch.mockResolvedValue(
      ok(stopped('2026-11-17T09:00:00+00:00'))
    );
    fireEvent.click(
      within(screen.getByTestId('reading-stop')).getByRole('button', {
        name: /Add and continue/,
      })
    );
    await waitFor(() =>
      expect(
        within(screen.getByTestId('reading-stop')).getByLabelText(
          'More about the product'
        )
      ).toHaveValue('')
    );
  });

  it('says why a refused continue did not go through', async () => {
    mockGateway.resumeMarketingFirstBatch.mockResolvedValue({
      kind: 'problem',
      status: 409,
      problem: {
        type: 'about:blank',
        title: 'x',
        status: 409,
        detail: 'x',
        instance: '/x',
        code: 'first_batch_quote_changed',
        trace_id: 'tr',
        retryable: false,
        field_errors: [],
      },
      meta: {},
    });
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: { reason: 'over_budget', step: 'images', resumable: true },
        resume: RESUME,
      })
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue · up to $0.09 more' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The cost changed. Refresh and confirm the new maximum.'
    );
  });

  it('a continue that gets no answer says so, and the next click replays the same continue', async () => {
    mockGateway.resumeMarketingFirstBatch
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(ok(batch({ ...READ, state: 'ideas' })));
    await renderPage(
      batch({
        ...READ,
        state: 'needs_attention',
        needs_attention: true,
        attention: { reason: 'over_budget', step: 'ideas', resumable: true },
        resume: RESUME,
      })
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue · up to $0.09 more' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "We couldn't confirm whether it continued. Click again; it won't run twice."
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue · up to $0.09 more' })
    );
    await waitFor(() =>
      expect(mockGateway.resumeMarketingFirstBatch).toHaveBeenCalledTimes(2)
    );
    const [first, second] = mockGateway.resumeMarketingFirstBatch.mock.calls;
    expect(second[0].actionInstanceId).toBe(first[0].actionInstanceId);
  });

  it('a start from another workspace is not found here', async () => {
    mockGateway.getMarketingFirstBatch.mockResolvedValue({
      kind: 'problem',
      status: 404,
      problem: {
        type: 'about:blank',
        title: 'x',
        status: 404,
        detail: 'x',
        instance: '/x',
        code: 'first_batch_not_found',
        trace_id: 'tr',
        retryable: false,
        field_errors: [],
      },
      meta: {},
    });
    render(
      <Fresh>
        <ReadingPage batchId="mfb_other" />
      </Fresh>
    );
    expect(
      await screen.findByText(
        "This start can't be found here. It may belong to another workspace."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Back to the start page' })
    ).toBeInTheDocument();
  });
});
