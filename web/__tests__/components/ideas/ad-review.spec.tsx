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
import type { ReviewAd, ReviewFinding } from '@/lib/ideas/review';
import {
  ad,
  check,
  checksQuote,
  finding,
  generationCapabilities,
  ideasDetail,
  photo,
  plannerCapabilities,
  product,
  qcState,
  reviewAd,
  reviewState,
} from './fixtures';

/**
 * The QC card while passing is checking (design 2026-12-18 §5.1, #382): the
 * picture, its copy, what the check found in a line each, and one click. The
 * whole page is rendered, on the answers the server gives.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({ asPath: '/w/acme/p/prod_home/ideas', query: {} }),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: 'OWNER' },
  }),
}));
const mockGateway = {
  getMarketingIdeas: jest.fn(),
  getMarketingFirstBatch: jest.fn(),
  getMarketingCapabilities: jest.fn(),
  getGenerationCapabilities: jest.fn(),
  getMarketingIdeasChecksQuote: jest.fn(),
  startMarketingIdeasChecks: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
  listMarketingClaimResults: jest.fn(),
  recordMarketingAdQc: jest.fn(),
  getMarketingIdeasReview: jest.fn(),
  passMarketingAd: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));
jest.mock('@/components/workspace/useMarketingImageSource', () => ({
  useMarketingImageSource: (id: string) => ({
    imageUrl: `blob:image-${id}`,
    imageFailed: false,
    preview: { error: null, mutate: jest.fn() },
    onImageError: jest.fn(),
  }),
}));
jest.mock('@/lib/domain-client/upload-deps', () => ({
  useBlobTransferClient: () => ({ downloadBlob: jest.fn() }),
}));
jest.mock('@/hooks/products/useWorkspaceProducts', () => ({
  useWorkspaceProducts: () => ({ refresh: jest.fn() }),
}));

type Detail = ReturnType<typeof ideasDetail>;

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}

function refused(code: string, params?: Record<string, unknown>) {
  return {
    kind: 'problem' as const,
    status: 409,
    problem: {
      type: 'about:blank',
      title: 'Refused',
      status: 409,
      detail: '',
      instance: '',
      code,
      trace_id: 't',
      retryable: false,
      field_errors: [],
      ...(params ? { params } : {}),
    },
    meta: {},
  };
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

/** One made image of the first claim, unless the test needs more. */
const one = (extra: Parameters<typeof ad>[2] = {}, rest = {}): Detail =>
  ideasDetail({ ads: [ad('av_1', 'c1', extra)], pending: [], ...rest });

const found = (
  checkId: string,
  extra: Partial<ReviewFinding> = {}
): ReviewFinding => ({
  check_id: checkId,
  gate_reason: null,
  text: null,
  language: 'en-US',
  ...extra,
});

/** The page with these answers, its review and its marks read. */
async function renderCards(
  detail: Detail,
  review = reviewState(
    detail.ads.map((item) => reviewAd(item.asset_version_id))
  ),
  marks: Parameters<typeof qcState>[1] = {}
) {
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
  mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(review));
  mockGateway.listMarketingIdeasQc.mockResolvedValue(
    ok(qcState(detail, marks))
  );
  const view = render(
    <Fresh>
      <IdeasPage product={product()} />
    </Fresh>
  );
  await screen.findByRole('heading', { level: 2, name: /claims/ });
  await waitFor(() =>
    expect(screen.queryByText('Loading your reviews…')).toBeNull()
  );
  return view;
}

/** The page with one ad, whose review reads like this. */
async function renderOne(
  extra: Partial<ReviewAd> = {},
  detail = one(),
  price = {}
) {
  const view = await renderCards(
    detail,
    reviewState([reviewAd('av_1', extra)], price)
  );
  return { ...view, card: screen.getAllByTestId('ad-card')[0] };
}

const button = (within_: HTMLElement, name: string | RegExp) =>
  within(within_).getByRole('button', { name });
const lineOf = (element: HTMLElement) =>
  document.getElementById(element.getAttribute('aria-describedby') ?? '-');
const PASS = 'Pass';
const CHECK = /^Check · up to/;
const MISSING: Partial<ReviewAd> = {
  blocked_by: 'check_missing',
  check_id: null,
  reasons: [{ code: 'check_missing' }],
};
/** The ideas once the check of av_1 is queued, as its start answers them. */
const checking = () =>
  one({
    check: { ...check('maqc_1'), state: 'queued' },
    reasons: [{ code: 'check_in_progress' }],
  });

/** Answers a request by hand, once the test says so. */
function held(request: jest.Mock) {
  let answer: (value: unknown) => void = () => undefined;
  request.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    })
  );
  return (value: unknown) => act(async () => answer(value));
}

beforeEach(() => {
  jest.resetAllMocks();
  // jsdom has none, and says so on every screen the page opens.
  window.scrollTo = jest.fn();
  env.testLadderEnabled = true;
  env.passIsCheckEnabled = true;
  mockGateway.getMarketingCapabilities.mockResolvedValue(
    ok(plannerCapabilities())
  );
  mockGateway.getGenerationCapabilities.mockResolvedValue(
    ok(generationCapabilities())
  );
  mockGateway.listMarketingClaimResults.mockResolvedValue(ok({ claims: [] }));
  mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
    ok(checksQuote({ quantity: 1, maximum_cost: '0.02' }))
  );
});
afterEach(() => {
  env.testLadderEnabled = false;
  env.passIsCheckEnabled = false;
});

describe('the card of an ad, passing is checking (#382)', () => {
  it("shows the picture's headline, body and one line per failed check", async () => {
    const detail = one({
      check: check('qc_1', [
        finding('product_fidelity'),
        finding('combination_check_1', {
          description: 'The charger looks like the product photo.',
        }),
      ]),
      reasons: [
        {
          code: 'findings_open',
          finding_ids: ['product_fidelity', 'combination_check_1'],
        },
      ],
    });
    const { card } = await renderOne(
      {
        headline: 'Charge at home, anywhere.',
        body_copy: 'One charger for every driveway.',
        problems: [
          found('product_fidelity', {
            text: 'The plug is not the one in the photo.',
          }),
          found('combination_check_1'),
          found('text_readable'),
        ],
      },
      detail
    );
    // The review's own copy, in the ads' language.
    const headline = await within(card).findByText('Charge at home, anywhere.');
    expect(headline).toHaveAttribute('lang', 'en-US');
    expect(
      within(card).getByText('One charger for every driveway.')
    ).toHaveAttribute('lang', 'en-US');
    expect(
      within(card).getByText('Way of telling: Bedtime story')
    ).toBeInTheDocument();
    // A line each: the check's words, an own checklist item's, the page's.
    const problems = within(card).getByRole('list', {
      name: "What didn't pass the check",
    });
    expect(
      within(problems)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'The plug is not the one in the photo.',
      'The charger looks like the product photo.',
      "Some text can't be read",
    ]);
    // The old list of things to look at is gone (U15).
    expect(within(card).queryByText(/things to look at/)).toBeNull();
    expect(
      within(card).queryByText('The check found nothing wrong')
    ).toBeNull();
  });

  it('says nothing is wrong only when nothing is failed or unsure', async () => {
    const clear = 'The check found nothing wrong';
    const first = await renderOne();
    expect(await within(first.card).findByText(clear)).toBeInTheDocument();
    first.unmount();

    const unsure = await renderOne({ unsure: [found('text_readable')] });
    await within(unsure.card).findByText(
      "The check wasn't sure about 1 thing, so have a look"
    );
    expect(within(unsure.card).queryByText(clear)).toBeNull();
    unsure.unmount();

    const missing = await renderOne(MISSING);
    await within(missing.card).findByText(/^Not checked yet/);
    expect(within(missing.card).queryByText(clear)).toBeNull();
    // The words of the old card are gone with it (U15).
    expect(within(missing.card).queryByText('Not checked yet.')).toBeNull();
    missing.unmount();

    // Nor beside "it has to be made again": the check no longer matters.
    const outdated = await renderOne({
      blocked_by: 'check_outdated',
      reasons: [{ code: 'check_outdated' }],
    });
    await within(outdated.card).findByText(/has to be made again/);
    expect(within(outdated.card).queryByText(clear)).toBeNull();
  });

  it('says nothing of an outdated check or a photo that something else hides', async () => {
    // `blocked_by` names the first obstacle only.
    await renderCards(
      one(),
      reviewState([
        reviewAd('av_1', {
          blocked_by: 'check_in_progress',
          reasons: [
            { code: 'photo_unverified' },
            { code: 'image_check_in_progress' },
            { code: 'check_outdated' },
          ],
        }),
      ])
    );
    const [card] = screen.getAllByTestId('ad-card');
    await within(card).findByText(/^Being checked/);
    expect(
      within(card).queryByText('The check found nothing wrong')
    ).toBeNull();
    expect(
      within(card).queryByRole('link', { name: 'Confirm the photo' })
    ).toBeNull();
  });

  it('folds the unsure checks and the facts away, and passes without opening them', async () => {
    const { card } = await renderOne({
      unsure: [found('text_readable'), found('brand_style')],
      facts: [
        {
          id: 'f1',
          statement: 'Schedule charging in the Acme Charge app',
          source_quote: 'Schedule charging from the Acme Charge app.',
          checked: false,
        },
        {
          id: 'f2',
          statement: 'IP55-rated enclosure',
          source_quote: 'An IP55-rated enclosure for outdoor installs.',
          checked: true,
        },
      ],
    });
    // The closed lines say how many.
    const unsure = await within(card).findByText(
      "The check wasn't sure about 2 things, so have a look"
    );
    const facts = within(card).getByText('Facts this ad uses (2)');
    for (const line of [unsure, facts]) {
      expect(line.tagName).toBe('SUMMARY');
      expect(line.closest('details')).not.toHaveAttribute('open');
      expect(line).toHaveClass('min-h-11');
    }
    const what = within(card).getByText('All text is clear and not cut off');
    expect(what).not.toBeVisible();
    const quote = within(card).getByText(
      'Read from: “An IP55-rated enclosure for outdoor installs.”'
    );
    expect(quote).not.toBeVisible();
    unsure.closest('details')!.open = true;
    facts.closest('details')!.open = true;
    expect(what).toBeVisible();
    expect(quote).toBeVisible();
    unsure.closest('details')!.open = false;
    facts.closest('details')!.open = false;

    const answer = held(mockGateway.passMarketingAd);
    fireEvent.click(button(card, PASS));
    // It shows at once.
    expect(button(card, 'Passed')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() =>
      expect(mockGateway.passMarketingAd).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        projectId: 'mp_secret',
        assetVersionId: 'av_1',
        body: {
          notice: 'pass_is_check',
          copy_hash: reviewAd('av_1').copy_hash,
          check_id: 'check_av_1',
        },
      })
    );
    await answer(ok(reviewState([reviewAd('av_1', { pass_state: 'counts' })])));
    expect(button(card, 'Passed')).toBeInTheDocument();
    // The old command, which checks nothing, is not used.
    expect(mockGateway.recordMarketingAdQc).not.toHaveBeenCalled();
  });

  it('passes an ad with a failed check', async () => {
    const { card } = await renderOne({ problems: [found('text_readable')] });
    await within(card).findByText("Some text can't be read");
    expect(button(card, PASS)).toBeEnabled();
    expect(button(card, PASS)).not.toHaveAttribute('aria-disabled');
    mockGateway.passMarketingAd.mockResolvedValue(
      ok(reviewState([reviewAd('av_1', { pass_state: 'counts' })]))
    );
    fireEvent.click(button(card, PASS));
    await waitFor(() =>
      expect(mockGateway.passMarketingAd).toHaveBeenCalledTimes(1)
    );
    expect(await within(card).findByText('Passed')).toBeInTheDocument();
  });

  it.each([
    [
      'needs_redo',
      'facts_changed',
      'This one has to be made again before it can pass',
      null,
    ],
    [
      'check_missing',
      'check_missing',
      'Not checked yet. It can pass once it has been checked',
      'Check · up to $0.02',
    ],
    [
      'check_in_progress',
      'check_in_progress',
      'Being checked. It can pass once the result is in',
      null,
    ],
    [
      'check_failed',
      'check_failed',
      "The check didn't finish. Check it again before passing",
      'Check again · up to $0.02',
    ],
    [
      'check_uncertain',
      'check_uncertain',
      "The check's result isn't known yet, so this can't pass for now. Look again in a little while",
      null,
    ],
    [
      'check_outdated',
      'check_outdated',
      'A fact it uses changed after the check, so it has to be made again',
      null,
    ],
    [
      'planning_in_progress',
      'facts_unverified',
      "AI is writing new ads. Pass this one when it's done",
      null,
    ],
  ] as const)(
    'says why each blocked ad cannot pass: %s',
    async (blockedBy, code, line, offer) => {
      // Passed before: a pass that no longer helps does not show (U4).
      const { card } = await renderOne({
        blocked_by: blockedBy,
        pass_state: 'confirm_again',
        reasons: [{ code }],
      });
      const why = await within(card).findByText(line);
      const pass = button(card, PASS);
      expect(lineOf(pass)).toBe(why);
      expect(pass).toHaveAttribute('aria-disabled', 'true');
      expect(pass).toHaveAttribute('aria-pressed', 'false');
      // It takes the focus but cannot be pressed, and looks it (U42).
      expect(pass).toHaveClass('cursor-not-allowed');
      expect(button(card, 'Reject')).not.toHaveClass('cursor-not-allowed');
      pass.focus();
      expect(pass).toHaveFocus();
      fireEvent.click(pass);
      expect(mockGateway.passMarketingAd).not.toHaveBeenCalled();
      expect(within(card).queryByText(/Confirm it again/)).toBeNull();
      // Rejecting is open to it.
      expect(button(card, 'Reject')).toBeEnabled();
      const checks = within(card).queryAllByRole('button', { name: /^Check/ });
      expect(checks.map((item) => item.textContent)).toEqual(
        offer ? [offer] : []
      );
    }
  );

  it('says to renew the photo when that is all an ad needs (U41)', async () => {
    const gone = {
      status: 'needs_redo' as const,
      photo_ids: ['ph_1'],
      reasons: [{ code: 'photo_unavailable' as const }],
    };
    const photos = (reason: 'expired' | 'withdrawn') => ({
      photos: [
        photo('ph_1', { status: 'unavailable', unavailable_reason: reason }),
      ],
    });
    const blocked: Partial<ReviewAd> = {
      blocked_by: 'needs_redo',
      reasons: [{ code: 'photo_unavailable' }],
    };
    const line =
      'The product photo it uses has expired. Renew it before this one can pass';
    const expired = await renderOne(blocked, one(gone, photos('expired')));
    const why = await within(expired.card).findByText(line);
    expect(lineOf(button(expired.card, PASS))).toBe(why);
    expect(within(expired.card).queryByText(/made again/)).toBeNull();
    expired.unmount();

    // Any other photo that is gone: only making the ad again helps.
    const withdrawn = await renderOne(blocked, one(gone, photos('withdrawn')));
    await within(withdrawn.card).findByText(/has to be made again/);
    expect(within(withdrawn.card).queryByText(line)).toBeNull();
  });

  it('confirms an old pass in place', async () => {
    const { card } = await renderOne({ pass_state: 'confirm_again' });
    const line = await within(card).findByText(
      'Passed before, but something has changed since. Confirm it again'
    );
    const confirm = button(card, 'Confirm pass');
    expect(confirm).toHaveAttribute('aria-pressed', 'false');
    expect(lineOf(confirm)).toBe(line);
    const passed = reviewState([
      reviewAd('av_1', { pass_state: 'counts', reasons: [] }),
    ]);
    mockGateway.passMarketingAd.mockResolvedValue(ok(passed));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(passed));
    fireEvent.click(confirm);
    expect(
      await within(card).findByRole('button', { name: 'Passed' })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(within(card).queryByText(/Confirm it again/)).toBeNull();
    await waitFor(() =>
      expect(mockGateway.passMarketingAd).toHaveBeenCalledTimes(1)
    );
  });

  it('links to the photo that is not confirmed', async () => {
    const reasons: ReviewAd['reasons'] = [{ code: 'photo_unverified' }];
    const line = "A product photo it uses isn't confirmed yet";
    const open = await renderOne({ reasons });
    await within(open.card).findByText(line);
    expect(
      within(open.card).getByRole('link', { name: 'Confirm the photo' })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/profile#product-photos');
    expect(button(open.card, PASS)).toBeEnabled();
    expect(button(open.card, PASS)).not.toHaveAttribute('aria-disabled');
    open.unmount();

    // It says so on a passed ad too: the pass does not settle the photo.
    const passed = await renderOne({ pass_state: 'counts', reasons });
    await within(passed.card).findByRole('button', { name: 'Passed' });
    expect(within(passed.card).getByText(line)).toBeInTheDocument();
    passed.unmount();

    // Not on an ad to make again: its photo no longer matters.
    const redo = await renderOne({
      blocked_by: 'needs_redo',
      reasons: [{ code: 'facts_changed' }, ...reasons],
    });
    await within(redo.card).findByText(/has to be made again/);
    expect(within(redo.card).queryByText(line)).toBeNull();
  });

  it('shows no internal ids', async () => {
    const detail = one({
      check: check('qc_1', [
        // What the model wrote for MarketAI, which may name anything.
        finding('combination_check_1', {
          description: '',
          rationale: 'combination_check_1 stands on f1 of mp_secret.',
          visual_evidence: 'Cites f1 beside the plug.',
          suggested_fix: 'Settle rendered_text_mismatch first.',
        }),
      ]),
    });
    const { container, card } = await renderOne(
      {
        problems: [found('combination_check_1'), found('product_fidelity')],
        unsure: [found('unheard_of'), found('facts_supported')],
        reasons: [
          { code: 'photo_unverified' },
          { code: 'findings_open', finding_ids: ['combination_check_1'] },
        ],
      },
      detail
    );
    await within(card).findByText("The product doesn't match its photo");
    for (const id of [
      'combination_check_1',
      'product_fidelity',
      'unheard_of',
      'facts_supported',
      'photo_unverified',
      'findings_open',
      'av_1',
      'f1',
      'mp_secret',
      'rendered_text_mismatch',
      // Not a word of the check's own reason, evidence or advice.
      'stands on',
      'beside the plug',
      'Settle',
    ])
      expect(container.textContent).not.toContain(id);
  });

  it("keeps the ideas' new words off an image made of the old ones", async () => {
    // The review gives the copy of the ad's place as it is now (#198).
    const { card } = await renderOne({
      blocked_by: 'needs_redo',
      headline: 'New words.',
      reasons: [{ code: 'ideas_changed' }],
    });
    await within(card).findByText(/has to be made again/);
    expect(within(card).queryByText('New words.')).toBeNull();
  });

  it('shows no review for an image being made or one that failed (U35)', async () => {
    await renderCards(ideasDetail());
    const cards = screen.getAllByTestId('ad-card');
    expect(cards).toHaveLength(6);
    await within(cards[0]).findByText('The check found nothing wrong');
    for (const card of cards.slice(4)) {
      expect(within(card).queryByText(/The check/)).toBeNull();
      expect(within(card).queryByRole('button', { name: PASS })).toBeNull();
    }
  });
});

describe('the check of one ad (#382)', () => {
  it('offers a check only where one can be asked for, and starts it at the number shown', async () => {
    const { card } = await renderOne(MISSING);
    const start = await within(card).findByRole('button', { name: CHECK });
    expect(start).toHaveTextContent('Check · up to $0.02');
    // The number is the review's: nothing was asked for it.
    expect(
      mockGateway.getMarketingIdeasChecksQuote.mock.calls.filter(
        ([params]) => params.assetVersionId
      )
    ).toEqual([]);
    mockGateway.startMarketingIdeasChecks.mockResolvedValue(ok(checking()));
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(checking()));
    const reads = mockGateway.getMarketingIdeasReview.mock.calls.length;
    const answer = held(mockGateway.getMarketingIdeasReview);
    fireEvent.click(start);
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        projectId: 'mp_secret',
        body: {
          execution_mode: 'byok',
          quote_hash: 'q'.repeat(64),
          asset_version_id: 'av_1',
        },
      })
    );
    expect(mockGateway.getMarketingIdeasChecksQuote).toHaveBeenLastCalledWith({
      workspaceSlug: 'acme',
      projectId: 'mp_secret',
      executionMode: 'byok',
      assetVersionId: 'av_1',
    });
    // Being checked as soon as the ideas say so, before the review is read.
    await within(card).findByText(/^Being checked/);
    expect(within(card).queryByRole('button', { name: CHECK })).toBeNull();
    // Read again because the ideas changed, and by nobody else.
    expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(
      reads + 1
    );
    await answer(
      ok(
        reviewState([
          reviewAd('av_1', { ...MISSING, blocked_by: 'check_in_progress' }),
        ])
      )
    );
    expect(within(card).getByText(/^Being checked/)).toBeInTheDocument();
  });

  it('shows a higher maximum first, and starts only at the next click', async () => {
    const { card } = await renderOne(MISSING);
    mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
      ok(checksQuote({ quantity: 1, maximum_cost: '0.05' }))
    );
    fireEvent.click(await within(card).findByRole('button', { name: CHECK }));
    const dearer = await within(card).findByRole('button', {
      name: 'Check · up to $0.05',
    });
    expect(
      within(card).getByText(/The button now shows the new maximum/)
    ).toBeInTheDocument();
    expect(mockGateway.startMarketingIdeasChecks).not.toHaveBeenCalled();

    mockGateway.startMarketingIdeasChecks.mockResolvedValue(ok(checking()));
    await waitFor(() => expect(dearer).toBeEnabled());
    fireEvent.click(dearer);
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalledTimes(1)
    );
  });

  it('does not stop for a difference the button would not show', async () => {
    const { card } = await renderOne(MISSING, one(), {
      check: {
        available: true,
        unavailable_reason: null,
        maximum_cost: '0.015',
      },
    });
    mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
      ok(checksQuote({ quantity: 1, maximum_cost: '0.018' }))
    );
    mockGateway.startMarketingIdeasChecks.mockResolvedValue(ok(checking()));
    fireEvent.click(
      await within(card).findByRole('button', { name: 'Check · up to $0.02' })
    );
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalledTimes(1)
    );
  });

  it('asks again when the quote changed under the click, and shows it', async () => {
    const { card } = await renderOne({
      ...MISSING,
      blocked_by: 'check_failed',
    });
    mockGateway.startMarketingIdeasChecks.mockResolvedValue(
      refused('checks_quote_changed')
    );
    mockGateway.getMarketingIdeasChecksQuote
      .mockResolvedValueOnce(
        ok(checksQuote({ quantity: 1, maximum_cost: '0.02' }))
      )
      .mockResolvedValue(
        ok(checksQuote({ quantity: 1, maximum_cost: '0.03' }))
      );
    fireEvent.click(
      await within(card).findByRole('button', {
        name: 'Check again · up to $0.02',
      })
    );
    expect(
      await within(card).findByRole('button', {
        name: 'Check again · up to $0.03',
      })
    ).toBeInTheDocument();
    expect(
      within(card).getByText(/What checking costs has changed/)
    ).toBeInTheDocument();
    expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalledTimes(1);
  });

  it('says why an ad cannot be checked, or reads again when nothing is left to check', async () => {
    const { card } = await renderOne(MISSING);
    mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
      ok(
        checksQuote({
          available: false,
          unavailable_reason: 'nothing_to_check',
          quantity: 0,
          maximum_cost: '0',
          asset_version_ids: [],
          skipped: [{ asset_version_id: 'av_1', code: 'output_unavailable' }],
        })
      )
    );
    const start = await within(card).findByRole('button', { name: CHECK });
    fireEvent.click(start);
    expect(
      await within(card).findByText(
        'This earlier creative has no downloadable file.'
      )
    ).toBeInTheDocument();

    // Somebody else started it: the page reads what there is now.
    mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
      ok(
        checksQuote({
          available: false,
          unavailable_reason: 'checks_in_progress',
          quantity: 0,
          maximum_cost: '0',
          asset_version_ids: [],
        })
      )
    );
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(checking()));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(
        reviewState([
          reviewAd('av_1', { ...MISSING, blocked_by: 'check_in_progress' }),
        ])
      )
    );
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    expect(await within(card).findByText(/^Being checked/)).toBeInTheDocument();
    expect(mockGateway.startMarketingIdeasChecks).not.toHaveBeenCalled();
  });

  it('says in place of the button why no check can be started, with the way to the limits', async () => {
    const { card } = await renderOne(MISSING, one(), {
      check: {
        available: false,
        unavailable_reason: 'budget_exceeded',
        maximum_cost: '0',
      },
    });
    expect(
      await within(card).findByText(/^Checking isn't available right now: /)
    ).toHaveTextContent("Workspace's spending limit");
    expect(within(card).getByTestId('spend-limit-link')).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: CHECK })).toBeNull();
  });

  it('says so when the start is refused', async () => {
    const { card } = await renderOne(MISSING);
    mockGateway.startMarketingIdeasChecks.mockResolvedValue(
      refused('checks_unavailable', { reason: 'credential_required' })
    );
    const start = await within(card).findByRole('button', { name: CHECK });
    fireEvent.click(start);
    expect(
      await within(card).findByText(/Checking needs your OpenAI key/)
    ).toBeInTheDocument();
  });

  it('checks an example image, or a version of one, as an example (U23)', async () => {
    const example = ad('av_0', 'c1', {
      check: { ...check('qc_0'), execution_mode: 'mock' },
    });
    const crop = ad('av_1', 'c1', {
      origin: 'image_edit',
      source_asset_version_id: 'av_0',
    });
    const detail = ideasDetail({ ads: [crop, example], pending: [] });
    // What a real check costs, or that there is none, is not its concern.
    await renderCards(
      detail,
      reviewState([reviewAd('av_1', MISSING), reviewAd('av_0')], {
        check: {
          available: false,
          unavailable_reason: 'credential_required',
          maximum_cost: '0',
        },
      })
    );
    const [card] = screen.getAllByTestId('ad-card');
    mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
      ok(
        checksQuote({ quantity: 1, maximum_cost: '0', execution_mode: 'mock' })
      )
    );
    mockGateway.startMarketingIdeasChecks.mockResolvedValue(ok(detail));
    fireEvent.click(
      await within(card).findByRole('button', { name: 'Check · up to $0.00' })
    );
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalledWith(
        expect.objectContaining({
          body: {
            execution_mode: 'mock',
            quote_hash: 'q'.repeat(64),
            asset_version_id: 'av_1',
          },
        })
      )
    );
    expect(mockGateway.getMarketingIdeasChecksQuote).toHaveBeenLastCalledWith(
      expect.objectContaining({ executionMode: 'mock', assetVersionId: 'av_1' })
    );
  });

  it('leaves to the first batch only the checks it still has to make (U21, U39)', async () => {
    const batch = (
      state: 'checking' | 'needs_attention' | 'failed',
      extra: Parameters<typeof ad>[2] = {}
    ) =>
      one(extra, {
        first_batch: {
          id: 'mfb_1',
          state,
          needs_attention: state === 'needs_attention',
          reason: null,
        },
      });
    const running = await renderOne(MISSING, batch('checking'));
    await within(running.card).findByText(/^Being checked/);
    expect(
      within(running.card).queryByRole('button', { name: /^Check/ })
    ).toBeNull();
    running.unmount();

    // Not one of its images, one whose check has ended, and one of a batch
    // that stopped: nobody else checks these.
    for (const [review, detail, name] of [
      [MISSING, batch('checking', { origin: 'uploaded' }), CHECK],
      [MISSING, batch('checking', { origin: 'image_edit' }), CHECK],
      [
        { ...MISSING, blocked_by: 'check_failed' },
        batch('checking', {
          check: { ...check('maqc_1'), state: 'failed' },
        }),
        /^Check again · up to/,
      ],
      [MISSING, batch('needs_attention'), CHECK],
      [MISSING, batch('failed'), CHECK],
    ] as const) {
      const view = await renderOne(review as Partial<ReviewAd>, detail);
      expect(
        await within(view.card).findByRole('button', { name })
      ).toBeEnabled();
      view.unmount();
    }
  });

  /** The BFF's own answer when FastAPI's did not come: nobody knows how it ended. */
  const noAnswer = (status: number, code: string) => {
    const answer = refused(code);
    return {
      ...answer,
      status,
      problem: { ...answer.problem, status, retryable: true },
    };
  };

  describe.each([
    {
      lost: 'the network',
      lose: (start: jest.Mock) => start.mockRejectedValue(new Error('gone')),
      sameAction: true,
    },
    // The gateway drops the idempotency key with every answer, so the start
    // that follows is another command: the quote's hash is what makes it safe.
    {
      lost: 'a 504 of the BFF',
      lose: (start: jest.Mock) =>
        start.mockResolvedValue(noAnswer(504, 'gateway_timeout')),
      sameAction: false,
    },
    {
      lost: 'a 502 of the BFF',
      lose: (start: jest.Mock) =>
        start.mockResolvedValue(noAnswer(502, 'domain_unavailable')),
      sameAction: false,
    },
  ])('when the answer to a start is lost: $lost', ({ lose, sameAction }) => {
    const LOST = /Couldn't confirm whether that went/;
    const DEARER = /What checking costs has changed/;
    const failed = () =>
      one({
        check: { ...check('maqc_1'), state: 'failed' },
        reasons: [{ code: 'check_failed' }],
      });
    const failedReview = () =>
      reviewState([
        reviewAd('av_1', {
          blocked_by: 'check_failed',
          check_id: null,
          reasons: [{ code: 'check_failed' }],
        }),
      ]);
    const quoted = (hash: string) =>
      mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
        ok(checksQuote({ quantity: 1, maximum_cost: '0.02', quote_hash: hash }))
      );
    const starts = () => mockGateway.startMarketingIdeasChecks.mock.calls;
    const bodies = () => starts().map(([params]) => params.body.quote_hash[0]);

    it('reads what became of it before the button can be pressed again', async () => {
      const { card } = await renderOne(MISSING);
      const start = await within(card).findByRole('button', { name: CHECK });
      quoted('a'.repeat(64));
      // It was admitted, and has failed since: another start is another check.
      lose(mockGateway.startMarketingIdeasChecks);
      mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(failedReview()));
      const answer = held(mockGateway.getMarketingIdeas);
      fireEvent.click(start);
      await waitFor(() => expect(starts()).toHaveLength(1));
      await act(async () => undefined);
      expect(start).toBeDisabled();
      fireEvent.click(start);

      quoted('b'.repeat(64));
      await answer(ok(failed()));
      const again = await within(card).findByRole('button', {
        name: /^Check again · up to/,
      });
      expect(
        within(card).getByText(/The check didn't finish/)
      ).toBeInTheDocument();
      // "It won't be done twice" is not true of this button.
      expect(within(card).queryByText(LOST)).toBeNull();
      expect(starts()).toHaveLength(1);

      // Pressed knowing that, it is a second check.
      await waitFor(() => expect(again).toBeEnabled());
      mockGateway.startMarketingIdeasChecks.mockResolvedValue(ok(checking()));
      fireEvent.click(again);
      await waitFor(() => expect(bodies()).toEqual(['a', 'b']));
    });

    it('sends the same start again, and no other one unseen', async () => {
      const { card } = await renderOne(MISSING);
      const start = await within(card).findByRole('button', { name: CHECK });
      quoted('a'.repeat(64));
      lose(mockGateway.startMarketingIdeasChecks);
      fireEvent.click(start);
      await within(card).findByText(LOST);
      await waitFor(() => expect(start).toBeEnabled());
      fireEvent.click(start);
      await waitFor(() => expect(starts()).toHaveLength(2));
      const [[first], [second]] = starts();
      expect(second.body).toEqual(first.body);
      expect(second.actionInstanceId === first.actionInstanceId).toBe(
        sameAction
      );
      await within(card).findByText(LOST);

      // Admitted only after the page had read, it has failed since.
      quoted('b'.repeat(64));
      mockGateway.getMarketingIdeas.mockResolvedValue(ok(failed()));
      mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(failedReview()));
      await waitFor(() => expect(start).toBeEnabled());
      fireEvent.click(start);
      const again = await within(card).findByRole('button', {
        name: /^Check again/,
      });
      await waitFor(() => expect(again).toBeEnabled());
      expect(starts()).toHaveLength(2);
      // It costs what it did: the line says that the check failed, no more.
      expect(within(card).queryByText(DEARER)).toBeNull();
    });

    it('does not forget it when the same start is refused', async () => {
      const { card } = await renderOne(MISSING);
      const start = await within(card).findByRole('button', { name: CHECK });
      quoted('a'.repeat(64));
      lose(mockGateway.startMarketingIdeasChecks);
      fireEvent.click(start);
      await within(card).findByText(LOST);
      await waitFor(() => expect(start).toBeEnabled());

      // The first one was still being worked on: it is admitted just before
      // the second, which is refused, and the page reads what there is.
      const reads = mockGateway.getMarketingIdeas.mock.calls.length;
      mockGateway.startMarketingIdeasChecks.mockResolvedValue(
        refused('checks_unavailable', { reason: 'checks_in_progress' })
      );
      fireEvent.click(start);
      await waitFor(() =>
        expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(reads + 1)
      );
      await waitFor(() => expect(start).toBeEnabled());
      expect(bodies()).toEqual(['a', 'a']);

      // That read came too early as well, and the check has failed since.
      quoted('b'.repeat(64));
      mockGateway.getMarketingIdeas.mockResolvedValue(ok(failed()));
      mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(failedReview()));
      fireEvent.click(start);
      await within(card).findByRole('button', { name: /^Check again/ });
      expect(bodies()).toEqual(['a', 'a']);
    });

    it('speaks of the cost only when the number on the button changed', async () => {
      const { card } = await renderOne(MISSING);
      const start = await within(card).findByRole('button', { name: CHECK });
      quoted('a'.repeat(64));
      lose(mockGateway.startMarketingIdeasChecks);
      fireEvent.click(start);
      await within(card).findByText(LOST);
      await waitFor(() => expect(start).toBeEnabled());

      // Nothing was admitted; something the check goes by has changed.
      quoted('b'.repeat(64));
      fireEvent.click(start);
      expect(
        await within(card).findByText(/This ad just changed/)
      ).toBeInTheDocument();
      expect(within(card).queryByText(DEARER)).toBeNull();
      expect(start).toHaveTextContent('Check · up to $0.02');
      expect(bodies()).toEqual(['a']);

      await waitFor(() => expect(start).toBeEnabled());
      mockGateway.startMarketingIdeasChecks.mockResolvedValue(ok(checking()));
      fireEvent.click(start);
      await waitFor(() => expect(bodies()).toEqual(['a', 'b']));
    });
  });

  it('leaves what a server error says of the checks of all the ads', async () => {
    await renderOne(MISSING);
    mockGateway.startMarketingIdeasChecks.mockResolvedValue(
      noAnswer(504, 'gateway_timeout')
    );
    fireEvent.click(
      await screen.findByRole('button', { name: /^Check 1 ad · up to/ })
    );
    expect(
      await screen.findByText('The service took too long to answer. Try again.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't confirm whether that went/)).toBeNull();
  });

  describe('the focus, once a check has started (U42)', () => {
    async function started(meanwhile: () => void) {
      const { card } = await renderOne(MISSING);
      const start = await within(card).findByRole('button', { name: CHECK });
      const answer = held(mockGateway.startMarketingIdeasChecks);
      mockGateway.getMarketingIdeas.mockResolvedValue(ok(checking()));
      start.focus();
      fireEvent.click(start);
      await waitFor(() =>
        expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalled()
      );
      meanwhile();
      await answer(ok(checking()));
      await within(card).findByText(/^Being checked/);
      return card;
    }

    it('goes to Pass, which stands where the check button was', async () => {
      const card = await started(() => undefined);
      expect(button(card, PASS)).toHaveFocus();
    });

    it('stays where the user has gone meanwhile', async () => {
      const card = await started(() =>
        screen.getAllByRole('button', { name: 'Edit' })[0].focus()
      );
      expect(button(card, 'Edit')).toHaveFocus();
    });
  });
});

describe('marks on their way (#382)', () => {
  const two = () =>
    ideasDetail({ ads: [ad('av_1', 'c1'), ad('av_2', 'c2')], pending: [] });

  it("keeps an ad's buttons off until its own mark is answered (U33)", async () => {
    await renderCards(two());
    const [first, second] = screen.getAllByTestId('ad-card');
    await waitFor(() => expect(button(first, PASS)).toBeEnabled());
    const answers: Array<(value: unknown) => void> = [];
    mockGateway.passMarketingAd.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve))
    );
    fireEvent.click(button(first, PASS));
    fireEvent.click(button(second, PASS));
    for (const card of [first, second]) {
      expect(button(card, 'Passed')).toBeDisabled();
      expect(button(card, 'Reject')).toBeDisabled();
    }
    // On the edit page of the same ad too.
    fireEvent.click(button(first, 'Edit'));
    const edit = await screen.findByTestId('edit-ad');
    expect(button(edit, 'Passed')).toBeDisabled();
    expect(button(edit, 'Reject')).toBeDisabled();
    fireEvent.click(button(edit, '← Back to the ad ideas'));

    const passed = reviewState([
      reviewAd('av_1', { pass_state: 'counts' }),
      reviewAd('av_2'),
    ]);
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(passed));
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0](ok(passed)));
    const cards = screen.getAllByTestId('ad-card');
    await waitFor(() => expect(button(cards[0], 'Reject')).toBeEnabled());
    // The other one still waits for its own.
    expect(button(cards[1], 'Reject')).toBeDisabled();
  });

  it('holds a reject back too, when the check before downloading leads to it', async () => {
    // An old pass still counts among the marks, so the way there is open.
    const findings = check('qc_1', [finding('text_readable')]);
    await renderCards(
      one({
        check: findings,
        reasons: [{ code: 'findings_open', finding_ids: ['text_readable'] }],
      }),
      reviewState([reviewAd('av_1', { pass_state: 'confirm_again' })]),
      { av_1: { state: 'passed' } }
    );
    const [card] = screen.getAllByTestId('ad-card');
    const answer = held(mockGateway.passMarketingAd);
    fireEvent.click(
      await within(card).findByRole('button', { name: 'Confirm pass' })
    );
    fireEvent.click(
      within(screen.getByTestId('ideas-qc-bar')).getByRole('button', {
        name: 'Download images only',
      })
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: /The product is drawn wrong/,
      })
    );
    const only = screen.getByRole('button', {
      name: "Reject only, don't redo",
    });
    expect(only).toBeDisabled();
    await answer(ok(reviewState([reviewAd('av_1', { pass_state: 'counts' })])));
    expect(only).toBeEnabled();
  });

  it('reads the review again after a reject, before it goes back (U25)', async () => {
    await renderCards(two());
    const [first] = screen.getAllByTestId('ad-card');
    await waitFor(() => expect(button(first, PASS)).toBeEnabled());
    fireEvent.click(button(first, 'Reject'));
    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: /The product is drawn wrong/,
      })
    );
    mockGateway.recordMarketingAdQc.mockResolvedValue(
      ok(
        qcState(two(), {
          av_1: { state: 'rejected', reasons: ['product_wrong'] },
        })
      )
    );
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(
        qcState(two(), {
          av_1: { state: 'rejected', reasons: ['product_wrong'] },
        })
      )
    );
    const reads = mockGateway.getMarketingIdeasReview.mock.calls.length;
    const answer = held(mockGateway.getMarketingIdeasReview);
    fireEvent.click(
      screen.getByRole('button', { name: "Reject only, don't redo" })
    );
    await waitFor(() =>
      expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(
        reads + 1
      )
    );
    expect(screen.getByTestId('qc-reject')).toBeInTheDocument();
    await answer(
      ok(
        reviewState([
          reviewAd('av_1', {
            pass_state: 'rejected',
            reasons: [{ code: 'rejected' }],
          }),
          reviewAd('av_2'),
        ])
      )
    );
    await waitFor(() => expect(screen.queryByTestId('qc-reject')).toBeNull());
    const [back] = screen.getAllByTestId('ad-card');
    expect(button(back, 'Rejected')).toBeEnabled();
    expect(
      within(back).getByText(/The product is drawn wrong/)
    ).toBeInTheDocument();
    // Changing one's mind takes no step in between.
    expect(button(back, PASS)).toBeEnabled();
  });

  it('goes back after a saved reject even when the review cannot be read again', async () => {
    await renderCards(two());
    const [first] = screen.getAllByTestId('ad-card');
    await waitFor(() => expect(button(first, PASS)).toBeEnabled());
    fireEvent.click(button(first, 'Reject'));
    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: /The product is drawn wrong/,
      })
    );
    const rejected = ok(
      qcState(two(), {
        av_1: { state: 'rejected', reasons: ['product_wrong'] },
      })
    );
    mockGateway.recordMarketingAdQc.mockResolvedValue(rejected);
    mockGateway.listMarketingIdeasQc.mockResolvedValue(rejected);
    mockGateway.getMarketingIdeasReview.mockRejectedValue(new Error('offline'));
    fireEvent.click(
      screen.getByRole('button', { name: "Reject only, don't redo" })
    );
    await waitFor(() => expect(screen.queryByTestId('qc-reject')).toBeNull());
    const [back] = screen.getAllByTestId('ad-card');
    expect(button(back, 'Rejected')).toBeInTheDocument();
    expect(
      await screen.findByText(/We couldn't load what the check found/)
    ).toBeInTheDocument();
    expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledTimes(1);
  });

  it('says the review could not be read, and reads it again (U34)', async () => {
    mockGateway.getMarketingIdeasReview.mockReset();
    const failing = refused('workspace_unavailable');
    const detail = one();
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(failing);
    render(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    const bar = await screen.findByTestId('ideas-qc-bar');
    const line = /We couldn't load what the check found/;
    expect(await within(bar).findByText(line)).toHaveAttribute('role', 'alert');
    const [card] = screen.getAllByTestId('ad-card');
    expect(button(card, PASS)).toBeDisabled();
    // A reject does not need the review.
    await waitFor(() => expect(button(card, 'Reject')).toBeEnabled());

    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviewState([reviewAd('av_1')]))
    );
    fireEvent.click(within(bar).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(button(card, PASS)).toBeEnabled());
    expect(within(bar).queryByText(line)).toBeNull();
  });

  it('says the latest version is shown only once it is', async () => {
    const { card } = await renderOne();
    const bar = screen.getByTestId('ideas-qc-bar');
    await waitFor(() => expect(button(card, PASS)).toBeEnabled());
    mockGateway.passMarketingAd.mockResolvedValue(refused('ad_changed'));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      refused('workspace_unavailable')
    );
    fireEvent.click(button(card, PASS));
    await within(bar).findByText(/We couldn't load what the check found/);
    await waitFor(() => expect(button(card, 'Reject')).toBeEnabled());
    const changed = /This ad just changed/;
    expect(screen.queryByText(changed)).toBeNull();

    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviewState([reviewAd('av_1', { headline: 'Newer words.' })]))
    );
    fireEvent.click(within(bar).getByRole('button', { name: 'Try again' }));
    expect(await within(bar).findByText(changed)).toBeInTheDocument();
    expect(within(card).getByText('Newer words.')).toBeInTheDocument();
  });

  it('waits to pass while the review is read for the first time', async () => {
    const detail = one();
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    const answer = held(mockGateway.getMarketingIdeasReview);
    render(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    const [card] = await screen.findAllByTestId('ad-card');
    await waitFor(() => expect(button(card, 'Reject')).toBeEnabled());
    expect(button(card, PASS)).toBeDisabled();
    await answer(ok(reviewState([reviewAd('av_1')])));
    expect(button(card, PASS)).toBeEnabled();
  });
});

describe('the card while the switch is off (#382)', () => {
  it('keeps the old card, and asks for no review', async () => {
    env.passIsCheckEnabled = false;
    const detail = one({
      check: check('qc_1', [finding('text_readable')]),
      reasons: [{ code: 'findings_open', finding_ids: ['text_readable'] }],
    });
    await renderCards(detail);
    const [card] = screen.getAllByTestId('ad-card');
    expect(within(card).getByText('1 thing to look at:')).toBeInTheDocument();
    expect(within(card).queryByText(/Facts this ad uses/)).toBeNull();
    mockGateway.recordMarketingAdQc.mockResolvedValue(
      ok(qcState(detail, { av_1: { state: 'passed' } }))
    );
    fireEvent.click(button(card, PASS));
    await waitFor(() =>
      expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledTimes(1)
    );
    expect(mockGateway.getMarketingIdeasReview).not.toHaveBeenCalled();
    expect(mockGateway.passMarketingAd).not.toHaveBeenCalled();
  });

  it('leaves the look of a Pass button that waits for a redo', async () => {
    env.passIsCheckEnabled = false;
    await renderCards(
      one({ status: 'needs_redo', reasons: [{ code: 'facts_changed' }] })
    );
    const [card] = screen.getAllByTestId('ad-card');
    await waitFor(() => expect(button(card, 'Reject')).toBeEnabled());
    const pass = button(card, PASS);
    expect(pass).toHaveAttribute('aria-disabled', 'true');
    expect(pass.className).toBe(button(card, 'Reject').className);
  });
});
