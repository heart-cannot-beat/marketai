/**
 * @jest-environment jsdom
 */
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { SWRConfig } from 'swr';
import { GroupHandoff } from '@/components/tests/GroupHandoff';
import type { components } from '@/lib/domain-client/generated/domain-v1';

/**
 * "Hand off to localization" on the test page (ads-first step 3 design §5.4,
 * §5.5, §5.7; #420): which images may go and why not, the offer that fits or
 * the Owner's short form, a Member without an offer, a source market
 * localization does not take, and what the block says once handed off or
 * when a handoff has to be confirmed again.
 */
type Options = components['schemas']['EvidenceHandoffOptions'];
type Offer = components['schemas']['EvidenceOfferOption'];
type Existing = components['schemas']['ExistingEvidenceHandoff'];

let mockRole: 'OWNER' | 'MEMBER' = 'OWNER';
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: mockRole },
  }),
}));
const mockGateway = {
  getMarketingEvidenceHandoff: jest.fn(),
  confirmMarketingGroupHandoff: jest.fn(),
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

function ok<T>(data: T, status = 200) {
  return {
    kind: status === 201 ? ('created' as const) : ('ok' as const),
    status,
    data,
    meta: {},
  };
}
function refused(code: string, status = 409) {
  return {
    kind: 'problem' as const,
    status,
    problem: {
      type: 'about:blank',
      title: code,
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

const FORM = {
  product: 'Acme Charge 65W charger',
  landing_page: 'https://acme-charge.example/65w',
  market: 'US',
  placement: 'Advantage+ placements',
  locale: 'en-US',
  country: 'US',
  currency: 'USD',
  valid_from: '2026-12-09',
};
const OFFER: Offer = {
  id: 'libver_offer_1',
  label: 'Acme Charge 65W · AC-65W-01',
  product: 'Acme Charge 65W charger',
  context: {
    market: 'US',
    placement: 'Advantage+ placements',
    locale: 'en-US',
    country: 'US',
    currency: 'USD',
  },
  item: { sku: 'AC-65W-01', quantity: 1 },
  landing_page: 'https://acme-charge.example/65w',
} as Offer;

function ad(id: string, label: string, over: Record<string, unknown> = {}) {
  return {
    asset_version_id: id,
    label,
    available: true,
    reason: null,
    params: null,
    spend: '355.00',
    purchases: '14',
    ...over,
  };
}
function handed(asset: string, over: Partial<Existing> = {}): Existing {
  return {
    decision_id: `mhdec_${asset}`,
    asset_version_id: asset,
    evaluation_id: 'ev_1',
    current: true,
    reason: null,
    params: null,
    scope: 'exact_asset_only',
    ...over,
  } as Existing;
}
function optionsOf(over: Partial<Options> = {}): Options {
  return {
    revision: 7,
    evaluation_id: 'ev_1',
    assets: [],
    groups: [
      {
        id: 'g_title',
        name: 'New headline: one is enough for a trip',
        assets: [
          ad('av_a', 'Acme Charge 65W · Trip A'),
          ad('av_b', 'Acme Charge 65W · Trip B', {
            spend: '347.00',
            purchases: '12',
          }),
        ],
      },
    ],
    offers: [],
    existing: [],
    source_accepted: true,
    offer_form: FORM,
    offer_form_reason: null,
    can_publish_offer: true,
    evidence_source: 'user_supplied_delivery',
    no_meta_writes: true,
    ...over,
  } as Options;
}

function reads(...answers: Options[]) {
  mockGateway.getMarketingEvidenceHandoff.mockReset();
  answers.forEach((answer, index) => {
    const result = ok({ id: 'mr_1', data: answer });
    if (index === answers.length - 1)
      mockGateway.getMarketingEvidenceHandoff.mockResolvedValue(result);
    else mockGateway.getMarketingEvidenceHandoff.mockResolvedValueOnce(result);
  });
}

async function renderBlock() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <GroupHandoff roundId="mr_1" currency="USD" stamp="ev_1" />
    </SWRConfig>
  );
  return (await screen.findAllByTestId('group-handoff'))[0];
}

const tick = (name: RegExp) => screen.getByRole('checkbox', { name });
const confirmButton = () => screen.getByTestId('handoff-confirm');

beforeEach(() => {
  mockRole = 'OWNER';
  mockGateway.confirmMarketingGroupHandoff.mockReset();
  mockGateway.confirmMarketingGroupHandoff.mockResolvedValue(
    ok(
      {
        id: 'mr_1',
        data: {
          decision_ids: ['mhdec_av_a', 'mhdec_av_b'],
          offer_version_id: 'libver_new',
          offer_published: true,
          evidence_origin: 'marketing_business_target',
          no_meta_writes: true,
        },
      },
      201
    )
  );
});

describe('the images of a group that met the goal', () => {
  it('ticks every image that may go, with its own spend and orders', async () => {
    reads(optionsOf());
    const block = await renderBlock();

    expect(
      within(block).getByRole('heading', {
        name: '“New headline: one is enough for a trip” met the goal by orders: hand off to localization',
      })
    ).toBeInTheDocument();
    const rows = within(block).getAllByTestId('handoff-ad');
    expect(rows).toHaveLength(2);
    expect(tick(/Trip A/)).toBeChecked();
    expect(tick(/Trip B/)).toBeChecked();
    expect(rows[0]).toHaveTextContent('Spent $355 · 14 orders');
    expect(rows[1]).toHaveTextContent('Spent $347 · 12 orders');
    expect(block).toHaveTextContent(
      'These ads met the goal together; each ad’s own orders are for reference only.'
    );
    expect(
      within(rows[0]).getByRole('img', { name: 'Acme Charge 65W · Trip A' })
    ).toHaveAttribute('src', 'blob:image-av_a');
    // Nothing internal is written out.
    expect(block).not.toHaveTextContent(/av_a|ev_1|mr_1|libver/);
  });

  it('leaves an image that cannot go unticked and unclickable, with the reason', async () => {
    reads(
      optionsOf({
        groups: [
          {
            id: 'g_title',
            name: 'New headline',
            assets: [
              ad('av_a', 'Trip A'),
              ad('av_b', 'Trip B', {
                available: false,
                reason: 'marketing_asset_failed_in_group',
              }),
            ],
          },
        ],
      })
    );
    const block = await renderBlock();

    expect(tick(/Trip A/)).toBeChecked();
    expect(tick(/Trip B/)).not.toBeChecked();
    expect(tick(/Trip B/)).toBeDisabled();
    expect(within(block).getByTestId('handoff-unavailable')).toHaveTextContent(
      "Can’t be handed off: This group passed by orders, but this image's own results clearly missed the target, so it can't be handed off."
    );
  });

  it('shows no offer and no button when none of its images can go', async () => {
    reads(
      optionsOf({
        groups: [
          {
            id: 'g_title',
            name: 'New headline',
            assets: [
              ad('av_a', 'Trip A', {
                available: false,
                reason: 'marketing_handoff_ad_not_exportable',
              }),
            ],
          },
        ],
      })
    );
    const block = await renderBlock();

    expect(within(block).getByTestId('handoff-unavailable')).toHaveTextContent(
      /^Can’t be handed off: This ad can't be used right now/
    );
    expect(screen.queryByTestId('handoff-short-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('handoff-confirm')).not.toBeInTheDocument();
  });

  it('draws one block for each group of the round', async () => {
    reads(
      optionsOf({
        groups: [
          { id: 'g_1', name: 'First', assets: [ad('av_a', 'Trip A')] },
          { id: 'g_2', name: 'Second', assets: [ad('av_b', 'Trip B')] },
        ],
      })
    );
    await renderBlock();
    expect(screen.getAllByTestId('group-handoff')).toHaveLength(2);
  });
});

describe('an Owner with no offer that fits', () => {
  it('fills the short form: what the round fixed is read-only, the SKU is empty and the quantity 1', async () => {
    reads(optionsOf());
    await renderBlock();

    const form = screen.getByTestId('handoff-short-form');
    expect(form).toHaveTextContent('Acme Charge 65W charger');
    expect(form).toHaveTextContent('https://acme-charge.example/65w');
    expect(form).toHaveTextContent(
      'United States · US Dollar · Advantage+ placements · en-US'
    );
    expect(form).toHaveTextContent('December 9, 2026');
    expect(screen.getByLabelText('SKU')).toHaveValue('');
    expect(screen.getByLabelText('Quantity')).toHaveValue(1);
    expect(screen.getByLabelText('Variant name (optional)')).toHaveValue('');
    expect(screen.getByLabelText('End date (optional)')).toHaveValue('');
    // No price and no free-text basis: only these four fields are typed.
    expect(within(form).getAllByRole('textbox')).toHaveLength(2);
    expect(within(form).getAllByRole('spinbutton')).toHaveLength(1);
    expect(screen.getByTestId('group-handoff')).toHaveTextContent(
      'Versions for other markets are reviewed in localization itself; they don’t go through the check on the ad ideas page.'
    );
  });

  it('confirms only with a SKU, a whole quantity and the confirmation ticked', async () => {
    reads(optionsOf());
    await renderBlock();

    expect(confirmButton()).toBeDisabled();
    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('SKU'), {
      target: { value: '   ' },
    });
    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('SKU'), {
      target: { value: 'AC-65W-01' },
    });
    fireEvent.change(screen.getByLabelText('Quantity'), {
      target: { value: '0' },
    });
    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Quantity'), {
      target: { value: '2' },
    });
    // A change to what is confirmed asks for the confirmation again.
    expect(tick(/I confirm that this product/)).not.toBeChecked();
    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeEnabled();
    fireEvent.click(tick(/Trip A/));
    fireEvent.click(tick(/Trip B/));
    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeDisabled();
  });

  it('publishes the offer and hands the ticked images off in one confirmation, then says so', async () => {
    reads(
      optionsOf(),
      optionsOf({
        revision: 8,
        offers: [OFFER],
        existing: [handed('av_a')],
      })
    );
    await renderBlock();

    fireEvent.click(tick(/Trip B/));
    fireEvent.change(screen.getByLabelText('SKU'), {
      target: { value: ' AC-65W-01 ' },
    });
    fireEvent.change(screen.getByLabelText('Variant name (optional)'), {
      target: { value: 'White' },
    });
    fireEvent.change(screen.getByLabelText('End date (optional)'), {
      target: { value: '2027-03-31' },
    });
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledTimes(1)
    );
    expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledWith({
      workspaceSlug: 'acme',
      roundId: 'mr_1',
      expectedRevision: 7,
      actionInstanceId: expect.any(String),
      body: {
        evaluation_id: 'ev_1',
        asset_version_ids: ['av_a'],
        confirms_tested_context: true,
        offer: {
          sku: 'AC-65W-01',
          quantity: 1,
          variant_label: 'White',
          valid_to: '2027-03-31',
        },
      },
    });

    expect(await screen.findByTestId('handoff-done')).toHaveTextContent(
      'Handed off to localization (1 ad)'
    );
    expect(
      screen.getByRole('link', { name: 'Open localization' })
    ).toHaveAttribute('href', '/w/acme/localization?source=mhdec_av_a');
    // The one handed off is no longer to be ticked. The one left out stays
    // as the user left it, and can still go later.
    expect(tick(/Trip A/)).toBeDisabled();
    expect(tick(/Trip B/)).not.toBeChecked();
    expect(tick(/Trip B/)).toBeEnabled();
    expect(confirmButton()).toBeDisabled();
  });

  it('says why a refused confirmation was refused and reads the round again', async () => {
    reads(optionsOf());
    mockGateway.confirmMarketingGroupHandoff.mockResolvedValue(
      refused('handoff_offer_invalid', 422)
    );
    await renderBlock();

    fireEvent.change(screen.getByLabelText('SKU'), {
      target: { value: 'AC-65W-01' },
    });
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The offer didn’t pass its checks. Check the SKU, the quantity and the end date (it can’t be before the start date).'
    );
    await waitFor(() =>
      expect(mockGateway.getMarketingEvidenceHandoff).toHaveBeenCalledTimes(2)
    );
    expect(tick(/I confirm that this product/)).not.toBeChecked();
    expect(screen.getByLabelText('SKU')).toHaveValue('AC-65W-01');
  });

  it('sends the same command again when no answer came back', async () => {
    reads(optionsOf());
    mockGateway.confirmMarketingGroupHandoff
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(refused('stale_round_revision'));
    await renderBlock();

    fireEvent.change(screen.getByLabelText('SKU'), {
      target: { value: 'AC-65W-01' },
    });
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());
    expect(
      await screen.findByText(
        'No answer came. Try again; it will not be done twice.'
      )
    ).toBeInTheDocument();
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledTimes(2)
    );
    const [first, second] =
      mockGateway.confirmMarketingGroupHandoff.mock.calls.map(
        ([call]) => call.actionInstanceId
      );
    expect(second).toBe(first);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This round changed. Refresh and retry.'
    );
  });

  it('has no form for a product with no published version, and says so', async () => {
    reads(
      optionsOf({
        offer_form: null,
        offer_form_reason: 'handoff_product_not_published',
      })
    );
    await renderBlock();

    expect(screen.getByTestId('handoff-no-form')).toHaveTextContent(
      'This product has no published version in your creative library, so a new offer can’t be created. Publish the product there first.'
    );
    expect(screen.queryByTestId('handoff-short-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('handoff-confirm')).not.toBeInTheDocument();
  });
});

describe('an offer that fits', () => {
  it('is chosen already when it is the only one, and an Owner may still make a new one', async () => {
    reads(optionsOf({ offers: [OFFER] }));
    const block = await renderBlock();

    const existing = screen.getByRole('radio', {
      name: /Acme Charge 65W · AC-65W-01/,
    });
    expect(existing).toBeChecked();
    expect(block).toHaveTextContent('SKU AC-65W-01 × 1');
    expect(screen.queryByTestId('handoff-short-form')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Create a new offer' }));
    expect(screen.getByTestId('handoff-short-form')).toBeInTheDocument();
    fireEvent.click(existing);
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledTimes(1)
    );
    expect(
      mockGateway.confirmMarketingGroupHandoff.mock.calls[0][0].body
    ).toEqual({
      evaluation_id: 'ev_1',
      asset_version_ids: ['av_a', 'av_b'],
      confirms_tested_context: true,
      offer_version_id: 'libver_offer_1',
    });
  });

  it('has to be picked when several fit', async () => {
    reads(
      optionsOf({
        offers: [
          OFFER,
          { ...OFFER, id: 'libver_offer_2', label: 'Acme Charge 65W · pair' },
        ],
      })
    );
    await renderBlock();

    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeDisabled();
    fireEvent.click(
      screen.getByRole('radio', { name: /Acme Charge 65W · pair/ })
    );
    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeEnabled();
  });
});

describe('what the block sends is what it shows', () => {
  const second = {
    ...OFFER,
    id: 'libver_offer_2',
    label: 'Acme Charge 65W · pair',
  } as Offer;
  const pickAndConfirm = (name: RegExp) => {
    fireEvent.click(screen.getByRole('radio', { name }));
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());
  };

  it('drops a chosen offer that stopped fitting, and an Owner gets the short form', async () => {
    reads(optionsOf({ offers: [OFFER, second] }), optionsOf({ revision: 8 }));
    mockGateway.confirmMarketingGroupHandoff.mockResolvedValue(
      refused('handoff_offer_not_applicable')
    );
    await renderBlock();
    pickAndConfirm(/Acme Charge 65W · pair/);

    expect(await screen.findByTestId('handoff-short-form')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The offer market or validity period does not cover the test and current use.'
    );
    // Nothing of the old choice is left to send.
    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('SKU'), {
      target: { value: 'AC-65W-02' },
    });
    fireEvent.click(tick(/I confirm that this product/));
    mockGateway.confirmMarketingGroupHandoff.mockClear();
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledTimes(1)
    );
    const sent = mockGateway.confirmMarketingGroupHandoff.mock.calls[0][0];
    expect(sent.expectedRevision).toBe(8);
    expect(sent.body).not.toHaveProperty('offer_version_id');
    expect(sent.body.offer).toMatchObject({ sku: 'AC-65W-02', quantity: 1 });
  });

  it('asks for the confirmation again when the offer it was given for is replaced', async () => {
    reads(
      optionsOf({ offers: [OFFER, second] }),
      optionsOf({ offers: [OFFER] })
    );
    mockGateway.confirmMarketingGroupHandoff.mockResolvedValueOnce(
      refused('handoff_offer_not_applicable')
    );
    await renderBlock();
    pickAndConfirm(/Acme Charge 65W · pair/);

    await screen.findByRole('alert');
    // The one offer left is chosen, and shown as chosen; the tick is gone.
    await waitFor(() =>
      expect(
        screen.getByRole('radio', { name: /Acme Charge 65W · AC-65W-01/ })
      ).toBeChecked()
    );
    expect(tick(/I confirm that this product/)).not.toBeChecked();
    expect(confirmButton()).toBeDisabled();
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledTimes(2)
    );
    expect(
      mockGateway.confirmMarketingGroupHandoff.mock.calls[1][0].body
    ).toMatchObject({ offer_version_id: 'libver_offer_1' });
  });

  it('asks for the confirmation again when an image is left out', async () => {
    reads(optionsOf({ offers: [OFFER] }));
    await renderBlock();
    fireEvent.click(tick(/I confirm that this product/));
    expect(confirmButton()).toBeEnabled();
    fireEvent.click(tick(/Trip B/));
    expect(tick(/I confirm that this product/)).not.toBeChecked();
    expect(confirmButton()).toBeDisabled();
  });

  it('cannot be changed while a command has no answer: only the same command goes again', async () => {
    reads(optionsOf());
    mockGateway.confirmMarketingGroupHandoff.mockRejectedValueOnce(
      new Error('network')
    );
    await renderBlock();
    fireEvent.change(screen.getByLabelText('SKU'), {
      target: { value: 'AC-65W-01' },
    });
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());

    await screen.findByText(
      'No answer came. Try again; it will not be done twice.'
    );
    // A changed short form would be a second offer under a new key.
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    for (const field of [
      screen.getByLabelText('SKU'),
      screen.getByLabelText('Quantity'),
      screen.getByLabelText('Variant name (optional)'),
      screen.getByLabelText('End date (optional)'),
      tick(/Trip A/),
      tick(/Trip B/),
      tick(/I confirm that this product/),
    ])
      expect(field).toBeDisabled();
    // The round was read again, in case the command was written after all.
    expect(mockGateway.getMarketingEvidenceHandoff).toHaveBeenCalledTimes(2);

    mockGateway.getMarketingEvidenceHandoff.mockResolvedValue(
      ok({
        id: 'mr_1',
        data: optionsOf({
          offers: [OFFER],
          existing: [handed('av_a'), handed('av_b')],
        }),
      })
    );
    fireEvent.click(confirmButton());
    expect(await screen.findByTestId('handoff-done')).toBeInTheDocument();
    const [first, again] =
      mockGateway.confirmMarketingGroupHandoff.mock.calls.map(([call]) => call);
    expect(again.actionInstanceId).toBe(first.actionInstanceId);
    expect(again.body).toEqual(first.body);
    expect(
      screen.queryByText(
        'No answer came. Try again; it will not be done twice.'
      )
    ).not.toBeInTheDocument();
  });

  it('shows what was written when only the answer was lost, with nothing left to send', async () => {
    reads(
      optionsOf(),
      optionsOf({
        offers: [OFFER],
        existing: [handed('av_a'), handed('av_b')],
      })
    );
    mockGateway.confirmMarketingGroupHandoff.mockRejectedValueOnce(
      new Error('network')
    );
    await renderBlock();
    fireEvent.change(screen.getByLabelText('SKU'), {
      target: { value: 'AC-65W-01' },
    });
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());

    expect(await screen.findByTestId('handoff-done')).toHaveTextContent(
      'Handed off to localization (2 ads)'
    );
    expect(
      screen.queryByText(
        'No answer came. Try again; it will not be done twice.'
      )
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('handoff-confirm')).not.toBeInTheDocument();
    expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledTimes(1);
  });
});

describe('a Member', () => {
  beforeEach(() => {
    mockRole = 'MEMBER';
  });

  it('is told the offer is the Owner’s to make when none fits', async () => {
    reads(optionsOf({ can_publish_offer: false }));
    const block = await renderBlock();

    expect(within(block).getByTestId('handoff-owner-needed')).toHaveTextContent(
      'The offer has to be created by an Owner. Ask an Owner to open this page and confirm.'
    );
    expect(screen.queryByTestId('handoff-short-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('handoff-confirm')).not.toBeInTheDocument();
    // The images are still shown, so the Member sees what the Owner will confirm.
    expect(within(block).getAllByTestId('handoff-ad')).toHaveLength(2);
  });

  it('confirms with an offer that fits, and cannot make a new one', async () => {
    reads(optionsOf({ can_publish_offer: false, offers: [OFFER] }));
    await renderBlock();

    expect(
      screen.queryByRole('radio', { name: 'Create a new offer' })
    ).not.toBeInTheDocument();
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledTimes(1)
    );
    expect(
      mockGateway.confirmMarketingGroupHandoff.mock.calls[0][0].body
    ).toMatchObject({ offer_version_id: 'libver_offer_1' });
  });
});

describe('a source market localization does not take', () => {
  it('says so in one sentence, with no images to tick and no form', async () => {
    reads(
      optionsOf({
        source_accepted: false,
        offer_form: null,
        offer_form_reason: 'handoff_source_market_not_accepted',
        groups: [
          {
            id: 'g_title',
            name: 'New headline',
            assets: [
              ad('av_a', 'Trip A', {
                available: false,
                reason: 'handoff_source_market_not_accepted',
              }),
            ],
          },
        ],
      })
    );
    const block = await renderBlock();

    expect(
      within(block).getByTestId('handoff-source-not-accepted')
    ).toHaveTextContent(
      'Localization currently accepts only US-market, English, US-dollar ads as sources.'
    );
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByTestId('handoff-short-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('handoff-confirm')).not.toBeInTheDocument();
  });
});

describe('after the handoff', () => {
  it('says how many were handed off and links each to localization', async () => {
    reads(
      optionsOf({
        offers: [OFFER],
        existing: [handed('av_a'), handed('av_b')],
      })
    );
    const block = await renderBlock();

    expect(within(block).getByTestId('handoff-done')).toHaveTextContent(
      'Handed off to localization (2 ads)'
    );
    const links = within(block).getAllByRole('link', {
      name: 'Open localization',
    });
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/w/acme/localization?source=mhdec_av_a',
      '/w/acme/localization?source=mhdec_av_b',
    ]);
    // Nothing is left to hand off: no offer to choose, nothing to confirm.
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByTestId('handoff-confirm')).not.toBeInTheDocument();
  });

  it('says a handoff that no longer stands needs confirming again, why, and lets it be confirmed', async () => {
    reads(
      optionsOf({
        offers: [OFFER],
        existing: [
          handed('av_a', {
            current: false,
            reason: 'handoff_commercial_version_unavailable',
          }),
          handed('av_b'),
        ],
      })
    );
    const block = await renderBlock();

    expect(within(block).getByTestId('handoff-done')).toHaveTextContent(
      'Handed off to localization (1 ad)'
    );
    expect(within(block).getByTestId('handoff-reconfirm')).toHaveTextContent(
      'Needs confirming again: The product or offer version is unpublished, withdrawn or unavailable.'
    );
    expect(tick(/Trip A/)).toBeChecked();
    expect(tick(/Trip B/)).toBeDisabled();
    fireEvent.click(tick(/I confirm that this product/));
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(mockGateway.confirmMarketingGroupHandoff).toHaveBeenCalledTimes(1)
    );
    expect(
      mockGateway.confirmMarketingGroupHandoff.mock.calls[0][0].body
    ).toMatchObject({ asset_version_ids: ['av_a'] });
  });

  it('counts an image as handed off when a later handoff of it stands', async () => {
    reads(
      optionsOf({
        offers: [OFFER],
        existing: [
          handed('av_a', {
            decision_id: 'mhdec_old',
            current: false,
            reason: 'handoff_commercial_version_unavailable',
          }),
          handed('av_a', { decision_id: 'mhdec_new' }),
        ],
      })
    );
    const block = await renderBlock();

    expect(screen.queryByTestId('handoff-reconfirm')).not.toBeInTheDocument();
    expect(
      within(block).getByRole('link', { name: 'Open localization' })
    ).toHaveAttribute('href', '/w/acme/localization?source=mhdec_new');
  });

  it('says a handoff has to be confirmed again when its image can no longer go', async () => {
    reads(
      optionsOf({
        groups: [
          {
            id: 'g_title',
            name: 'New headline',
            assets: [
              ad('av_a', 'Trip A', {
                available: false,
                reason: 'marketing_handoff_ad_not_exportable',
              }),
            ],
          },
        ],
        existing: [
          handed('av_a', {
            current: false,
            reason: 'marketing_handoff_ad_not_exportable',
          }),
        ],
      })
    );
    const block = await renderBlock();

    expect(screen.queryByTestId('handoff-done')).not.toBeInTheDocument();
    expect(within(block).getByTestId('handoff-reconfirm')).toHaveTextContent(
      /^Needs confirming again: This ad can't be used right now/
    );
    expect(tick(/Trip A/)).toBeDisabled();
  });
});

describe('reading the round', () => {
  it('draws nothing while reading, and nothing for a round with no group to hand off', async () => {
    reads(optionsOf({ groups: [] }));
    const { container } = render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <GroupHandoff roundId="mr_1" currency="USD" stamp="ev_1" />
      </SWRConfig>
    );
    expect(container).toBeEmptyDOMElement();
    await waitFor(() =>
      expect(mockGateway.getMarketingEvidenceHandoff).toHaveBeenCalledWith({
        workspaceSlug: 'acme',
        roundId: 'mr_1',
      })
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('says a failed read failed and reads again on request', async () => {
    mockGateway.getMarketingEvidenceHandoff.mockReset();
    mockGateway.getMarketingEvidenceHandoff
      .mockResolvedValueOnce(refused('round_not_found', 404))
      .mockResolvedValue(ok({ id: 'mr_1', data: optionsOf() }));
    render(
      <SWRConfig
        value={{
          provider: () => new Map(),
          dedupingInterval: 0,
          shouldRetryOnError: false,
        }}
      >
        <GroupHandoff roundId="mr_1" currency="USD" stamp="ev_1" />
      </SWRConfig>
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t read what can be handed off to localization.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('group-handoff')).toBeInTheDocument();
  });
});
