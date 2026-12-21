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
import { IdeasPage } from '@/components/ideas/IdeasPage';
import env from '@/lib/env';
import { redoNote } from '@/lib/ideas/qc';
import {
  ad,
  generationCapabilities,
  ideasDetail,
  imageQuote,
  plannerCapabilities,
  product,
  qcState,
  reviewAd,
  reviewState,
} from './fixtures';

/**
 * The reject screen (test ladder, design §5.2): why, one sentence, then
 * reject only or reject and redo. Redo records the reject first and only then
 * submits the paid run.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({ asPath: '/w/acme/p/prod_home/ideas', query: {} }),
}));
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
const mockGateway = {
  getMarketingIdeas: jest.fn(),
  getMarketingFirstBatch: jest.fn(),
  resumeMarketingFirstBatch: jest.fn(),
  getMarketingCapabilities: jest.fn(),
  getGenerationCapabilities: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
  recordMarketingAdQc: jest.fn(),
  prepareMarketingIdeasFeedback: jest.fn(),
  getGenerationDraft: jest.fn(),
  createGenerationPreview: jest.fn(),
  submitGenerationRun: jest.fn(),
  getMarketingIdeasReview: jest.fn(),
  getMarketingIdeasImageQuote: jest.fn(),
  startMarketingIdeasImage: jest.fn(),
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
jest.mock('@/hooks/products/useWorkspaceProducts', () => ({
  useWorkspaceProducts: () => ({ refresh: jest.fn() }),
}));

function ok<T>(data: T, status = 200) {
  const kind = status === 201 ? 'created' : status === 202 ? 'accepted' : 'ok';
  return { kind, status, data, meta: {} };
}
function refused(code: string, status = 409) {
  return {
    kind: 'problem' as const,
    status,
    problem: {
      type: 'about:blank',
      title: 'Refused',
      status,
      detail: '',
      instance: '',
      code,
      trace_id: 't',
      retryable: false,
      field_errors: [],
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

const REASON = {
  product: /The product is drawn wrong/,
  claim: /The image says something your facts don't back up/,
  text: /The text on the image is wrong/,
  other: /^Other$/,
};
const SENTENCE = 'Add a sentence (optional)';
const ONLY = "Reject only, don't redo";

async function openReject(
  detail = ideasDetail(),
  { settings = true }: { settings?: boolean } = {}
) {
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
  mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
  if (!settings)
    mockGateway.getGenerationCapabilities.mockResolvedValue(
      ok({ ...generationCapabilities(), provider_options: [] })
    );
  const view = render(
    <Fresh>
      <IdeasPage product={product()} />
    </Fresh>
  );
  const buttons = await screen.findAllByRole('button', { name: 'Reject' });
  fireEvent.click(buttons[0]);
  await screen.findByRole('heading', { level: 1, name: 'Reject this one' });
  return view;
}

const only = () => screen.getByRole('button', { name: ONLY });
const redo = () => screen.queryByRole('button', { name: 'Reject and redo' });

function quoteMocks() {
  mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue(
    ok(
      {
        id: 'mfd_1',
        project_id: 'mp_secret',
        draft_id: 'gd_1',
        source_asset_version_id: 'av_1',
        combination_id: 'c1',
        kind: 'correction',
        finding_ids: [],
      },
      201
    )
  );
  mockGateway.getGenerationDraft.mockResolvedValue(
    ok({ id: 'gd_1', revision: 2 })
  );
  mockGateway.createGenerationPreview.mockResolvedValue(
    ok(
      {
        id: 'gp_1',
        preview_hash: 'ph_1',
        draft_revision: 2,
        maximum_cost: { amount: '0.06', currency: 'USD' },
      },
      201
    )
  );
  mockGateway.submitGenerationRun.mockResolvedValue({
    kind: 'accepted',
    status: 202,
    data: { operation_id: 'op_1', generation_run_id: 'run_1' },
    meta: {},
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  window.scrollTo = jest.fn();
  env.testLadderEnabled = true;
  mockGateway.getMarketingCapabilities.mockResolvedValue(
    ok(plannerCapabilities())
  );
  mockGateway.getGenerationCapabilities.mockResolvedValue(
    ok(generationCapabilities())
  );
  mockGateway.recordMarketingAdQc.mockImplementation(async () =>
    ok(qcState(ideasDetail(), { av_1: { state: 'rejected' } }))
  );
});
afterEach(() => {
  env.testLadderEnabled = false;
});

describe('QcReject: the form', () => {
  it('keeps both actions off until a reason is chosen, and Other needs a sentence', async () => {
    await openReject();
    expect(only()).toBeDisabled();
    expect(redo()).toBeDisabled();
    fireEvent.click(screen.getByLabelText(REASON.other));
    expect(only()).toBeDisabled();
    expect(redo()).toBeDisabled();
    expect(
      screen.getByText('You chose Other: say why in a sentence.')
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(SENTENCE), {
      target: { value: '   ' },
    });
    expect(only()).toBeDisabled();
    fireEvent.change(screen.getByLabelText(SENTENCE), {
      target: { value: 'Wrong plug' },
    });
    expect(only()).toBeEnabled();
    expect(redo()).toBeEnabled();
    expect(
      screen.queryByText('You chose Other: say why in a sentence.')
    ).toBeNull();
  });

  it('limits the sentence to 500 characters and gives each reason a tap area', async () => {
    await openReject();
    expect(screen.getByLabelText(SENTENCE)).toHaveAttribute('maxlength', '500');
    expect(screen.getAllByRole('checkbox')).toHaveLength(5);
    const label = screen.getByLabelText(REASON.product).closest('label');
    expect(label?.className).toContain('min-h-11');
  });

  it('shows the picture and a way back to the ideas', async () => {
    await openReject();
    expect(screen.getByRole('img')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: '← Back to the ad ideas' })
    );
    expect(
      (await screen.findAllByRole('button', { name: 'Reject' })).length
    ).toBeGreaterThan(0);
    expect(mockGateway.recordMarketingAdQc).not.toHaveBeenCalled();
  });
});

describe('QcReject: reject only', () => {
  it('sends the reasons and the trimmed sentence, then goes back', async () => {
    await openReject();
    // Chosen out of order: sent in the page's order.
    fireEvent.click(screen.getByLabelText(REASON.text));
    fireEvent.click(screen.getByLabelText(REASON.product));
    fireEvent.change(screen.getByLabelText(SENTENCE), {
      target: { value: '  Plug is round  ' },
    });
    fireEvent.click(only());
    await waitFor(() =>
      expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        projectId: 'mp_secret',
        assetVersionId: 'av_1',
        body: {
          decision: 'rejected',
          reasons: ['product_wrong', 'text_wrong'],
          note: 'Plug is round',
        },
      })
    );
    expect(
      (await screen.findAllByRole('button', { name: 'Reject' })).length
    ).toBeGreaterThan(0);
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    expect(mockGateway.prepareMarketingIdeasFeedback).not.toHaveBeenCalled();
  });

  it('stays on the screen and says so when the mark is not saved', async () => {
    await openReject();
    mockGateway.recordMarketingAdQc.mockResolvedValue(refused('ad_not_found'));
    fireEvent.click(screen.getByLabelText(REASON.claim));
    fireEvent.click(only());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Reject this one' })
    ).toBeInTheDocument();
    expect(only()).toBeEnabled();
  });
});

describe('QcReject: reject and redo', () => {
  it('quotes first with the composed note, records the reject, then submits', async () => {
    await openReject();
    quoteMocks();
    fireEvent.click(screen.getByLabelText(REASON.product));
    fireEvent.change(screen.getByLabelText(SENTENCE), {
      target: { value: ' Make the plug square ' },
    });
    fireEvent.click(redo()!);
    const confirm = await screen.findByRole('button', {
      name: 'Reject and redo · up to $0.06',
    });
    expect(mockGateway.prepareMarketingIdeasFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'mp_secret',
        body: {
          asset_version_id: 'av_1',
          note: redoNote(['product_wrong'], 'Make the plug square'),
          provider: 'openai',
          model: 'image-model',
        },
      })
    );
    // Nothing recorded or spent before the second click.
    expect(mockGateway.recordMarketingAdQc).not.toHaveBeenCalled();
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockGateway.submitGenerationRun).toHaveBeenCalledWith(
        expect.objectContaining({
          ifMatch: 2,
          body: { preview_id: 'gp_1', preview_hash: 'ph_1' },
        })
      )
    );
    expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledWith(
      expect.objectContaining({
        assetVersionId: 'av_1',
        body: {
          decision: 'rejected',
          reasons: ['product_wrong'],
          note: 'Make the plug square',
        },
      })
    );
    // Recorded before it was submitted.
    expect(
      mockGateway.recordMarketingAdQc.mock.invocationCallOrder[0]
    ).toBeLessThan(mockGateway.submitGenerationRun.mock.invocationCallOrder[0]);
    // Nothing is left to do here (#377): back on the ideas, where the new
    // image shows as being made.
    await screen.findByRole('heading', { level: 2, name: /claims/ });
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Reject this one' })
    ).toBeNull();
  });

  it('submits nothing when the reject is not recorded, and keeps the button', async () => {
    await openReject();
    quoteMocks();
    mockGateway.recordMarketingAdQc.mockResolvedValue(refused('ad_not_found'));
    fireEvent.click(screen.getByLabelText(REASON.claim));
    fireEvent.click(redo()!);
    const confirm = await screen.findByRole('button', {
      name: 'Reject and redo · up to $0.06',
    });
    fireEvent.click(confirm);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Reject and redo · up to $0.06' })
    ).toBeEnabled();
  });

  it('forgets the quote when the reasons or the sentence change', async () => {
    await openReject();
    quoteMocks();
    fireEvent.click(screen.getByLabelText(REASON.product));
    fireEvent.click(redo()!);
    await screen.findByRole('button', {
      name: 'Reject and redo · up to $0.06',
    });
    fireEvent.click(screen.getByLabelText(REASON.text));
    expect(
      screen.queryByRole('button', { name: 'Reject and redo · up to $0.06' })
    ).toBeNull();
    expect(redo()).toBeEnabled();
    fireEvent.click(redo()!);
    await screen.findByRole('button', {
      name: 'Reject and redo · up to $0.06',
    });
    fireEvent.change(screen.getByLabelText(SENTENCE), {
      target: { value: 'More' },
    });
    expect(
      screen.queryByRole('button', { name: 'Reject and redo · up to $0.06' })
    ).toBeNull();
    expect(mockGateway.prepareMarketingIdeasFeedback).toHaveBeenCalledTimes(2);
  });

  it('says to write the sentence in English or the ad language when the price is refused for its language (#344)', async () => {
    await openReject();
    quoteMocks();
    mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue(
      refused('feedback_note_language_mismatch', 422)
    );
    fireEvent.click(screen.getByLabelText(REASON.other));
    fireEvent.change(screen.getByLabelText(SENTENCE), {
      target: { value: '换成黑色的' },
    });
    fireEvent.click(redo()!);
    const alert = await screen.findByText(
      "What you wrote goes to the image model as written, so write it in English or the ad's language, then try again."
    );
    expect(alert).toHaveAttribute('role', 'alert');
    // The shared copy speaks of a saved review note this screen does not have.
    expect(screen.getByTestId('qc-reject')).not.toHaveTextContent(
      /saved review/i
    );
    expect(mockGateway.recordMarketingAdQc).not.toHaveBeenCalled();
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    // Rewritten in English, the price is asked again.
    quoteMocks();
    fireEvent.change(screen.getByLabelText(SENTENCE), {
      target: { value: 'Make it black' },
    });
    fireEvent.click(redo()!);
    await screen.findByRole('button', {
      name: 'Reject and redo · up to $0.06',
    });
  });
});

describe('QcReject: when it cannot be redone', () => {
  const UPLOADED =
    "This is an image you uploaded, so it can't be redone here; you can reject it only.";
  const NO_MODEL =
    "No image model is set up, so it can't be redone here; you can reject it only.";
  const CHANGED =
    "A fact it cites was removed or the claims changed, so it can't be redone here; you can reject it only.";

  async function expectOnlyReject(why: string) {
    expect(await screen.findByText(why)).toBeInTheDocument();
    expect(redo()).toBeNull();
    fireEvent.click(screen.getByLabelText(REASON.claim));
    expect(only()).toBeEnabled();
  }

  it('offers only reject for an uploaded image, and says it is an upload', async () => {
    await openReject(
      ideasDetail({
        ads: [ad('av_1', 'c1', { origin: 'uploaded' }), ad('av_2', 'c2')],
        pending: [],
      })
    );
    await expectOnlyReject(UPLOADED);
  });

  it('offers only reject when no image settings are available, and says no model is set up', async () => {
    await openReject(ideasDetail(), { settings: false });
    await expectOnlyReject(NO_MODEL);
  });

  it('offers only reject when the claim names a deleted fact, and says why', async () => {
    const detail = ideasDetail();
    detail.ideas = {
      ...detail.ideas!,
      angles: detail.ideas!.angles.map((angle) =>
        angle.id === 'a1' ? { ...angle, fact_ids: ['f1', 'f9'] } : angle
      ),
    };
    await openReject(detail);
    await expectOnlyReject(CHANGED);
  });

  it('offers only reject when the ideas changed since, and says why', async () => {
    await openReject(
      ideasDetail({
        ads: [
          ad('av_1', 'c1', {
            status: 'needs_redo',
            reasons: [{ code: 'ideas_changed', fact_ids: [], finding_ids: [] }],
          }),
        ],
        pending: [],
      })
    );
    await expectOnlyReject(CHANGED);
  });

  it('says nothing about it while the image settings are still loading', async () => {
    mockGateway.getGenerationCapabilities.mockReturnValue(
      new Promise(() => {})
    );
    await openReject();
    for (const why of [UPLOADED, NO_MODEL, CHANGED])
      expect(screen.queryByText(why)).toBeNull();
    expect(screen.queryByText(/can't be redone here/)).toBeNull();
  });

  it('can still be rejected alone', async () => {
    await openReject(ideasDetail(), { settings: false });
    fireEvent.click(screen.getByLabelText(REASON.text));
    fireEvent.click(only());
    await waitFor(() =>
      expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { decision: 'rejected', reasons: ['text_wrong'], note: '' },
        })
      )
    );
    expect(within(document.body).queryByText(/Started/)).toBeNull();
  });
});

describe('QcReject: while something is on its way', () => {
  const CONFIRM = 'Reject and redo · up to $0.06';

  it('cannot be confirmed while "Reject only" is saving', async () => {
    await openReject();
    quoteMocks();
    fireEvent.click(screen.getByLabelText(REASON.claim));
    fireEvent.click(redo()!);
    const confirm = await screen.findByRole('button', { name: CONFIRM });
    let answer: (value: unknown) => void = () => undefined;
    mockGateway.recordMarketingAdQc.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    fireEvent.click(only());
    await waitFor(() => expect(confirm).toBeDisabled());
    fireEvent.click(confirm);
    expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledTimes(1);
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    answer(ok(qcState(ideasDetail(), { av_1: { state: 'rejected' } })));
  });

  it('holds the reasons and the sentence still while the price is being asked', async () => {
    await openReject();
    quoteMocks();
    let answer: (value: unknown) => void = () => undefined;
    mockGateway.prepareMarketingIdeasFeedback.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    fireEvent.click(screen.getByLabelText(REASON.product));
    fireEvent.click(redo()!);
    await waitFor(() =>
      expect(screen.getByLabelText(REASON.product)).toBeDisabled()
    );
    for (const box of screen.getAllByRole('checkbox'))
      expect(box).toBeDisabled();
    expect(screen.getByLabelText(SENTENCE)).toBeDisabled();
    answer({ kind: 'refused', problem: refused('ad_not_found').problem });
    await waitFor(() =>
      expect(screen.getByLabelText(REASON.product)).toBeEnabled()
    );
    expect(screen.getByLabelText(SENTENCE)).toBeEnabled();
  });

  it('does not submit when the reject got no answer, and says it could not confirm', async () => {
    await openReject();
    quoteMocks();
    mockGateway.recordMarketingAdQc.mockResolvedValue({
      kind: 'uncertain',
      status: 0,
      meta: {},
    });
    fireEvent.click(screen.getByLabelText(REASON.claim));
    fireEvent.click(redo()!);
    fireEvent.click(await screen.findByRole('button', { name: CONFIRM }));
    expect(
      await screen.findByText("We couldn't confirm this review. Click again.")
    ).toBeInTheDocument();
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: CONFIRM })).toBeEnabled();
  });

  it('records again with the same key on a second confirm, and only then submits', async () => {
    await openReject();
    quoteMocks();
    mockGateway.recordMarketingAdQc.mockResolvedValueOnce({
      kind: 'uncertain',
      status: 0,
      meta: {},
    });
    fireEvent.click(screen.getByLabelText(REASON.claim));
    fireEvent.click(redo()!);
    fireEvent.click(await screen.findByRole('button', { name: CONFIRM }));
    await screen.findByRole('alert');
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: CONFIRM }));
    await waitFor(() =>
      expect(mockGateway.submitGenerationRun).toHaveBeenCalledTimes(1)
    );
    const [first, second] = mockGateway.recordMarketingAdQc.mock.calls;
    expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledTimes(2);
    expect(second[0].actionInstanceId).toBe(first[0].actionInstanceId);
    expect(second[0].body).toEqual(first[0].body);
    expect(
      mockGateway.recordMarketingAdQc.mock.invocationCallOrder[1]
    ).toBeLessThan(mockGateway.submitGenerationRun.mock.invocationCallOrder[0]);
  });
});

describe('QcReject: passing is checking (#383)', () => {
  const CONFIRM = 'Reject and redo · up to $0.16 (check included)';
  const DEARER = 'Reject and redo · up to $0.21 (check included)';
  const STALE = "We couldn't load the latest. This is what we read before";
  const started = {
    kind: 'accepted',
    status: 202,
    data: { operation_id: 'op_1', generation_run_id: 'run_1', checked: true },
    meta: {},
  };

  /** The reject screen of the first ad, at the number of its redo. */
  async function quoted() {
    await openReject();
    quoteMocks();
    fireEvent.click(screen.getByLabelText(REASON.claim));
    fireEvent.click(redo()!);
    return screen.findByRole('button', { name: CONFIRM });
  }

  /** The server has another quote for the same preview by the time it is confirmed. */
  async function changed() {
    const confirm = await quoted();
    mockGateway.startMarketingIdeasImage.mockResolvedValueOnce(
      refused('image_quote_changed')
    );
    mockGateway.getMarketingIdeasImageQuote.mockResolvedValue(
      ok(imageQuote({ maximum_cost: '0.21', quote_hash: 'j'.repeat(64) }))
    );
    fireEvent.click(confirm);
    return screen.findByRole('button', { name: DEARER });
  }

  beforeEach(() => {
    env.passIsCheckEnabled = true;
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(
        reviewState(
          ideasDetail().ads.map((item) => reviewAd(item.asset_version_id))
        )
      )
    );
    mockGateway.getMarketingIdeasImageQuote.mockResolvedValue(
      ok(imageQuote({ image_maximum_cost: '0.06', maximum_cost: '0.16' }))
    );
    mockGateway.startMarketingIdeasImage.mockResolvedValue(started);
  });
  afterEach(() => {
    env.passIsCheckEnabled = false;
  });

  it('confirms what the image and its check cost together, once the reject is recorded', async () => {
    fireEvent.click(await quoted());
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasImage).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        ifMatch: 2,
        projectId: 'mp_secret',
        body: {
          preview_id: 'gp_1',
          preview_hash: 'ph_1',
          quote_hash: 'i'.repeat(64),
        },
      })
    );
    expect(
      mockGateway.recordMarketingAdQc.mock.invocationCallOrder[0]
    ).toBeLessThan(
      mockGateway.startMarketingIdeasImage.mock.invocationCallOrder[0]
    );
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    await screen.findByRole('heading', { level: 2, name: /claims/ });
  });

  it('records the reject once, though the quote changed before the redo was started', async () => {
    const dearer = await changed();
    expect(
      screen.getByText(/^The cost or the automatic check changed\./)
    ).toBeInTheDocument();
    expect(mockGateway.startMarketingIdeasImage).toHaveBeenCalledTimes(1);
    fireEvent.click(dearer);
    await screen.findByRole('heading', { level: 2, name: /claims/ });
    expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledTimes(1);
    const [first, second] = mockGateway.startMarketingIdeasImage.mock.calls.map(
      ([sent]) => sent
    );
    expect(second.body).toEqual({
      ...first.body,
      quote_hash: 'j'.repeat(64),
    });
    expect(second.actionInstanceId).not.toBe(first.actionInstanceId);
    // The same preview: nothing was drafted or previewed again.
    expect(mockGateway.createGenerationPreview).toHaveBeenCalledTimes(1);
  });

  it('records other reasons when they were chosen after that', async () => {
    await changed();
    fireEvent.click(screen.getByLabelText(REASON.text));
    expect(screen.queryByRole('button', { name: DEARER })).toBeNull();
    fireEvent.click(redo()!);
    fireEvent.click(await screen.findByRole('button', { name: DEARER }));
    await screen.findByRole('heading', { level: 2, name: /claims/ });
    expect(
      mockGateway.recordMarketingAdQc.mock.calls.map(
        ([sent]) => sent.body.reasons
      )
    ).toEqual([['unsupported_claim'], ['unsupported_claim', 'text_wrong']]);
  });

  it('says why the redo is held when the page could not be read again, and reads it', async () => {
    const confirm = await quoted();
    expect(screen.queryByText(STALE)).toBeNull();
    // Recording the reject reads the ideas again.
    mockGateway.getMarketingIdeas.mockResolvedValue(
      refused('gateway_timeout', 504)
    );
    mockGateway.startMarketingIdeasImage.mockResolvedValue(
      refused('budget_exceeded')
    );
    fireEvent.click(confirm);
    expect(await screen.findByText(STALE)).toHaveAttribute('role', 'alert');
    await waitFor(() => expect(redo()).toBeDisabled());
    // Rejecting alone costs nothing and is not held.
    expect(only()).toBeEnabled();

    mockGateway.getMarketingIdeas.mockResolvedValue(ok(ideasDetail()));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(STALE)).toBeNull());
    expect(redo()).toBeEnabled();
  });

  it('says nothing of a review that could not be read: no button here waits for it', async () => {
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      refused('gateway_timeout', 504)
    );
    await openReject();
    fireEvent.click(screen.getByLabelText(REASON.claim));
    await waitFor(() => expect(redo()).toBeEnabled());
    expect(
      screen.queryByText(/We couldn't load what the check found/)
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});
