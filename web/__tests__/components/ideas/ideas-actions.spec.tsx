/**
 * @jest-environment jsdom
 */
import { useEffect, type ReactNode } from 'react';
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
import {
  ad,
  checksQuote,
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
 * The buttons S8 left out of the ideas page (#196, #201): another claim and
 * another way of telling at the planner's maximum, the user's own image,
 * making or retrying an image at the preview's maximum, checking new images
 * at the checks quote's maximum, image settings and guiding questions.
 */
jest.mock('next/router', () => ({
  useRouter: () => ({ asPath: '/w/acme/p/prod_home/ideas', query: {} }),
}));
let mockRole: string | undefined;
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: mockRole },
  }),
}));
const mockGateway = {
  getMarketingIdeas: jest.fn(),
  setMarketingAdKept: jest.fn(),
  getMarketingFirstBatch: jest.fn(),
  resumeMarketingFirstBatch: jest.fn(),
  getMarketingCapabilities: jest.fn(),
  getGenerationCapabilities: jest.fn(),
  getMarketingIdeasChecksQuote: jest.fn(),
  startMarketingIdeasChecks: jest.fn(),
  startMarketingIdeasPlanning: jest.fn(),
  prepareMarketingIdeasGeneration: jest.fn(),
  getGenerationDraft: jest.fn(),
  createGenerationPreview: jest.fn(),
  submitGenerationRun: jest.fn(),
  placeMarketingIdeasUpload: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
  getMarketingIdeasReview: jest.fn(),
  prepareMarketingIdeasFeedback: jest.fn(),
  recordMarketingAdQc: jest.fn(),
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
    preview: { error: null, mutate: jest.fn() },
    onImageError: jest.fn(),
  }),
}));
jest.mock('@/components/workspace/ImageSelectionCanvas', () => ({
  CHECKERBOARD: {},
  ImageSelectionCanvas: ({
    onLoad,
  }: {
    onLoad?: (size: { width: number; height: number }) => void;
  }) => {
    useEffect(() => onLoad?.({ width: 1024, height: 1280 }), [onLoad]);
    return <div data-testid="canvas" />;
  },
}));
jest.mock('@/lib/domain-client/upload-deps', () => ({
  useBlobTransferClient: () => ({ downloadBlob: jest.fn() }),
}));
jest.mock('@/hooks/products/useWorkspaceProducts', () => ({
  useWorkspaceProducts: () => ({ refresh: jest.fn() }),
}));
const mockUpload = {
  phase: 'idle' as string,
  creatives: [] as unknown[],
  uploadProgress: null,
  problem: null,
  confirming: null,
  submit: jest.fn(),
  openPending: jest.fn(),
  confirm: jest.fn(),
  reset: jest.fn(),
};
jest.mock('@/hooks/external-creatives/useExternalCreatives', () => ({
  useExternalCreatives: () => mockUpload,
}));

/** A domain answer as the gateway gives it: 200 `ok`, 201 `created`, 202 `accepted`. */
function ok<T>(data: T, status = 200) {
  const kind = status === 201 ? 'created' : status === 202 ? 'accepted' : 'ok';
  return { kind, status, data, meta: {} };
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

async function renderPage(detail = ideasDetail()) {
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
  const view = render(
    <Fresh>
      <IdeasPage product={product()} />
    </Fresh>
  );
  await screen.findByRole('heading', { level: 2, name: /claims/ });
  return view;
}

const claim = (number: number) =>
  screen.getByRole('region', { name: new RegExp(`^Claim ${number}`) });

const call = {
  id: 'pc_2',
  operation_id: 'op_2',
  kind: 'ideas' as const,
  state: 'queued' as const,
  execution_mode: 'byok' as const,
  error_code: null,
  maximum_cost: '0.08',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = undefined;
  mockUpload.phase = 'idle';
  mockUpload.creatives = [];
  mockGateway.getMarketingCapabilities.mockResolvedValue(
    ok(plannerCapabilities('0.08'))
  );
  mockGateway.getGenerationCapabilities.mockResolvedValue(
    ok(generationCapabilities())
  );
  mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(ok(checksQuote()));
  mockGateway.startMarketingIdeasPlanning.mockResolvedValue(ok(call, 202));
  mockGateway.getGenerationDraft.mockImplementation(async ({ draftId }) =>
    ok({ id: draftId, revision: 1 })
  );
  mockGateway.submitGenerationRun.mockResolvedValue({
    kind: 'accepted',
    status: 202,
    data: { operation_id: 'op_1', generation_run_id: 'run_1' },
    meta: {},
  });
});

describe('ideas page actions (#201)', () => {
  it('thinks of another claim at the planner maximum, in one click', async () => {
    await renderPage();
    const add = await screen.findByRole('button', {
      name: 'Think of another claim · up to $0.08',
    });
    fireEvent.click(add);
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasPlanning).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        expectedRevision: 3,
        projectId: 'mp_secret',
        body: {
          kind: 'ideas',
          strategy_language: 'en-US',
          execution_mode: 'byok',
          quote_hash: 'pq_1',
          addition: {
            kind: 'claim',
            note: '',
            count: 1,
            executions: 1,
            guiding_answers: [],
          },
        },
      })
    );
    // The page asks again so the drafting call shows.
    await waitFor(() =>
      expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(2)
    );
  });

  it('adds a way of telling of a chosen type, never one the claim already uses', async () => {
    await renderPage();
    const first = within(claim(1));
    expect(
      await first.findByRole('button', {
        name: 'Another way of telling · up to $0.08',
      })
    ).toBeEnabled();
    fireEvent.click(first.getByRole('button', { name: 'Choose the type' }));
    const type = first.getByRole('combobox', { name: 'Type of telling' });
    const options = within(type).getAllByRole('option') as HTMLOptionElement[];
    // Ten types and "describe my own".
    expect(options).toHaveLength(11);
    fireEvent.change(type, { target: { value: 'feature_closeup' } });
    fireEvent.change(first.getByLabelText('Anything to add (optional)'), {
      target: { value: 'Show the cable holster.' },
    });
    fireEvent.click(
      first.getByRole('button', {
        name: 'Add this way of telling · up to $0.08',
      })
    );
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasPlanning).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            addition: {
              kind: 'expression',
              angle_id: 'a1',
              note: 'Use the visual mechanism "feature_closeup" for this way of telling. Show the cable holster.',
              count: 1,
              executions: 1,
              guiding_answers: [],
            },
          }),
        })
      )
    );
  });

  it.each([
    ['queued', null, /^Started\. It appears here/],
    [
      'failed',
      'planner_output_invalid',
      /^The last idea didn't come out right/,
    ],
    ['succeeded', null, null],
  ] as const)(
    'beside the button, a way of telling that is %s says so (#358)',
    async (state, errorCode, says) => {
      await renderPage();
      const first = within(claim(1));
      const add = await first.findByRole('button', {
        name: 'Another way of telling · up to $0.08',
      });
      const after = ideasDetail();
      after.latest_call = {
        ...call,
        state,
        error_code: errorCode,
        addition: { kind: 'expression', angle_id: 'a1' },
      };
      mockGateway.getMarketingIdeas.mockResolvedValue(ok(after));
      fireEvent.click(add);
      await waitFor(() =>
        expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(2)
      );
      if (says) expect(await first.findByText(says)).toBeInTheDocument();
      if (state !== 'queued')
        await waitFor(() =>
          expect(first.queryByText(/^Started\./)).not.toBeInTheDocument()
        );
    }
  );

  it('marks the types a claim already has, and asks for a description of a new one', async () => {
    const detail = ideasDetail();
    detail.ideas = {
      ...detail.ideas!,
      angles: detail.ideas!.angles.map((angle) =>
        angle.id === 'a1'
          ? {
              ...angle,
              expressions: angle.expressions.map((e, i) => ({
                ...e,
                visual_mechanism: i === 0 ? 'scenario_story' : 'qa_objection',
              })),
            }
          : angle
      ),
    };
    await renderPage(detail);
    const first = within(claim(1));
    fireEvent.click(first.getByRole('button', { name: 'Choose the type' }));
    const type = first.getByRole('combobox', { name: 'Type of telling' });
    const used = (within(type).getAllByRole('option') as HTMLOptionElement[])
      .filter((option) => option.disabled)
      .map((option) => option.value);
    expect(used.sort()).toEqual(['qa_objection', 'scenario_story']);
    fireEvent.change(type, { target: { value: 'other' } });
    expect(
      await first.findByRole('button', {
        name: 'Add this way of telling · up to $0.08',
      })
    ).toBeDisabled();
    fireEvent.change(first.getByLabelText('Describe the way of telling'), {
      target: { value: 'A before-and-after of the garage wall.' },
    });
    expect(
      first.getByRole('button', {
        name: 'Add this way of telling · up to $0.08',
      })
    ).toBeEnabled();
  });

  it('adds nothing while the first batch is still making its ads', async () => {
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
      (
        await screen.findAllByText(
          'You can add more once the first ads are done.'
        )
      ).length
    ).toBeGreaterThan(0);
    expect(
      await screen.findByRole('button', {
        name: 'Think of another claim · up to $0.08',
      })
    ).toBeDisabled();
  });

  it('sends the guiding answers with the next addition', async () => {
    const detail = ideasDetail();
    detail.ideas = {
      ...detail.ideas!,
      guiding_questions: [
        {
          id: 'g1',
          question: 'Do your buyers already own an electric car?',
          options: ['Most already do', 'Most are about to buy'],
          multiple: false,
          why_needed: 'It changes what the ads should explain.',
          selected: [],
          custom_answer: '',
        },
      ],
    };
    await renderPage(detail);
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    fireEvent.click(screen.getByLabelText('Most are about to buy'));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Think of another claim · up to $0.08',
      })
    );
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasPlanning).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            addition: {
              kind: 'claim',
              note: '',
              count: 1,
              executions: 1,
              guiding_answers: [
                {
                  question: 'Do your buyers already own an electric car?',
                  answer: 'Most are about to buy',
                },
              ],
            },
          }),
        })
      )
    );
  });

  it('tries a failed image again outside the first batch: quoted first, spent on the second click', async () => {
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue(
      ok(
        {
          project_id: 'mp_secret',
          revision: 3,
          drafts: [
            { combination_id: 'c5', draft_id: 'gd_c5' },
            { combination_id: 'c6', draft_id: 'gd_c6' },
          ],
        },
        201
      )
    );
    mockGateway.createGenerationPreview.mockResolvedValue(
      ok(
        {
          id: 'gp_c6',
          preview_hash: 'h6',
          draft_revision: 1,
          maximum_cost: { amount: '0.04', currency: 'USD' },
        },
        201
      )
    );
    await renderPage();
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    const confirm = await within(failed).findByRole('button', {
      name: 'Try again · up to $0.04',
    });
    // The request names the ad that did not come out (#366): the server lets
    // its draft take these settings, so another supplier can make it.
    expect(mockGateway.prepareMarketingIdeasGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ combination_id: 'c6' }),
      })
    );
    expect(mockGateway.createGenerationPreview).toHaveBeenCalledWith(
      expect.objectContaining({ draftId: 'gd_c6', ifMatch: 1 })
    );
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    expect(
      within(failed).queryByText("Trying again from here isn't available yet.")
    ).toBeNull();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockGateway.submitGenerationRun).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { preview_id: 'gp_c6', preview_hash: 'h6' },
        })
      )
    );
  });

  it('says why a supplier refused a failed image before any click, and opens the image settings from the card (#377)', async () => {
    await renderPage(
      ideasDetail({
        pending: [
          { combination_id: 'c5', state: 'running' },
          {
            combination_id: 'c6',
            state: 'failed',
            reason: 'mage_handle_in_prompt',
          },
        ],
      })
    );
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    expect(within(failed).getByTestId('ad-failed-why')).toHaveTextContent(
      'Mage reads the letters after “@” as a reference, and this image’s description contains one, so it was never sent and nothing was charged. Pick another supplier in the image settings, then try again.'
    );
    const settings = screen.getByRole('region', { name: 'Image settings' });
    expect(
      within(settings).queryByRole('combobox', { name: 'Made by' })
    ).toBeNull();
    fireEvent.click(
      within(failed).getByRole('button', { name: 'Change image settings' })
    );
    expect(
      await within(settings).findByRole('combobox', { name: 'Made by' })
    ).toHaveFocus();
    // Asked again after closing the form, it opens again.
    fireEvent.click(within(settings).getByRole('button', { name: 'Done' }));
    expect(
      within(settings).queryByRole('combobox', { name: 'Made by' })
    ).toBeNull();
    fireEvent.click(
      within(failed).getByRole('button', { name: 'Change image settings' })
    );
    expect(
      await within(settings).findByRole('combobox', { name: 'Made by' })
    ).toHaveFocus();
  });

  it('offers the image settings when the chosen supplier refuses the text of a retried image (#377)', async () => {
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue({
      kind: 'problem',
      status: 422,
      problem: { code: 'prompt_handle_not_supported', field_errors: [] },
      meta: {},
    });
    await renderPage();
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    // No reason is known for this failure: the card offers nothing yet.
    expect(within(failed).queryByTestId('ad-failed-why')).toBeNull();
    expect(
      within(failed).queryByRole('button', { name: 'Change image settings' })
    ).toBeNull();
    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    await within(failed).findByRole('alert');
    fireEvent.click(
      within(failed).getByRole('button', { name: 'Change image settings' })
    );
    const settings = screen.getByRole('region', { name: 'Image settings' });
    expect(
      await within(settings).findByRole('combobox', { name: 'Made by' })
    ).toHaveFocus();
  });

  it('a paid image refused by the spending limit gives the Owner the way to the limits (#204)', async () => {
    mockRole = 'OWNER';
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue(
      ok(
        {
          project_id: 'mp_secret',
          revision: 3,
          drafts: [{ combination_id: 'c6', draft_id: 'gd_c6' }],
        },
        201
      )
    );
    mockGateway.createGenerationPreview.mockResolvedValue({
      kind: 'problem',
      status: 422,
      problem: { code: 'budget_exceeded', field_errors: [] },
      meta: {},
    });
    await renderPage();
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    expect(await within(failed).findByRole('alert')).toHaveTextContent(
      "This generation would exceed the Workspace's spending limit or the platform's per-request cost limit."
    );
    expect(
      within(failed).getByRole('link', { name: 'Change the limits' })
    ).toHaveAttribute('href', '/w/acme/settings#spend-guardrail');
  });

  it('says plainly when drafting is not set up on this site, never its code (#204)', async () => {
    mockGateway.getMarketingCapabilities.mockResolvedValue(
      ok({
        ...plannerCapabilities('0.08'),
        paid: {
          ...plannerCapabilities('0.08').paid,
          available: false,
          unavailable_reason: 'planner_not_configured',
          maximum_cost: '0',
        },
      })
    );
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: /another claim/i }));
    expect(
      await screen.findByText(
        /This site has not set up the AI model for drafting yet/
      )
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/planner_not_configured/);
  });

  it("makes a new way of telling's image with the image settings the user chose", async () => {
    const detail = ideasDetail({
      ads: [ad('av_1', 'c1')],
      pending: [],
    });
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue(
      ok(
        {
          project_id: 'mp_secret',
          revision: 3,
          drafts: [{ combination_id: 'c2', draft_id: 'gd_c2' }],
        },
        201
      )
    );
    mockGateway.createGenerationPreview.mockResolvedValue(
      ok(
        {
          id: 'gp_c2',
          preview_hash: 'h2',
          draft_revision: 1,
          maximum_cost: { amount: '0.12', currency: 'USD' },
        },
        201
      )
    );
    await renderPage(detail);
    const settings = screen.getByRole('region', { name: 'Image settings' });
    expect(within(settings).getByText('OpenAI')).toBeInTheDocument();
    expect(within(settings).getByText('4:5 portrait')).toBeInTheDocument();
    fireEvent.click(
      within(settings).getByRole('button', { name: 'Change image settings' })
    );
    fireEvent.change(
      within(settings).getByRole('combobox', { name: 'Aspect ratio' }),
      { target: { value: '1:1' } }
    );
    fireEvent.change(
      within(settings).getByRole('combobox', { name: 'Per way of telling' }),
      { target: { value: '2' } }
    );
    const [, notMade] = within(claim(1)).getAllByTestId('ad-card');
    fireEvent.click(
      within(notMade).getByRole('button', { name: 'Make this ad' })
    );
    expect(
      await within(notMade).findByRole('button', {
        name: 'Make this ad · up to $0.12',
      })
    ).toBeInTheDocument();
    expect(mockGateway.prepareMarketingIdeasGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          provider: 'openai',
          model: 'image-model',
          aspect_ratio: '1:1',
          image_size: '1K',
          variants: 2,
          // The request names the ad it is for (#366).
          combination_id: 'c2',
        },
      })
    );
  });

  it('makes an image with the settings this version was prepared with when the chosen ones are refused', async () => {
    mockGateway.getMarketingFirstBatch.mockResolvedValue(
      ok({
        id: 'mfb_1',
        state: 'done',
        image_provider: 'openai',
        image_model: 'image-model',
      })
    );
    mockGateway.prepareMarketingIdeasGeneration.mockImplementation(
      async ({ body }) =>
        body.aspect_ratio === '4:5'
          ? ok(
              {
                project_id: 'mp_secret',
                revision: 3,
                drafts: [{ combination_id: 'c6', draft_id: 'gd_c6' }],
              },
              201
            )
          : {
              kind: 'problem',
              status: 409,
              problem: {
                type: 'about:blank',
                title: '',
                status: 409,
                detail: '',
                instance: '',
                code: 'ideas_drafts_already_prepared',
                trace_id: 't',
                retryable: false,
                field_errors: [],
              },
              meta: {},
            }
    );
    mockGateway.createGenerationPreview.mockResolvedValue(
      ok(
        {
          id: 'gp_c6',
          preview_hash: 'h6',
          draft_revision: 1,
          maximum_cost: { amount: '0.04', currency: 'USD' },
        },
        201
      )
    );
    await renderPage(
      ideasDetail({
        first_batch: {
          id: 'mfb_1',
          state: 'done',
          needs_attention: false,
          reason: null,
        },
      })
    );
    const settings = screen.getByRole('region', { name: 'Image settings' });
    fireEvent.click(
      await within(settings).findByRole('button', {
        name: 'Change image settings',
      })
    );
    fireEvent.change(
      within(settings).getByRole('combobox', { name: 'Aspect ratio' }),
      { target: { value: '1:1' } }
    );
    const [, failed] = within(claim(3)).getAllByTestId('ad-card');
    fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    expect(
      await within(failed).findByRole('button', {
        name: 'Try again · up to $0.04',
      })
    ).toBeInTheDocument();
    expect(
      mockGateway.prepareMarketingIdeasGeneration.mock.calls.map(
        ([call]) => call.body.aspect_ratio
      )
    ).toEqual(['1:1', '4:5']);
  });

  it('offers to check new images at the quoted maximum', async () => {
    const detail = ideasDetail({
      ads: [
        ad('av_1', 'c1'),
        ad('av_2', 'c1', {
          origin: 'corrected',
          source_asset_version_id: 'av_1',
          reasons: [{ code: 'check_missing', fact_ids: [], finding_ids: [] }],
        }),
      ],
      pending: [],
    });
    mockGateway.startMarketingIdeasChecks.mockResolvedValue(ok(detail, 202));
    await renderPage(detail);
    expect(
      screen.getByText(
        "Some new images aren't checked yet. New images are checked only when you ask."
      )
    ).toBeInTheDocument();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Check 2 ads · up to $0.04' })
    );
    await waitFor(() =>
      expect(mockGateway.startMarketingIdeasChecks).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        projectId: 'mp_secret',
        body: { execution_mode: 'byok', quote_hash: 'q'.repeat(64) },
      })
    );
  });

  it("shows the first batch's ads as still being checked, not as clear", async () => {
    await renderPage(
      ideasDetail({
        first_batch: {
          id: 'mfb_1',
          state: 'checking',
          needs_attention: false,
          reason: null,
        },
        pending: [],
      })
    );
    expect(
      screen.getByText(
        'Every ad is made. The checks are still running; each result appears on its ad as it finishes.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByText('Still being checked…')).toHaveLength(4);
  });

  it("uploads the user's own image and places it under the chosen way of telling", async () => {
    const view = await renderPage();
    fireEvent.click(
      screen.getByRole('button', { name: 'Upload my own image' })
    );
    const form = within(screen.getByTestId('upload-own'));
    fireEvent.change(form.getByRole('combobox', { name: 'Put it under' }), {
      target: { value: 'c4' },
    });
    const file = new File(['png'], 'own.png', { type: 'image/png' });
    fireEvent.change(form.getByLabelText(/Image \(PNG/), {
      target: { files: [file] },
    });
    const start = form.getByRole('button', { name: 'Upload and place it' });
    expect(start).toBeDisabled();
    fireEvent.click(
      form.getByLabelText('I have the right to use this image in ads')
    );
    fireEvent.click(start);
    expect(mockUpload.submit).toHaveBeenCalledWith({
      productId: 'prod_home',
      files: [file],
      madeBy: 'self',
      permissionConfirmed: true,
    });
    // The upload's own checks settle; the image is then placed, once.
    mockUpload.phase = 'review';
    mockUpload.creatives = [
      {
        external_creative_id: 'xc_1',
        status: 'ready',
        asset_version_id: 'av_up',
      },
    ];
    mockGateway.placeMarketingIdeasUpload.mockResolvedValue(
      ok(ideasDetail(), 201)
    );
    view.rerender(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    await waitFor(() =>
      expect(mockGateway.placeMarketingIdeasUpload).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        actionInstanceId: expect.any(String),
        projectId: 'mp_secret',
        body: { external_creative_id: 'xc_1', combination_id: 'c4' },
      })
    );
    expect(
      await screen.findByText(
        "Your image is placed. It's a draft until it's checked."
      )
    ).toBeInTheDocument();
  });
});

describe('the upload form with the quality check on (test ladder)', () => {
  beforeEach(() => {
    env.testLadderEnabled = true;
  });
  afterEach(() => {
    env.testLadderEnabled = false;
  });

  it('says the image is reviewed, not kept', async () => {
    const detail = ideasDetail();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    await renderPage(detail);
    fireEvent.click(
      screen.getByRole('button', { name: 'Upload my own image' })
    );
    const form = screen.getByTestId('upload-own');
    expect(form).toHaveTextContent(
      'is reviewed, checked and downloaded like the other ads.'
    );
    expect(form).not.toHaveTextContent('kept');
  });

  it('says to pass it if its findings are fine, once passing is checking (U43, #382)', async () => {
    const detail = ideasDetail();
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviewState(detail.ads.map((item) => reviewAd(item.asset_version_id))))
    );
    const note = async () => {
      const view = await renderPage(detail);
      fireEvent.click(
        screen.getByRole('button', { name: 'Upload my own image' })
      );
      const text = screen.getByTestId('upload-own').textContent;
      view.unmount();
      return text;
    };
    expect(await note()).toContain(
      "if that's fine, say so when you check before downloading."
    );
    env.passIsCheckEnabled = true;
    try {
      const on = await note();
      expect(on).toContain(
        "Once placed it can't be moved, redone or processed by AI; you can crop it. Its check usually says the text in the image isn't the ad's copy: if that's fine, just pass it."
      );
      expect(on).not.toContain('before downloading');
    } finally {
      env.passIsCheckEnabled = false;
    }
  });
});

/**
 * Every button that pays for one image goes through the same steps
 * (`usePaidImage`): while passing is checking its number has the image's
 * automatic check in it (design 2026-12-18 §5.8, #383).
 */
describe('the paid image buttons (#383)', () => {
  const press = async (name: string | RegExp, where = document.body) => {
    const button = await within(where).findByRole('button', { name });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
  };
  const place = (index: number) =>
    within(claim(3)).getAllByTestId('ad-card')[index];
  const edit = async () => {
    await press('Edit', screen.getAllByTestId('ad-card')[0]);
    return screen.findByTestId('edit-ad');
  };

  /** Each one up to its number: how it is asked for, and what its button says. */
  const BUTTONS: Record<string, [ask: () => Promise<void>, says: string]> = {
    'make this one': [() => press('Make this ad', place(0)), 'Make this ad'],
    'try again': [() => press('Try again', place(1)), 'Try again'],
    'redo from feedback': [
      async () => {
        const screenOf = await edit();
        await press('Product bigger', screenOf);
        await press('Redo this one', screenOf);
      },
      'Redo this one',
    ],
    'reject and redo': [
      async () => {
        await press('Reject', screen.getAllByTestId('ad-card')[0]);
        fireEvent.click(
          await screen.findByLabelText(/The product is drawn wrong/)
        );
        await press('Reject and redo');
      },
      'Reject and redo',
    ],
    'a paid image tool': [
      async () => {
        const screenOf = await edit();
        const tools = within(screenOf)
          .getByText('Upscale, remove background or erase')
          .closest('details')!;
        tools.open = true;
        fireEvent(tools, new Event('toggle'));
        await press('See what it costs', screenOf);
      },
      'Process the image',
    ],
  };

  beforeEach(() => {
    window.scrollTo = jest.fn();
    env.testLadderEnabled = true;
    const detail = ideasDetail({
      ads: [ad('av_1', 'c1')],
      pending: [{ combination_id: 'c6', state: 'failed' }],
    });
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    mockGateway.recordMarketingAdQc.mockResolvedValue(
      ok(qcState(detail, { av_1: { state: 'rejected' } }))
    );
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviewState([reviewAd('av_1')]))
    );
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue(
      ok(
        {
          drafts: ['c5', 'c6'].map((id) => ({
            combination_id: id,
            draft_id: `gd_${id}`,
          })),
        },
        201
      )
    );
    mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue(
      ok({ id: 'mfd_1', draft_id: 'gd_fix' }, 201)
    );
    mockGateway.createGenerationPreview.mockImplementation(
      async ({ draftId }) =>
        ok(
          {
            id: 'gp_1',
            draft_id: draftId,
            draft_revision: 1,
            preview_hash: 'h1',
            maximum_cost: { amount: '0.30', currency: 'USD' },
          },
          201
        )
    );
    mockGateway.getMarketingIdeasImageQuote.mockResolvedValue(ok(imageQuote()));
    mockGateway.startMarketingIdeasImage.mockResolvedValue(
      ok(
        { operation_id: 'op_1', generation_run_id: 'run_1', checked: true },
        202
      )
    );
  });
  afterEach(() => {
    env.testLadderEnabled = false;
    env.passIsCheckEnabled = false;
  });

  const open = () =>
    renderPage(
      ideasDetail({
        ads: [ad('av_1', 'c1')],
        pending: [{ combination_id: 'c6', state: 'failed' }],
      })
    );

  it.each(Object.entries(BUTTONS))(
    'every paid button goes through it: %s',
    async (_, [ask, says]) => {
      env.passIsCheckEnabled = true;
      await open();
      await ask();
      const confirm = await screen.findByRole('button', {
        name: `${says} · up to $0.40 (check included)`,
      });
      expect(mockGateway.getMarketingIdeasImageQuote.mock.calls).toEqual([
        [{ workspaceSlug: 'acme', projectId: 'mp_secret', previewId: 'gp_1' }],
      ]);
      expect(mockGateway.startMarketingIdeasImage).not.toHaveBeenCalled();
      fireEvent.click(confirm);
      await waitFor(() =>
        expect(mockGateway.startMarketingIdeasImage.mock.calls).toEqual([
          [
            {
              workspaceSlug: 'acme',
              actionInstanceId: expect.any(String),
              ifMatch: 1,
              projectId: 'mp_secret',
              body: {
                preview_id: 'gp_1',
                preview_hash: 'h1',
                quote_hash: 'i'.repeat(64),
              },
            },
          ],
        ])
      );
      expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    }
  );

  it.each(Object.entries(BUTTONS))(
    'keeps the old submit while the switch is off: %s',
    async (_, [ask, says]) => {
      await open();
      await ask();
      fireEvent.click(
        await screen.findByRole('button', { name: `${says} · up to $0.30` })
      );
      await waitFor(() =>
        expect(mockGateway.submitGenerationRun.mock.calls).toEqual([
          [
            {
              workspaceSlug: 'acme',
              actionInstanceId: expect.any(String),
              ifMatch: 1,
              body: { preview_id: 'gp_1', preview_hash: 'h1' },
            },
          ],
        ])
      );
      expect(mockGateway.getMarketingIdeasImageQuote).not.toHaveBeenCalled();
      expect(mockGateway.startMarketingIdeasImage).not.toHaveBeenCalled();
    }
  );
});
