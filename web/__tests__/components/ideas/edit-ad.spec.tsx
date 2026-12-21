/**
 * @jest-environment jsdom
 */
import { useEffect, type ReactNode } from 'react';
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
import {
  ad,
  check,
  checksQuote,
  finding,
  generationCapabilities,
  ideasDetail,
  plannerCapabilities,
  product,
  qcState,
  reviewAd,
  reviewState,
} from './fixtures';

/**
 * "Edit this ad" (ADR 0018, design §5.3, #200, #201): the ad's claim, way of
 * telling, facts and copy; its findings one by one; redo it from a note at a
 * quoted maximum, make it again, crop it for free or process it with the
 * image tools; every version stays, to compare or show.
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
  startMarketingIdeasChecks: jest.fn(),
  prepareMarketingIdeasFeedback: jest.fn(),
  prepareMarketingIdeasGeneration: jest.fn(),
  createMarketingIdeasImageEdit: jest.fn(),
  getGenerationDraft: jest.fn(),
  createGenerationPreview: jest.fn(),
  submitGenerationRun: jest.fn(),
  startMarketingIdeasPlanning: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
  recordMarketingAdQc: jest.fn(),
  getMarketingIdeasReview: jest.fn(),
  passMarketingAd: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));
jest.mock('@/components/workspace/useMarketingImageSource', () => ({
  useMarketingImageSource: (id: string, open: boolean) => ({
    imageUrl: open ? `blob:image-${id}` : null,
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

/** A domain answer as the gateway gives it: 200 `ok`, 201 `created`, 202 `accepted`. */
function ok<T>(data: T, status = 200) {
  const kind = status === 201 ? 'created' : status === 202 ? 'accepted' : 'ok';
  return { kind, status, data, meta: {} };
}
const reason = (
  code: string,
  factIds: string[] = [],
  findingIds: string[] = []
) => ({
  code: code as 'facts_unverified',
  fact_ids: factIds,
  finding_ids: findingIds,
});
const preview = (id: string, amount: string, revision = 1) =>
  ok(
    {
      id,
      preview_hash: `${id}_hash`,
      draft_revision: revision,
      maximum_cost: { amount, currency: 'USD' },
    },
    201
  );

function editDetail() {
  return ideasDetail({
    ads: [
      ad('av_1', 'c1', {
        kept: true,
        cited_fact_ids: ['f1'],
        created_at: '2026-11-17T08:00:00+00:00',
        check: check('qc_1', [
          finding('copy_consistent', {
            gate_reason: 'rendered_text_mismatch',
            rationale: 'The headline in the image is shortened.',
            suggested_fix: 'Render the headline exactly as written.',
          }),
          finding('facts_supported', {
            status: 'unknown',
            gate_reason: 'claim_evidence_missing',
            unsupported_claims: ['Charges twice as fast'],
          }),
        ]),
        reasons: [
          reason('facts_unverified', ['f1']),
          reason('findings_open', [], ['copy_consistent', 'facts_supported']),
        ],
      }),
      ad('av_2', 'c1', {
        origin: 'image_edit',
        source_asset_version_id: 'av_1',
        created_at: '2026-11-17T09:00:00+00:00',
        reasons: [reason('check_missing')],
      }),
      ad('av_3', 'c3', {
        origin: 'uploaded',
        used_product_photo: false,
        reasons: [reason('appearance_unconfirmed'), reason('check_missing')],
      }),
      ad('av_4', 'c4', {
        status: 'needs_redo',
        reasons: [reason('facts_removed', ['f9'])],
      }),
    ],
    pending: [],
  });
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

async function openEdit(index: number, detail = editDetail()) {
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(detail));
  const view = render(
    <Fresh>
      <IdeasPage product={product()} />
    </Fresh>
  );
  await screen.findByRole('heading', { level: 2, name: /claims/ });
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[index]);
  await screen.findByRole('heading', { level: 1, name: 'Edit this ad' });
  return view;
}

/** Opens a `<details>` as a browser does (jsdom fires no toggle on a click). */
function openDetails(summary: HTMLElement) {
  const details = summary.closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGateway.getMarketingCapabilities.mockResolvedValue(
    ok(plannerCapabilities())
  );
  mockGateway.getGenerationCapabilities.mockResolvedValue(
    ok(generationCapabilities())
  );
  mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
    ok(checksQuote({ quantity: 2 }))
  );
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

describe('EditAd (#201)', () => {
  it('shows what the ad stands on, its copy, and each finding on its own', async () => {
    const { container } = await openEdit(0);
    expect(
      screen.getByText(
        'Claim 1 “Plug in at night and forget about it” · Way of telling: Bedtime story · Facts it uses: Schedule charging in the Acme Charge app'
      )
    ).toBeInTheDocument();
    // The copy can be changed here (#228); the old "not yet" note is gone.
    const copy = screen.getByRole('region', { name: 'Copy' });
    expect(within(copy).getByLabelText('Headline')).toHaveValue(
      'Plug in. Go to bed.'
    );
    expect(within(copy).getByLabelText('Body text')).toHaveValue(
      'Plug in. Go to bed. Acme Charge Home.'
    );
    expect(copy).not.toHaveTextContent(/isn't available yet/);
    const findings = within(
      screen.getByRole('region', { name: 'Check' })
    ).getAllByTestId('finding');
    expect(findings).toHaveLength(2);
    expect(findings[0]).toHaveTextContent(
      "The text in the image isn't the ad's copy"
    );
    expect(findings[0]).toHaveTextContent(
      'Suggested change: Render the headline exactly as written.'
    );
    expect(findings[1]).toHaveTextContent(
      "The image says something the facts don't back up"
    );
    expect(findings[1]).toHaveTextContent('Charges twice as fast');
    // Two versions: the original and its crop.
    const versions = screen.getByRole('region', { name: 'Versions (2)' });
    expect(
      within(versions).getAllByText('Version 2 · Cropped or rotated').length
    ).toBeGreaterThan(0);
    for (const id of ['av_1', 'av_2', 'qc_1', 'f1', 'c1', 'a1', 'mp_secret'])
      expect(container.textContent).not.toContain(id);
  });

  it('redoes the ad from a note at the preview maximum, and only the second click spends', async () => {
    await openEdit(0);
    fireEvent.click(screen.getByRole('button', { name: 'Product bigger' }));
    const note = screen.getByLabelText('Or say it in your own words');
    expect(note).toHaveValue('Make the product larger in the frame.');
    mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue(
      ok(
        {
          id: 'mfd_1',
          project_id: 'mp_secret',
          draft_id: 'gd_fix',
          source_asset_version_id: 'av_1',
          combination_id: 'c1',
          kind: 'correction',
          finding_ids: ['copy_consistent'],
        },
        201
      )
    );
    mockGateway.createGenerationPreview.mockResolvedValue(
      preview('gp_fix', '0.06')
    );
    const redo = within(screen.getByRole('region', { name: 'Redo this ad' }));
    fireEvent.click(redo.getByRole('button', { name: 'Redo this one' }));
    const confirm = await redo.findByRole('button', {
      name: 'Redo this one · up to $0.06',
    });
    expect(mockGateway.prepareMarketingIdeasFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          asset_version_id: 'av_1',
          note: 'Make the product larger in the frame.',
          provider: 'openai',
          model: 'image-model',
        },
      })
    );
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockGateway.submitGenerationRun).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { preview_id: 'gp_fix', preview_hash: 'gp_fix_hash' },
        })
      )
    );
    expect(await redo.findByRole('status')).toHaveTextContent(/Started/);
  });

  it('says to write the note in English or the ad language when the redo is refused for its language (#344)', async () => {
    await openEdit(0);
    fireEvent.change(screen.getByLabelText('Or say it in your own words'), {
      target: { value: '产品放大一点' },
    });
    mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue({
      kind: 'problem',
      status: 422,
      problem: {
        type: 'about:blank',
        title: 'Refused',
        status: 422,
        detail: '',
        instance: '',
        code: 'feedback_note_language_mismatch',
        trace_id: 't',
        retryable: false,
        field_errors: [],
        params: { ad_language: 'en-US' },
      },
      meta: {},
    });
    const redo = within(screen.getByRole('region', { name: 'Redo this ad' }));
    fireEvent.click(redo.getByRole('button', { name: 'Redo this one' }));
    expect(
      await redo.findByText(
        "What you wrote goes to the image model as written, so write it in English or the ad's language, then try again."
      )
    ).toHaveAttribute('role', 'alert');
    expect(
      screen.getByRole('region', { name: 'Redo this ad' })
    ).not.toHaveTextContent(/saved review/i);
    expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
  });

  it('makes the ad again from its own draft at the current revision and image settings', async () => {
    await openEdit(0);
    mockGateway.prepareMarketingIdeasGeneration.mockResolvedValue(
      ok(
        {
          project_id: 'mp_secret',
          revision: 3,
          drafts: [
            { combination_id: 'c1', draft_id: 'gd_c1' },
            { combination_id: 'c2', draft_id: 'gd_c2' },
          ],
        },
        201
      )
    );
    mockGateway.createGenerationPreview.mockResolvedValue(
      preview('gp_c1', '0.04')
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Make it again as it is' })
    );
    const confirm = await screen.findByRole('button', {
      name: 'Make it again · up to $0.04',
    });
    expect(mockGateway.prepareMarketingIdeasGeneration).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      actionInstanceId: expect.any(String),
      expectedRevision: 3,
      projectId: 'mp_secret',
      body: {
        provider: 'openai',
        model: 'image-model',
        aspect_ratio: '4:5',
        image_size: '1K',
        variants: 1,
        // The request names the ad it is for (#366).
        combination_id: 'c1',
      },
    });
    expect(mockGateway.createGenerationPreview).toHaveBeenCalledWith(
      expect.objectContaining({ draftId: 'gd_c1' })
    );
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockGateway.submitGenerationRun).toHaveBeenCalled()
    );
  });

  it('crops for free and processes with the image tools at a quoted maximum', async () => {
    await openEdit(0);
    const work = within(
      screen.getByRole('region', { name: 'Work on this image' })
    );
    // Crop and rotate (the round's editor, with the project's command).
    openDetails(work.getByText('Crop and rotate'));
    fireEvent.change(
      work.getByRole('combobox', { name: 'Clockwise rotation' }),
      {
        target: { value: '90' },
      }
    );
    mockGateway.createMarketingIdeasImageEdit.mockResolvedValue(
      ok(
        {
          ...editDetail(),
          image_edits: [
            {
              id: 'mie_1',
              operation_id: 'op_e',
              source_asset_version_id: 'av_1',
              result_asset_version_id: null,
              state: 'queued',
              error_code: null,
            },
          ],
        },
        202
      )
    );
    fireEvent.click(
      work.getByRole('button', { name: 'Create edited version' })
    );
    await waitFor(() =>
      expect(mockGateway.createMarketingIdeasImageEdit).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'mp_secret',
          body: { asset_version_id: 'av_1', rotation: 90, crop: null },
        })
      )
    );
    expect(
      await work.findByText('Cropping… You can leave and come back.')
    ).toBeInTheDocument();

    // Image tools: the first click asks for the cost only.
    openDetails(work.getByText('Upscale, remove background or erase'));
    mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue(
      ok(
        {
          id: 'mfd_2',
          project_id: 'mp_secret',
          draft_id: 'gd_tool',
          source_asset_version_id: 'av_1',
          combination_id: 'c1',
          kind: 'image_tool',
          finding_ids: [],
        },
        201
      )
    );
    mockGateway.createGenerationPreview.mockResolvedValue(
      preview('gp_tool', '0.08')
    );
    fireEvent.click(
      await work.findByRole('button', { name: 'See what it costs' })
    );
    const confirm = await work.findByRole('button', {
      name: 'Process the image · up to $0.08',
    });
    expect(mockGateway.prepareMarketingIdeasFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          asset_version_id: 'av_1',
          image_tool: expect.objectContaining({ kind: 'upscale', scale: 2 }),
        }),
      })
    );
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockGateway.submitGenerationRun).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { preview_id: 'gp_tool', preview_hash: 'gp_tool_hash' },
        })
      )
    );
  });

  describe('a paid offer goes when what it was quoted for changes (#383)', () => {
    const drafted = (draftId: string) =>
      ok(
        {
          id: `mfd_${draftId}`,
          project_id: 'mp_secret',
          draft_id: draftId,
          source_asset_version_id: 'av_1',
          combination_id: 'c1',
          kind: 'correction',
          finding_ids: [],
        },
        201
      );

    it.each([
      ['on', 'Make it daytime'],
      ['off', 'Product bigger'],
    ])('when a quick note is switched %s', async (_, name) => {
      await openEdit(0);
      mockGateway.prepareMarketingIdeasFeedback
        .mockResolvedValueOnce(drafted('gd_old'))
        .mockResolvedValueOnce(drafted('gd_new'));
      mockGateway.createGenerationPreview
        .mockResolvedValueOnce(preview('gp_old', '0.06'))
        .mockResolvedValueOnce(preview('gp_new', '0.07'));
      const redo = within(screen.getByRole('region', { name: 'Redo this ad' }));
      fireEvent.click(redo.getByRole('button', { name: 'Product bigger' }));
      fireEvent.click(redo.getByRole('button', { name: 'Redo this one' }));
      await redo.findByRole('button', { name: 'Redo this one · up to $0.06' });

      fireEvent.click(redo.getByRole('button', { name }));
      expect(redo.queryByRole('button', { name: /up to/ })).toBeNull();
      fireEvent.click(redo.getByRole('button', { name: 'Redo this one' }));
      fireEvent.click(
        await redo.findByRole('button', { name: 'Redo this one · up to $0.07' })
      );
      await waitFor(() =>
        expect(mockGateway.submitGenerationRun).toHaveBeenCalledTimes(1)
      );
      expect(mockGateway.submitGenerationRun).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { preview_id: 'gp_new', preview_hash: 'gp_new_hash' },
        })
      );
    });

    it('when another process of the image is chosen, and not when the tools are folded', async () => {
      await openEdit(0);
      mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue(
        drafted('gd_tool')
      );
      mockGateway.createGenerationPreview.mockResolvedValue(
        preview('gp_tool', '0.08')
      );
      const work = within(
        screen.getByRole('region', { name: 'Work on this image' })
      );
      const title = work.getByText('Upscale, remove background or erase');
      openDetails(title);
      fireEvent.click(
        await work.findByRole('button', { name: 'See what it costs' })
      );
      const name = 'Process the image · up to $0.08';
      await work.findByRole('button', { name });

      const details = title.closest('details')!;
      details.open = false;
      fireEvent(details, new Event('toggle'));
      openDetails(title);
      expect(work.getByRole('button', { name })).toBeInTheDocument();

      fireEvent.change(work.getByRole('combobox', { name: 'Enlarge by' }), {
        target: { value: '4' },
      });
      expect(work.queryByRole('button', { name })).toBeNull();
      expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
    });

    describe('and another version of the ad is opened (U124)', () => {
      const showOther = async () => {
        fireEvent.click(
          within(
            screen.getByRole('region', { name: 'Versions (2)' })
          ).getAllByRole('button', { name: 'Show this version' })[0]
        );
        await within(screen.getByRole('region', { name: 'Check' })).findByText(
          "This image isn't checked yet."
        );
      };

      it('for a redo, with its note', async () => {
        await openEdit(0);
        mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue(
          drafted('gd_old')
        );
        mockGateway.createGenerationPreview.mockResolvedValue(
          preview('gp_old', '0.06')
        );
        const redo = () =>
          within(screen.getByRole('region', { name: 'Redo this ad' }));
        fireEvent.click(redo().getByRole('button', { name: 'Product bigger' }));
        fireEvent.click(redo().getByRole('button', { name: 'Redo this one' }));
        await redo().findByRole('button', {
          name: 'Redo this one · up to $0.06',
        });

        await showOther();
        expect(redo().queryByRole('button', { name: /up to/ })).toBeNull();
        expect(
          redo().getByLabelText('Or say it in your own words')
        ).toHaveValue('');
        expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
      });

      // Folded tools say nothing of a new request, and the offer stands below.
      it('for the image tools, though they are folded', async () => {
        await openEdit(0);
        mockGateway.prepareMarketingIdeasFeedback.mockResolvedValue(
          drafted('gd_tool')
        );
        mockGateway.createGenerationPreview.mockResolvedValue(
          preview('gp_tool', '0.08')
        );
        const work = () =>
          within(screen.getByRole('region', { name: 'Work on this image' }));
        const title = work().getByText('Upscale, remove background or erase');
        openDetails(title);
        fireEvent.click(
          await work().findByRole('button', { name: 'See what it costs' })
        );
        const name = 'Process the image · up to $0.08';
        await work().findByRole('button', { name });
        const details = title.closest('details')!;
        details.open = false;
        fireEvent(details, new Event('toggle'));
        expect(work().getByRole('button', { name })).toBeInTheDocument();

        await showOther();
        expect(work().queryByRole('button', { name: /up to/ })).toBeNull();
        expect(mockGateway.submitGenerationRun).not.toHaveBeenCalled();
      });
    });
  });

  it('says why an ad that needs redoing cannot be processed, and why a removed fact blocks redoing', async () => {
    // Its claim still names the deleted fact f9 (#224).
    const detail = editDetail();
    detail.ideas = {
      ...detail.ideas!,
      angles: detail.ideas!.angles.map((angle) =>
        angle.id === 'a2' ? { ...angle, fact_ids: ['f2', 'f9'] } : angle
      ),
    };
    await openEdit(3, detail);
    expect(
      screen.getAllByText(
        "This ad needs redoing, so cropping or processing it won't make it downloadable. Redo it with a note instead."
      ).length
    ).toBeGreaterThan(0);
    expect(screen.queryByText('Crop and rotate')).toBeNull();
    expect(
      screen.getByText(
        'This claim still uses a fact that was deleted, so a new image would need redoing too. Change the claim first and take that fact off.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Redo this one' })).toBeNull();
    // Making it again as it is would need redoing too.
    expect(
      screen.queryByRole('button', { name: 'Make it again as it is' })
    ).toBeNull();
    expect(screen.getByText('A fact it uses was deleted.')).toBeInTheDocument();
    // The way out: change the claim, on the ideas page with its form open.
    fireEvent.click(screen.getByRole('button', { name: 'Change this claim' }));
    const form = await screen.findByRole('form', { name: 'Change claim 2' });
    expect(form).toHaveTextContent(
      'This claim still names a deleted fact. Saving takes it off.'
    );
  });

  it('lets an image of a claim changed since be redone once its claim no longer names the deleted fact', async () => {
    await openEdit(3);
    expect(
      screen.queryByText(/This claim still uses a fact that was deleted/)
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Make it again as it is' })
    ).toBeInTheDocument();
  });

  it('lets an uploaded image be cropped, never redone or processed', async () => {
    await openEdit(2);
    expect(
      screen.getByText(/Your own image can't be redone or processed by AI/)
    ).toBeInTheDocument();
    expect(screen.getByText('Crop and rotate')).toBeInTheDocument();
    expect(
      screen.queryByText('Upscale, remove background or erase')
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Redo this one' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Make it again as it is' })
    ).toBeNull();
  });

  it('says to upload again when your own image needs redoing, never to redo it (#204)', async () => {
    const detail = ideasDetail({
      ads: [
        ad('av_3', 'c3', {
          origin: 'uploaded',
          used_product_photo: false,
          status: 'needs_redo',
          reasons: [reason('facts_changed', ['f1'])],
        }),
      ],
      pending: [],
    });
    await openEdit(0, detail);
    expect(
      screen.getByText(
        "This ad needs redoing, but your own image can't be redone or processed by AI: upload it again under the right way of telling."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "This ad needs redoing, so cropping or processing it won't make it downloadable. Redo it with a note instead."
      )
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Redo this one' })).toBeNull();
  });

  it("treats a crop of an uploaded image as the user's own image", async () => {
    const detail = ideasDetail({
      ads: [
        ad('av_3', 'c3', {
          origin: 'uploaded',
          used_product_photo: false,
          created_at: '2026-11-17T08:00:00+00:00',
        }),
        ad('av_5', 'c3', {
          origin: 'image_edit',
          source_asset_version_id: 'av_3',
          used_product_photo: false,
          created_at: '2026-11-17T09:00:00+00:00',
        }),
      ],
      pending: [],
    });
    await openEdit(1, detail);
    expect(
      screen.getByText(/Your own image can't be redone or processed by AI/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Redo this one' })).toBeNull();
    expect(
      screen.queryByText('Upscale, remove background or erase')
    ).toBeNull();
  });

  it('shows no copy as its own for an ad whose content is no longer in the ideas', async () => {
    const detail = ideasDetail({
      ads: [
        ad('av_1', 'c1', {
          status: 'needs_redo',
          reasons: [reason('ideas_changed')],
        }),
      ],
      pending: [],
    });
    await openEdit(0, detail);
    const copy = within(screen.getByRole('region', { name: 'Copy' }));
    expect(copy.getAllByText('No longer in the ideas')).toHaveLength(2);
    expect(copy.queryByText('Plug in. Go to bed.')).toBeNull();
    expect(
      screen.getByText(
        'It no longer matches its claim and copy as they are now.'
      )
    ).toBeInTheDocument();
  });

  it('shows another version, offers its check, and goes back to the ideas', async () => {
    await openEdit(0);
    const versions = screen.getByRole('region', { name: 'Versions (2)' });
    fireEvent.click(
      within(versions).getAllByRole('button', { name: 'Show this version' })[0]
    );
    expect(
      await within(screen.getByRole('region', { name: 'Check' })).findByText(
        "This image isn't checked yet."
      )
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Check 2 ads · up to $0.04' })
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: '← Back to the ad ideas' })
    );
    expect(
      await screen.findByRole('heading', { level: 2, name: /claims/ })
    ).toBeInTheDocument();
  });
});

describe('EditAd: the quality check (test ladder)', () => {
  beforeEach(() => {
    env.testLadderEnabled = true;
  });
  afterEach(() => {
    env.testLadderEnabled = false;
  });

  it("shows Pass and Reject in place of Keep, and each version's check state", async () => {
    const detail = ideasDetail({
      ads: [
        ad('av_1', 'c1'),
        ad('av_2', 'c1', {
          origin: 'image_edit',
          source_asset_version_id: 'av_1',
          created_at: '2026-11-17T09:00:00+00:00',
        }),
      ],
      pending: [],
    });
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(
        qcState(detail, {
          av_1: { state: 'rejected', reasons: ['unusable'] },
          av_2: { state: 'passed' },
        })
      )
    );
    await openEdit(0, detail);
    const edit = screen.getByTestId('edit-ad');
    expect(
      within(edit).queryByRole('button', { name: 'Keep this one' })
    ).toBeNull();
    expect(
      await within(edit).findByRole('button', { name: 'Rejected' })
    ).toBeEnabled();
    expect(within(edit).getByRole('button', { name: 'Pass' })).toBeEnabled();
    expect(within(edit).queryByText(/Kept/)).toBeNull();
    expect(within(edit).getByText(/Draft · Rejected/)).toBeInTheDocument();
    expect(within(edit).getByText(/Draft · Passed/)).toBeInTheDocument();
    expect(within(edit).getByText(/pass the one you want/)).toBeInTheDocument();
    expect(within(edit).queryByText(/keep the one you want/)).toBeNull();

    mockGateway.recordMarketingAdQc.mockResolvedValue(
      ok(qcState(detail, { av_1: { state: 'passed' } }))
    );
    fireEvent.click(within(edit).getByRole('button', { name: 'Pass' }));
    await waitFor(() =>
      expect(mockGateway.recordMarketingAdQc).toHaveBeenCalledWith(
        expect.objectContaining({
          assetVersionId: 'av_1',
          body: { decision: 'passed', reasons: [], note: '' },
        })
      )
    );
    expect(mockGateway.setMarketingAdKept).not.toHaveBeenCalled();
  });

  it('opens the reject screen from Reject', async () => {
    const detail = ideasDetail({ ads: [ad('av_1', 'c1')], pending: [] });
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    await openEdit(0, detail);
    fireEvent.click(
      within(screen.getByTestId('edit-ad')).getByRole('button', {
        name: 'Reject',
      })
    );
    expect(
      await screen.findByRole('button', { name: '← Back to this ad' })
    ).toBeInTheDocument();
    expect(screen.queryByTestId('edit-ad')).toBeNull();
  });

  it('goes back to this ad after rejecting from it, and the way back says so', async () => {
    const detail = ideasDetail({ ads: [ad('av_1', 'c1')], pending: [] });
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(detail)));
    await openEdit(0, detail);
    const edit = screen.getByTestId('edit-ad');
    await waitFor(() =>
      expect(within(edit).getByRole('button', { name: 'Reject' })).toBeEnabled()
    );
    fireEvent.click(within(edit).getByRole('button', { name: 'Reject' }));
    fireEvent.click(
      await screen.findByRole('button', { name: '← Back to this ad' })
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Edit this ad' })
    ).toBeInTheDocument();
  });
});

describe('EditAd: passing is checking (#382)', () => {
  beforeEach(() => {
    env.testLadderEnabled = true;
    env.passIsCheckEnabled = true;
  });
  afterEach(() => {
    env.testLadderEnabled = false;
    env.passIsCheckEnabled = false;
  });

  const found = (checkId: string) => ({
    check_id: checkId,
    gate_reason: null,
    text: null,
    language: 'en-US',
  });

  async function openReviewed(
    index: number,
    ads: ReturnType<typeof reviewAd>[],
    detail = editDetail(),
    marks: Parameters<typeof qcState>[1] = {}
  ) {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(detail, marks))
    );
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(reviewState(ads)));
    await openEdit(index, detail);
    return screen.getByTestId('edit-ad');
  }

  it('shows what the card shows, without the copy beside it or the old list of findings', async () => {
    const edit = await openReviewed(0, [
      reviewAd('av_1', {
        headline: 'Only on the card.',
        problems: [found('copy_consistent')],
        unsure: [found('facts_supported')],
        reasons: [{ code: 'photo_unverified' }],
      }),
    ]);
    expect(
      await within(edit).findByText(
        'The words in the image differ from the copy'
      )
    ).toBeInTheDocument();
    expect(
      within(edit).getByText(
        "The check wasn't sure about 1 thing, so have a look"
      )
    ).toBeInTheDocument();
    expect(
      within(edit).getByText('Facts this ad uses (1)')
    ).toBeInTheDocument();
    expect(
      within(edit).getByRole('link', { name: 'Confirm the photo' })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/profile#product-photos');
    expect(within(edit).queryByText('Only on the card.')).toBeNull();
    expect(within(edit).queryByRole('region', { name: 'Check' })).toBeNull();
    expect(within(edit).queryAllByTestId('finding')).toEqual([]);
  });

  it('passes from here, and each version says what its pass is worth', async () => {
    const ads = [
      // An old pass: its version is not called passed.
      reviewAd('av_1', { pass_state: 'confirm_again' }),
      reviewAd('av_2', { pass_state: 'counts' }),
    ];
    const edit = await openReviewed(0, ads, editDetail(), {
      av_1: { state: 'passed' },
      av_2: { state: 'passed' },
    });
    const confirm = await within(edit).findByRole('button', {
      name: 'Confirm pass',
    });
    expect(within(edit).getAllByText(/Draft · Passed/)).toHaveLength(1);
    mockGateway.passMarketingAd.mockResolvedValue(
      ok(reviewState([reviewAd('av_1', { pass_state: 'counts' }), ads[1]]))
    );
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockGateway.passMarketingAd).toHaveBeenCalledWith(
        expect.objectContaining({ assetVersionId: 'av_1' })
      )
    );
    expect(
      await within(edit).findByRole('button', { name: 'Passed' })
    ).toBeInTheDocument();
    expect(mockGateway.recordMarketingAdQc).not.toHaveBeenCalled();
  });

  it('offers the check of this one ad beside Pass', async () => {
    const edit = await openReviewed(1, [
      reviewAd('av_2', { blocked_by: 'check_missing', check_id: null }),
    ]);
    expect(
      await within(edit).findByRole('button', { name: 'Check · up to $0.02' })
    ).toBeEnabled();
    // Not of all of them, which the ideas page offers.
    expect(
      within(edit).queryByRole('button', { name: /^Check 2 ads/ })
    ).toBeNull();
    expect(
      within(edit).queryByText("This image isn't checked yet.")
    ).toBeNull();
  });

  it("does not carry one version's price over to another", async () => {
    const missing = { blocked_by: 'check_missing' as const, check_id: null };
    const edit = await openReviewed(1, [
      reviewAd('av_1', missing),
      reviewAd('av_2', missing),
    ]);
    mockGateway.getMarketingIdeasChecksQuote.mockResolvedValue(
      ok(checksQuote({ quantity: 1, maximum_cost: '0.05' }))
    );
    fireEvent.click(
      await within(edit).findByRole('button', { name: 'Check · up to $0.02' })
    );
    await within(edit).findByRole('button', { name: 'Check · up to $0.05' });
    fireEvent.click(
      within(edit).getAllByRole('button', { name: 'Show this version' })[0]
    );
    expect(
      await screen.findByRole('button', { name: 'Check · up to $0.02' })
    ).toBeInTheDocument();
  });

  it('keeps saying why an ad has to be made again', async () => {
    const edit = await openReviewed(3, [
      reviewAd('av_4', {
        blocked_by: 'needs_redo',
        reasons: [{ code: 'facts_removed' }],
      }),
    ]);
    const why = within(edit).getByRole('region', {
      name: 'This ad needs redoing:',
    });
    expect(
      within(why).getByText('A fact it uses was deleted.')
    ).toBeInTheDocument();
    const pass = within(edit).getByRole('button', { name: 'Pass' });
    await waitFor(() =>
      expect(pass).toHaveAccessibleDescription(
        'This one has to be made again before it can pass'
      )
    );
  });

  it("still redoes from the check's findings after a pass accepted them (U18)", async () => {
    // Passed: nothing is open in the ideas, but a redo still fixes them.
    const passed = ideasDetail({
      ads: [
        ad('av_1', 'c1', {
          status: 'exportable',
          check: check('qc_1', [finding('text_readable')]),
          reasons: [],
        }),
      ],
      pending: [],
    });
    const edit = await openReviewed(
      0,
      [
        reviewAd('av_1', {
          pass_state: 'counts',
          unsure: [found('text_readable')],
          reasons: [],
        }),
      ],
      passed
    );
    expect(
      await within(edit).findByText(/Redoing also fixes what the check found/)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(edit).getByRole('button', { name: 'Redo this one' })
      ).toBeEnabled()
    );
  });

  describe('copy changed elsewhere (U38)', () => {
    // An uploaded image keeps standing when its words change: only the
    // review, read by itself, has the new ones yet.
    const upload = (headline: string) => {
      const detail = ideasDetail({
        ads: [ad('av_1', 'c1', { origin: 'uploaded', check: check('qc_1') })],
        pending: [],
      });
      return {
        ...detail,
        ideas: {
          ...detail.ideas!,
          combinations: detail.ideas!.combinations.map((place) =>
            place.id === 'c1' ? { ...place, headline } : place
          ),
        },
      };
    };
    const OLD = 'Plug in. Go to bed.';
    const NEW = 'Charge while you sleep.';
    const now = reviewAd('av_1', {
      headline: NEW,
      copy_hash: 'd'.repeat(64),
    });

    /** The ad's page on the old ideas, with every later read of them this. */
    async function openOld(next: Promise<unknown>) {
      mockGateway.listMarketingIdeasQc.mockResolvedValue(
        ok(qcState(upload(OLD)))
      );
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        ok(reviewState([now]))
      );
      mockGateway.getMarketingIdeas
        .mockResolvedValueOnce(ok(upload(OLD)))
        .mockReturnValue(next);
      render(
        <Fresh>
          <IdeasPage product={product()} />
        </Fresh>
      );
      await screen.findByRole('heading', { level: 2, name: /claims/ });
      fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
      const edit = await screen.findByTestId('edit-ad');
      await within(edit).findByText('The check found nothing wrong');
      await waitFor(() =>
        expect(
          within(edit).getByRole('button', { name: 'Reject' })
        ).toBeEnabled()
      );
      return edit;
    }

    it('passes only once the page shows it', async () => {
      let answer: (value: unknown) => void = () => undefined;
      const edit = await openOld(
        new Promise((resolve) => {
          answer = resolve;
        })
      );
      const pass = within(edit).getByRole('button', { name: 'Pass' });
      expect(within(edit).getByText(OLD)).toBeInTheDocument();
      expect(pass).toBeDisabled();
      fireEvent.click(pass);
      expect(mockGateway.passMarketingAd).not.toHaveBeenCalled();
      expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(2);

      await act(async () => answer(ok(upload(NEW))));
      expect(within(edit).getByText(NEW)).toBeInTheDocument();
      expect(within(edit).queryByText(OLD)).toBeNull();
      await waitFor(() => expect(pass).toBeEnabled());
      mockGateway.passMarketingAd.mockResolvedValue(
        ok(reviewState([{ ...now, pass_state: 'counts' }]))
      );
      fireEvent.click(pass);
      await waitFor(() =>
        expect(mockGateway.passMarketingAd).toHaveBeenCalledWith(
          expect.objectContaining({
            assetVersionId: 'av_1',
            body: {
              notice: 'pass_is_check',
              copy_hash: 'd'.repeat(64),
              check_id: 'check_av_1',
            },
          })
        )
      );
    });

    it('reads the review again too, which may be the older one', async () => {
      // The page's first reads crossed a change: the ideas have it already.
      mockGateway.listMarketingIdeasQc.mockResolvedValue(
        ok(qcState(upload(NEW)))
      );
      mockGateway.getMarketingIdeasReview
        .mockResolvedValueOnce(ok(reviewState([{ ...now, headline: OLD }])))
        .mockResolvedValue(ok(reviewState([now])));
      await openEdit(0, upload(NEW));
      const edit = screen.getByTestId('edit-ad');
      expect(within(edit).getByText(NEW)).toBeInTheDocument();
      await within(edit).findByText('The check found nothing wrong');
      // Nothing else changes, and nobody comes back to the page.
      await waitFor(() =>
        expect(within(edit).getByRole('button', { name: 'Pass' })).toBeEnabled()
      );
      expect(mockGateway.getMarketingIdeasReview).toHaveBeenCalledTimes(2);
    });

    it('does not ask over and over while the two still differ', async () => {
      const edit = await openOld(Promise.resolve(ok(upload(OLD))));
      for (let turn = 0; turn < 5; turn += 1) await act(async () => undefined);
      expect(within(edit).getByRole('button', { name: 'Pass' })).toBeDisabled();
      expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(2);
    });
  });

  describe('a refused pass (U42)', () => {
    /** Whether `later` comes after `earlier` on the page. */
    const follows = (earlier: HTMLElement, later: HTMLElement) =>
      Boolean(
        earlier.compareDocumentPosition(later) &
        Node.DOCUMENT_POSITION_FOLLOWING
      );

    it('is said beside the buttons, and only there', async () => {
      const edit = await openReviewed(0, [reviewAd('av_1')]);
      const pass = within(edit).getByRole('button', { name: 'Pass' });
      await waitFor(() => expect(pass).toBeEnabled());
      mockGateway.passMarketingAd.mockResolvedValue({
        kind: 'problem',
        status: 409,
        problem: { status: 409, title: 'x', code: 'ad_changed' },
        meta: {},
      });
      fireEvent.click(pass);
      const said = await screen.findByText(/This ad just changed/);
      // `findByText` found one: it is not said twice.
      expect(edit).toContainElement(said);
      expect(
        follows(within(edit).getByRole('button', { name: 'Reject' }), said)
      ).toBe(true);
      expect(
        follows(
          said,
          within(edit).getByRole('heading', { name: 'Work on this image' })
        )
      ).toBe(true);
      expect(said).toHaveAttribute('role', 'alert');
    });

    it('stays at the bottom of the page while the switch is off', async () => {
      env.passIsCheckEnabled = false;
      mockGateway.listMarketingIdeasQc.mockResolvedValue(
        ok(qcState(editDetail()))
      );
      await openEdit(0);
      const edit = screen.getByTestId('edit-ad');
      const pass = within(edit).getByRole('button', { name: 'Pass' });
      await waitFor(() => expect(pass).toBeEnabled());
      mockGateway.recordMarketingAdQc.mockResolvedValue({
        kind: 'problem',
        status: 404,
        problem: { status: 404, title: 'x', code: 'ad_not_found' },
        meta: {},
      });
      fireEvent.click(pass);
      const said = await screen.findByRole('alert');
      expect(edit).not.toContainElement(said);
    });

    it("is not said beside another ad's buttons", async () => {
      mockGateway.listMarketingIdeasQc.mockResolvedValue(
        ok(qcState(editDetail()))
      );
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        ok(reviewState([reviewAd('av_1'), reviewAd('av_3')]))
      );
      mockGateway.getMarketingIdeas.mockResolvedValue(ok(editDetail()));
      render(
        <Fresh>
          <IdeasPage product={product()} />
        </Fresh>
      );
      await screen.findByRole('heading', { level: 2, name: /claims/ });
      const [first] = screen.getAllByTestId('ad-card');
      const pass = within(first).getByRole('button', { name: 'Pass' });
      await waitFor(() => expect(pass).toBeEnabled());
      let refuse: (answer: unknown) => void = () => undefined;
      mockGateway.passMarketingAd.mockReturnValue(
        new Promise((resolve) => {
          refuse = resolve;
        })
      );
      fireEvent.click(pass);
      // On to another ad while the answer is on its way.
      fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[2]);
      const edit = await screen.findByTestId('edit-ad');
      await act(async () =>
        refuse({
          kind: 'problem',
          status: 409,
          problem: { status: 409, title: 'x', code: 'ad_changed' },
          meta: {},
        })
      );
      const said = await screen.findByText(/This ad just changed/);
      expect(edit).not.toContainElement(said);
    });
  });

  it('keeps what is typed when the ideas cannot be read again (U49)', async () => {
    const edit = await openReviewed(0, [reviewAd('av_1')]);
    const pass = within(edit).getByRole('button', { name: 'Pass' });
    await waitFor(() => expect(pass).toBeEnabled());
    const headline = within(edit).getByLabelText('Headline');
    const typed = 'My new headline, not saved yet.';
    fireEvent.change(headline, { target: { value: typed } });
    openDetails(within(edit).getByText('Upscale, remove background or erase'));
    const paid = () => [
      within(edit).getByRole('button', { name: 'Make it again as it is' }),
      within(edit).getByRole('button', { name: 'See what it costs' }),
    ];
    await waitFor(() => paid().forEach((start) => expect(start).toBeEnabled()));
    const passed = ok(
      reviewState([reviewAd('av_1', { pass_state: 'counts', reasons: [] })])
    );
    mockGateway.passMarketingAd.mockResolvedValue(passed);
    mockGateway.getMarketingIdeasReview.mockResolvedValue(passed);
    mockGateway.getMarketingIdeas.mockResolvedValue({
      kind: 'problem',
      status: 504,
      problem: { status: 504, title: 'x', code: 'gateway_timeout' },
      meta: {},
    });
    fireEvent.click(pass);
    const stale = await within(edit).findByText(
      "We couldn't load the latest. This is what we read before"
    );
    expect(stale).toHaveAttribute('role', 'alert');
    // Beside the buttons, and only there.
    expect(screen.getAllByText(stale.textContent!)).toHaveLength(1);
    expect(
      stale.compareDocumentPosition(
        within(edit).getByRole('button', { name: 'Passed' })
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(within(edit).getByLabelText('Headline')).toBe(headline);
    expect(headline).toHaveValue(typed);
    // An image asked for from an old page could be made twice.
    for (const start of paid()) expect(start).toBeDisabled();

    const ideas = mockGateway.getMarketingIdeas.mock.calls.length;
    const reviews = mockGateway.getMarketingIdeasReview.mock.calls.length;
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok({ ...editDetail(), revision: 4 })
    );
    fireEvent.click(within(edit).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(stale).not.toBeInTheDocument());
    expect(mockGateway.getMarketingIdeas).toHaveBeenCalledTimes(ideas + 1);
    expect(
      mockGateway.getMarketingIdeasReview.mock.calls.length
    ).toBeGreaterThan(reviews);
    expect(within(edit).getByLabelText('Headline')).toBe(headline);
    expect(headline).toHaveValue(typed);
    for (const start of paid()) expect(start).toBeEnabled();
  });

  it("does not bring a card's refused pass along (U42, U51)", async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(editDetail()))
    );
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviewState([reviewAd('av_1')]))
    );
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(editDetail()));
    render(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    await screen.findByRole('heading', { level: 2, name: /claims/ });
    const [first] = screen.getAllByTestId('ad-card');
    const pass = within(first).getByRole('button', { name: 'Pass' });
    await waitFor(() => expect(pass).toBeEnabled());
    mockGateway.passMarketingAd.mockResolvedValue({
      kind: 'problem',
      status: 409,
      problem: { status: 409, title: 'x', code: 'ad_changed' },
      meta: {},
    });
    fireEvent.click(pass);
    await within(first).findByText(/This ad just changed/);
    fireEvent.click(within(first).getByRole('button', { name: 'Edit' }));
    await screen.findByTestId('edit-ad');
    expect(screen.queryByText(/This ad just changed/)).toBeNull();
  });

  it('says beside Pass that the review could not be read (U34)', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(editDetail()))
    );
    mockGateway.getMarketingIdeasReview.mockResolvedValue({
      kind: 'problem',
      status: 503,
      problem: { status: 503, title: 'x', code: 'workspace_unavailable' },
      meta: {},
    });
    await openEdit(0);
    const edit = screen.getByTestId('edit-ad');
    await within(edit).findByText(/We couldn't load what the check found/);
    expect(within(edit).getByRole('button', { name: 'Pass' })).toBeDisabled();
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviewState([reviewAd('av_1')]))
    );
    fireEvent.click(within(edit).getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(within(edit).getByRole('button', { name: 'Pass' })).toBeEnabled()
    );
  });
});
