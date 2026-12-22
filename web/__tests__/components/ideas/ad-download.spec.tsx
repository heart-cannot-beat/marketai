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
import type { ReviewAd } from '@/lib/ideas/review';
import zh from '../../../locales/zh-CN/ideas.json';
import {
  ad,
  checksQuote,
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
 * Downloading the passed ads straight from the bottom bar while passing is
 * checking (design 2026-12-18 §5.4, #383): no check before downloading; the
 * bar says what can leave, what stays behind and why, and saves the files.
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
  listMarketingIdeasQc: jest.fn(),
  listMarketingClaimResults: jest.fn(),
  recordMarketingAdQc: jest.fn(),
  getMarketingIdeasReview: jest.fn(),
  passMarketingAd: jest.fn(),
  verifyMarketingIdeas: jest.fn(),
  downloadMarketingIdeas: jest.fn(),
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
const mockDownloadBlob = jest.fn();
jest.mock('@/lib/domain-client/upload-deps', () => ({
  useBlobTransferClient: () => ({ downloadBlob: mockDownloadBlob }),
}));
const mockSaveBlob = jest.fn();
jest.mock('@/lib/ideas/save-file', () => ({
  saveBlob: (...args: unknown[]) => mockSaveBlob(...args),
}));
jest.mock('@/hooks/products/useWorkspaceProducts', () => ({
  useWorkspaceProducts: () => ({ refresh: jest.fn() }),
}));

type Detail = ReturnType<typeof ideasDetail>;
type Marks = Parameters<typeof qcState>[1];
type Code = ReviewAd['reasons'][number]['code'];

function ok<T>(data: T, status = 200) {
  const kind = status === 201 ? 'created' : 'ok';
  return { kind, status, data, meta: {} };
}

function refused(code: string, params?: Record<string, unknown>, status = 409) {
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
      ...(params ? { params } : {}),
    },
    meta: {},
  };
}

/** What the server hands out for these ads, one file each. */
const files = (ids: string[]) =>
  ok(
    {
      id: 'mid_1',
      project_id: 'mp_secret',
      downloads: ids.map((id) => ({
        asset_version_id: id,
        combination_id: 'c1',
        filename: `ad-MK-00000${id.slice(-1)}.png`,
        intent_id: `di_${id}`,
        expires_at: '2026-11-18T10:05:00+00:00',
        download_grant: {
          url: `https://files.example/${id}`,
          kind: 'signed_get',
          headers: {},
          content_disposition: 'attachment',
        },
      })),
    },
    201
  );

const because = (...codes: Code[]) => codes.map((code) => ({ code }));
/** Passed, and nothing keeps it. */
const LEAVES: Partial<ReviewAd> = {
  pass_state: 'counts',
  exportable: true,
  reasons: [],
};
const REDO: Partial<ReviewAd> = {
  pass_state: 'counts',
  blocked_by: 'needs_redo',
  reasons: because('facts_changed'),
};
const UNCHECKED: Partial<ReviewAd> = {
  pass_state: 'confirm_again',
  blocked_by: 'check_missing',
  check_id: null,
  reasons: because('facts_unverified', 'check_missing'),
};
const CHANGED: Partial<ReviewAd> = {
  pass_state: 'confirm_again',
  reasons: because('pass_outdated'),
};
const PHOTO: Partial<ReviewAd> = {
  pass_state: 'counts',
  reasons: because('photo_unverified'),
};
const REJECTED: Partial<ReviewAd> = {
  pass_state: 'rejected',
  reasons: because('rejected'),
};

const reviews = (each: Record<string, Partial<ReviewAd>>) =>
  reviewState(Object.entries(each).map(([id, extra]) => reviewAd(id, extra)));

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

const REDO_ROW =
  "1 ad you passed before can't be used any more. Reject it, and make a new one if you still want it";
const CHECK_ROW = '1 ad you passed before has no check result yet';
const CHANGED_ROW =
  '1 ad has changed since you passed it and needs confirming again';
const PHOTO_ROW =
  "1 ad uses a product photo that isn't confirmed or has expired";

const bar = () => screen.getByTestId('ideas-qc-bar');
const downloadButton = () =>
  within(bar()).getByRole('button', { name: 'Download images only' });
const cards = () => screen.getAllByTestId('ad-card');
/** The page reads everything again by itself, as it does after a lost connection. */
const reconnect = () => fireEvent(window, new Event('online'));
/** Everything asked for has been answered. */
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await act(async () => undefined);
};

/** The page on ads whose review reads like this; `marks` are the QC marks. */
async function renderBar(
  each: Record<string, Partial<ReviewAd>>,
  {
    detail = ideasDetail({ pending: [] }),
    marks = {},
    startWithCheck = false,
  }: { detail?: Detail; marks?: Marks; startWithCheck?: boolean } = {}
) {
  const shown = {
    ...detail,
    ads: detail.ads.filter((item) => item.asset_version_id in each),
  };
  mockGateway.getMarketingIdeas.mockResolvedValue(ok(shown));
  mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(reviews(each)));
  mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(shown, marks)));
  const view = render(
    <Fresh>
      <IdeasPage product={product()} startWithCheck={startWithCheck} />
    </Fresh>
  );
  await screen.findByTestId('ideas-qc-bar');
  await waitFor(() =>
    expect(screen.queryByText('Loading your reviews…')).toBeNull()
  );
  return { ...view, detail: shown };
}

/** Answers a request by hand, once the test says so. */
function held(request: jest.Mock) {
  let answer: (value: unknown) => void = () => undefined;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    })
  );
  return (value: unknown) => act(async () => answer(value));
}

const asked = () =>
  mockGateway.downloadMarketingIdeas.mock.calls.map(
    ([call]) => call.body.asset_version_ids
  );
const saved = () => mockSaveBlob.mock.calls.map(([name]) => name);

beforeEach(() => {
  jest.resetAllMocks();
  // jsdom has neither.
  window.scrollTo = jest.fn();
  Element.prototype.scrollIntoView = jest.fn();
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
  mockDownloadBlob.mockResolvedValue(new Blob(['png']));
});
afterEach(() => {
  env.testLadderEnabled = false;
  env.passIsCheckEnabled = false;
});

describe('downloading from the bar (#383)', () => {
  it('downloads the passed ads that can leave, without the check sheet', async () => {
    await renderBar({
      av_1: LEAVES,
      av_2: REJECTED,
      av_3: LEAVES,
      av_4: {},
    });
    const answer = held(mockGateway.downloadMarketingIdeas);
    expect(downloadButton()).toBeEnabled();
    fireEvent.click(downloadButton());
    expect(
      await within(bar()).findByText('Downloading 0 of 2…')
    ).toBeInTheDocument();
    await answer(files(['av_1', 'av_3']));
    expect(
      await within(bar()).findByText('Downloaded 2 images')
    ).toBeInTheDocument();
    expect(
      within(bar()).getByText(/Each ad is its own file, named with its ad code/)
    ).toBeInTheDocument();
    expect(within(bar()).queryByText(/^Downloading/)).toBeNull();

    expect(asked()).toEqual([['av_1', 'av_3']]);
    expect(saved()).toEqual(['ad-MK-000001.png', 'ad-MK-000003.png']);
    // The pass was the check: nothing is recorded, and no screen comes between.
    expect(mockGateway.verifyMarketingIdeas).not.toHaveBeenCalled();
    expect(screen.queryByTestId('check-sheet')).toBeNull();
    expect(cards().length).toBeGreaterThan(0);
  });

  it('counts the files while they are saved, and does not start twice', async () => {
    await renderBar({ av_1: LEAVES, av_3: LEAVES });
    mockGateway.downloadMarketingIdeas.mockResolvedValue(
      files(['av_1', 'av_3'])
    );
    const first = held(mockDownloadBlob);
    const second = held(mockDownloadBlob);
    downloadButton().focus();
    fireEvent.click(downloadButton());
    fireEvent.click(downloadButton());
    await within(bar()).findByText('Downloading 0 of 2…');
    await first(new Blob(['png']));
    expect(within(bar()).getByText('Downloading 1 of 2…')).toBeInTheDocument();
    fireEvent.click(downloadButton());
    // It keeps the focus meanwhile, for those who came to it by keyboard.
    expect(downloadButton()).toHaveAttribute('aria-disabled', 'true');
    expect(downloadButton()).toHaveFocus();
    await second(new Blob(['png']));
    await within(bar()).findByText('Downloaded 2 images');
    expect(asked()).toHaveLength(1);
    expect(downloadButton()).not.toHaveAttribute('aria-disabled');

    // Asked for once more, it is another download.
    fireEvent.click(downloadButton());
    await settle();
    expect(asked()).toHaveLength(2);
  });

  it('goes on while another screen is open, and says so on the way back', async () => {
    await renderBar({ av_1: LEAVES, av_3: LEAVES });
    mockGateway.downloadMarketingIdeas.mockResolvedValue(
      files(['av_1', 'av_3'])
    );
    const first = held(mockDownloadBlob);
    fireEvent.click(downloadButton());
    await within(bar()).findByText('Downloading 0 of 2…');
    fireEvent.click(within(cards()[0]).getByRole('button', { name: 'Edit' }));
    const back = await screen.findByRole('button', {
      name: '← Back to the ad ideas',
    });
    await first(new Blob(['png']));
    await settle();
    fireEvent.click(back);
    expect(
      await within(bar()).findByText('Downloaded 2 images')
    ).toBeInTheDocument();
    expect(asked()).toHaveLength(1);
  });

  it('waits for a pass on its way, and then takes that ad too (U69)', async () => {
    await renderBar({ av_1: LEAVES, av_3: CHANGED });
    const answer = held(mockGateway.passMarketingAd);
    expect(within(bar()).getByText(/changed since/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm pass' }));
    // Neither among those that can leave nor among those left behind.
    expect(downloadButton()).toBeDisabled();
    expect(within(bar()).queryByText(/changed since/)).toBeNull();
    fireEvent.click(downloadButton());
    expect(asked()).toEqual([]);

    const now = reviews({ av_1: LEAVES, av_3: LEAVES });
    mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(now));
    await answer(ok(now));
    await waitFor(() => expect(downloadButton()).toBeEnabled());
    mockGateway.downloadMarketingIdeas.mockResolvedValue(
      files(['av_1', 'av_3'])
    );
    fireEvent.click(downloadButton());
    await within(bar()).findByText('Downloaded 2 images');
    expect(asked()).toEqual([['av_1', 'av_3']]);
  });

  it('leaves out an ad whose reject only the marks know of (U67)', async () => {
    await renderBar(
      { av_1: LEAVES, av_3: LEAVES, av_4: REDO },
      { marks: { av_3: { state: 'rejected' }, av_4: { state: 'rejected' } } }
    );
    expect(within(bar()).queryByText(/can't be used any more/)).toBeNull();
    mockGateway.downloadMarketingIdeas.mockResolvedValue(files(['av_1']));
    fireEvent.click(downloadButton());
    await within(bar()).findByText('Downloaded 1 image');
    expect(asked()).toEqual([['av_1']]);
  });
});

describe('what stays behind (#383)', () => {
  const row = (sentence: string) =>
    within(bar()).getByRole('group', { name: sentence });

  it('says which passed ads stay behind, why and where to fix each', async () => {
    const { container } = await renderBar(
      { av_1: LEAVES, av_2: REDO, av_3: UNCHECKED, av_4: CHANGED, av_5: PHOTO },
      {
        detail: ideasDetail({
          pending: [],
          ads: [
            ad('av_1', 'c1'),
            ad('av_2', 'c2'),
            ad('av_3', 'c3'),
            ad('av_4', 'c4'),
            ad('av_5', 'c5'),
          ],
        }),
      }
    );
    expect(
      within(bar())
        .getAllByRole('group')
        .map(
          (group) =>
            document.getElementById(group.getAttribute('aria-labelledby')!)
              ?.textContent
        )
    ).toEqual([REDO_ROW, CHECK_ROW, CHANGED_ROW, PHOTO_ROW]);
    // Each by its picture, and named by its headline: never by a number.
    const redo = within(row(REDO_ROW)).getByRole('button', {
      name: 'Set it once.: sort it out',
    });
    expect(redo.querySelector('img')).toHaveAttribute('src', 'blob:image-av_2');
    expect(redo).toHaveClass('min-h-11', 'min-w-11');
    const text = bar().textContent ?? '';
    for (const id of ['av_', 'facts_', 'check_', 'pass_', 'photo_'])
      expect(text).not.toContain(id);
    expect(
      container.querySelectorAll('[data-testid="check-sheet"]')
    ).toHaveLength(0);

    // The rest can still be downloaded.
    expect(downloadButton()).toBeEnabled();

    // A photo is settled on the profile, once for every ad that used it.
    expect(
      within(row(PHOTO_ROW)).getByRole('link', {
        name: 'Dryer on? It eases off.: confirm or renew its product photo',
      })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/profile#product-photos');

    // On the card: its check, or its pass.
    fireEvent.click(within(row(CHECK_ROW)).getByRole('button'));
    const checkOne = await screen.findByRole('button', {
      name: 'Check · up to $0.02',
    });
    expect(checkOne).toHaveFocus();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    fireEvent.click(within(row(CHANGED_ROW)).getByRole('button'));
    expect(screen.getByRole('button', { name: 'Confirm pass' })).toHaveFocus();

    // Making it again is on its own page.
    fireEvent.click(redo);
    const edit = await screen.findByTestId('edit-ad');
    expect(
      within(edit).getAllByRole('img', { name: 'Set it once.' })[0]
    ).toHaveAttribute('src', 'blob:image-av_2');
  });

  it('leads to Pass, which says what it waits for, when no check can be asked for', async () => {
    await renderBar({
      av_1: {
        ...UNCHECKED,
        blocked_by: 'check_in_progress',
        reasons: because('check_in_progress'),
      },
    });
    fireEvent.click(within(row(CHECK_ROW)).getByRole('button'));
    const pass = within(cards()[0]).getByRole('button', { name: 'Pass' });
    expect(pass).toHaveFocus();
    expect(pass).toHaveAccessibleDescription(/Being checked/);
  });

  it('shows four pictures of a reason, and then how many more, which leads to the next (U70)', async () => {
    const ids = ['av_1', 'av_2', 'av_3', 'av_4', 'av_5', 'av_6'];
    await renderBar(Object.fromEntries(ids.map((id) => [id, REDO])), {
      detail: ideasDetail({
        pending: [],
        ads: ids.map((id, index) => ad(id, `c${index + 1}`)),
      }),
    });
    const pictures = within(
      row(
        "6 ads you passed before can't be used any more. Reject them, and make new ones if you still want them"
      )
    ).getAllByRole('button');
    expect(pictures).toHaveLength(5);
    expect(pictures[4]).toHaveTextContent('+2');
    expect(pictures[4]).toHaveAccessibleName(
      '+2 more. Next: Dryer on? It eases off.: sort it out'
    );
    fireEvent.click(pictures[4]);
    const edit = await screen.findByTestId('edit-ad');
    expect(
      within(edit).getAllByRole('img', { name: 'Dryer on? It eases off.' })[0]
    ).toHaveAttribute('src', 'blob:image-av_5');
  });

  /** Both used a photo whose check ran out; the second one's fact changed too. */
  const renderExpired = () => {
    const gone = (codes: Code[]) => ({
      status: 'needs_redo' as const,
      photo_ids: ['ph_1'],
      reasons: because(...codes),
    });
    const review = (codes: Code[]): Partial<ReviewAd> => ({
      pass_state: 'counts',
      blocked_by: 'needs_redo',
      reasons: because(...codes),
    });
    return renderBar(
      {
        av_1: review(['photo_unavailable']),
        av_2: review(['photo_unavailable', 'facts_changed']),
      },
      {
        detail: ideasDetail({
          pending: [],
          photos: [
            photo('ph_1', {
              status: 'unavailable',
              unavailable_reason: 'expired',
            }),
          ],
          ads: [
            ad('av_1', 'c1', gone(['photo_unavailable'])),
            ad('av_2', 'c2', gone(['photo_unavailable', 'facts_changed'])),
          ],
        }),
      }
    );
  };

  it('sends an ad whose photo ran out to the photo, as its card does (U66)', async () => {
    await renderExpired();
    expect(within(row(PHOTO_ROW)).getByRole('link')).toHaveAccessibleName(
      /^Plug in\. Go to bed\./
    );
    expect(within(row(REDO_ROW)).getByRole('button')).toHaveAccessibleName(
      /^Set it once\./
    );
    // The cards say the same of each.
    expect(
      within(cards()[0]).getByText(/Renew it before this one can pass/)
    ).toBeInTheDocument();
    expect(
      within(cards()[1]).getByText(/has to be made again before it can pass/)
    ).toBeInTheDocument();
  });

  it('says "no redoing" only where the photo is all it needs: card and edit page (U95)', async () => {
    await renderExpired();
    const back = /comes back as it was, with no redoing/;
    expect(within(cards()[0]).getByText(back)).toBeInTheDocument();
    expect(within(cards()[1]).queryByText(back)).toBeNull();
    expect(
      within(cards()[1]).getByText(/make it again without that photo/)
    ).toBeInTheDocument();
    expect(
      within(cards()[1]).queryByRole('link', { name: 'Renew the photo' })
    ).toBeNull();

    // The page the bar leads to says what the bar says.
    fireEvent.click(within(row(REDO_ROW)).getByRole('button'));
    const second = await screen.findByTestId('edit-ad');
    expect(within(second).queryByText(/no redoing/)).toBeNull();
    expect(
      within(second).queryByRole('link', { name: 'Renew the photo' })
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: '← Back to the ad ideas' })
    );
    fireEvent.click(within(cards()[0]).getByRole('button', { name: 'Edit' }));
    const first = await screen.findByTestId('edit-ad');
    expect(within(first).getByText(/no redoing/)).toBeInTheDocument();
    expect(
      within(first).getByRole('link', { name: 'Renew the photo' })
    ).toHaveAttribute('href', '/w/acme/p/prod_home/profile#product-photos');
  });

  it('says it while a check is on its way too, and Pass what it waits for (U95)', async () => {
    const reasons = because('photo_unavailable', 'check_in_progress');
    await renderBar(
      {
        av_1: {
          pass_state: 'counts',
          blocked_by: 'check_in_progress',
          reasons,
        },
      },
      {
        detail: ideasDetail({
          pending: [],
          photos: [
            photo('ph_1', {
              status: 'unavailable',
              unavailable_reason: 'expired',
            }),
          ],
          ads: [
            ad('av_1', 'c1', {
              status: 'needs_redo',
              photo_ids: ['ph_1'],
              reasons,
            }),
          ],
        }),
      }
    );
    expect(within(row(PHOTO_ROW)).getByRole('link')).toBeInTheDocument();
    expect(within(cards()[0]).getByText(/no redoing/)).toBeInTheDocument();
    expect(
      within(cards()[0]).getByRole('button', { name: 'Pass' })
    ).toHaveAccessibleDescription(/Being checked/);
  });

  it('says it by the ideas alone while the review cannot be read (U95)', async () => {
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      refused('workspace_unavailable')
    );
    await renderExpired();
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      refused('workspace_unavailable')
    );
    reconnect();
    await within(bar()).findByText(/We couldn't load what the check found/);
    expect(within(cards()[0]).getByText(/no redoing/)).toBeInTheDocument();
    expect(within(cards()[1]).queryByText(/no redoing/)).toBeNull();
  });

  it('downloads nothing and says so when none can leave', async () => {
    await renderBar({ av_1: PHOTO, av_2: REDO, av_3: {} });
    expect(downloadButton()).toBeDisabled();
    expect(
      within(bar()).getByText(
        'None of the passed ads can be downloaded yet. Sort out the ones above first.'
      )
    ).toBeInTheDocument();
    fireEvent.click(downloadButton());
    await settle();
    expect(asked()).toEqual([]);
  });
});

describe('a download that did not go through (#383)', () => {
  const CHANGED_NOW =
    'Something about these ads just changed, so nothing was downloaded. See what it says above and click again.';
  /** Of one file asked for again: nothing about the others (U97). */
  const AGAIN_CHANGED = "This ad just changed, so it wasn't downloaded.";
  const reads = () => [
    mockGateway.getMarketingIdeas.mock.calls.length,
    mockGateway.getMarketingIdeasReview.mock.calls.length,
  ];

  it.each([
    [
      'ads_not_exportable',
      {
        ads: [
          {
            asset_version_id: 'av_3',
            status: 'draft',
            reasons: because('pass_outdated'),
          },
        ],
      },
    ],
    ['ads_not_passed', { asset_version_ids: ['av_3'] }],
    // Its shared copy speaks of the ad account.
    ['ad_not_found', { asset_version_id: 'av_3' }],
  ])('a refused download reads the ads again: %s', async (code, params) => {
    await renderBar({ av_1: LEAVES, av_3: LEAVES });
    const [ideas, review] = reads();
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
      refused(code, params)
    );
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviews({ av_1: LEAVES, av_3: CHANGED }))
    );
    fireEvent.click(downloadButton());
    expect(await within(bar()).findByText(CHANGED_NOW)).toHaveAttribute(
      'role',
      'alert'
    );
    expect(reads()).toEqual([ideas + 1, review + 1]);
    expect(mockSaveBlob).not.toHaveBeenCalled();
    // The bar says it as it is now, and the next click takes what is left.
    expect(within(bar()).getByText(/changed since/)).toBeInTheDocument();
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(files(['av_1']));
    fireEvent.click(downloadButton());
    await within(bar()).findByText('Downloaded 1 image');
    expect(within(bar()).queryByText(CHANGED_NOW)).toBeNull();
    expect(asked()).toEqual([['av_1', 'av_3'], ['av_1']]);
  });

  it('says any other refusal in its own words, and no answer as today', async () => {
    await renderBar({ av_1: LEAVES });
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
      refused('output_unavailable')
    );
    fireEvent.click(downloadButton());
    expect(
      await within(bar()).findByText(
        'This earlier creative has no downloadable file.'
      )
    ).toBeInTheDocument();
    expect(within(bar()).queryByText(CHANGED_NOW)).toBeNull();

    mockGateway.downloadMarketingIdeas.mockRejectedValueOnce(
      new TypeError('Failed to fetch')
    );
    fireEvent.click(downloadButton());
    expect(
      await within(bar()).findByText(
        "Couldn't confirm whether that went through. Trying again won't do it twice."
      )
    ).toBeInTheDocument();
    // The same command, should the first have arrived.
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(files(['av_1']));
    fireEvent.click(downloadButton());
    await within(bar()).findByText('Downloaded 1 image');
    const actions = mockGateway.downloadMarketingIdeas.mock.calls.map(
      ([call]) => call.actionInstanceId
    );
    expect(actions[2]).toBe(actions[1]);
  });

  /** Two files, of which the first does not arrive. */
  async function oneNotSaved() {
    const view = await renderBar({ av_1: LEAVES, av_3: LEAVES });
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
      files(['av_1', 'av_3'])
    );
    mockDownloadBlob.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(downloadButton());
    // Only the one that was saved is said to be.
    await within(bar()).findByText('Downloaded 1 image');
    expect(
      within(bar()).getByText("This one didn't download.")
    ).toBeInTheDocument();
    return {
      ...view,
      again: within(bar()).getByRole('button', {
        name: 'Download again Plug in. Go to bed.',
      }),
    };
  }

  it('shows a file that was not saved by its picture, and asks for it once more', async () => {
    const { again } = await oneNotSaved();
    expect(bar().querySelector('img')).toHaveAttribute(
      'src',
      'blob:image-av_1'
    );
    const answer = held(mockGateway.downloadMarketingIdeas);
    again.focus();
    fireEvent.click(again);
    fireEvent.click(again);
    fireEvent.click(downloadButton());
    expect(within(bar()).getByText('Downloading…')).toBeInTheDocument();
    await answer(files(['av_1']));
    await within(bar()).findByText('Downloaded 2 images');
    expect(asked()).toEqual([['av_1', 'av_3'], ['av_1']]);
    expect(saved()).toEqual(['ad-MK-000003.png', 'ad-MK-000001.png']);
    expect(within(bar()).queryByText("This one didn't download.")).toBeNull();
    // Its button is gone, and the focus with it: not to the top of the page.
    expect(downloadButton()).toHaveFocus();
  });

  it('lists the files and the ads left behind in one small area on a phone', async () => {
    await renderBar({ av_1: LEAVES, av_2: REDO });
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(files(['av_1']));
    mockDownloadBlob.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(downloadButton());
    const file = await within(bar()).findByText("This one didn't download.");
    const area = file.closest('.overflow-y-auto') as HTMLElement;
    // One height for both, or the bar takes half the screen.
    expect(area).toHaveClass('max-h-40', 'sm:max-h-none');
    expect(area).toContainElement(
      within(bar()).getByText(/can't be used any more/)
    );
    expect(bar().querySelectorAll('.overflow-y-auto')).toHaveLength(1);
    // What was just asked for comes first.
    expect(area.textContent).toMatch(/didn't download.*can't be used any more/);
  });

  it('reads the ads again when that one is refused', async () => {
    const { again } = await oneNotSaved();
    const [ideas, review] = reads();
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
      refused('ads_not_exportable')
    );
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviews({ av_1: CHANGED, av_3: LEAVES }))
    );
    fireEvent.click(again);
    expect(await within(bar()).findByText(AGAIN_CHANGED)).toBeInTheDocument();
    expect(reads()).toEqual([ideas + 1, review + 1]);
    // "Nothing was downloaded" is of this click: not beside the one before.
    expect(within(bar()).queryByText('Downloaded 1 image')).toBeNull();
    // It stays behind now, which its row says: it is not offered twice.
    expect(within(bar()).getByText(/changed since/)).toBeInTheDocument();
    expect(within(bar()).queryByText("This one didn't download.")).toBeNull();
  });

  describe('goes away once it is no longer true (U96)', () => {
    /** Refused, and read again: `after` is how the ads turn out to be. */
    async function refusedOnce(
      before: Record<string, Partial<ReviewAd>>,
      after: Record<string, Partial<ReviewAd>>
    ) {
      await renderBar(before);
      mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
        refused('ads_not_exportable')
      );
      mockGateway.getMarketingIdeasReview.mockResolvedValue(ok(reviews(after)));
      fireEvent.click(downloadButton());
      await within(bar()).findByText(CHANGED_NOW);
      // The reading that came with the refusal is not such a change.
      await settle();
      expect(within(bar()).getByText(CHANGED_NOW)).toBeInTheDocument();
    }

    it('with a mark, at once', async () => {
      await refusedOnce(
        { av_1: LEAVES, av_3: LEAVES },
        { av_1: LEAVES, av_3: CHANGED }
      );
      const answer = held(mockGateway.passMarketingAd);
      fireEvent.click(screen.getByRole('button', { name: 'Confirm pass' }));
      expect(within(bar()).queryByText(CHANGED_NOW)).toBeNull();
      const now = ok(reviews({ av_1: LEAVES, av_3: LEAVES }));
      mockGateway.getMarketingIdeasReview.mockResolvedValue(now);
      await answer(now);
      await waitFor(() => expect(downloadButton()).toBeEnabled());
      expect(within(bar()).queryByText(CHANGED_NOW)).toBeNull();
    });

    it('with the reject of any ad, though the lists stay as they are', async () => {
      const after = { av_1: LEAVES, av_2: {}, av_3: CHANGED };
      await refusedOnce({ av_1: LEAVES, av_2: {}, av_3: LEAVES }, after);
      const answer = held(mockGateway.recordMarketingAdQc);
      fireEvent.click(
        within(cards()[1]).getByRole('button', { name: 'Reject' })
      );
      fireEvent.click(
        await screen.findByRole('checkbox', {
          name: /The product is drawn wrong/,
        })
      );
      fireEvent.click(
        screen.getByRole('button', { name: "Reject only, don't redo" })
      );
      const marks = ok(
        qcState(ideasDetail(), {
          av_2: { state: 'rejected', reasons: ['product_wrong'] },
        })
      );
      mockGateway.listMarketingIdeasQc.mockResolvedValue(marks);
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        ok(reviews({ ...after, av_2: REJECTED }))
      );
      await answer(marks);
      expect(
        await within(await screen.findByTestId('ideas-qc-bar')).findByText(
          CHANGED_ROW
        )
      ).toBeInTheDocument();
      expect(within(bar()).queryByText(CHANGED_NOW)).toBeNull();
    });

    it('when none could leave, once one can', async () => {
      await refusedOnce({ av_1: LEAVES }, { av_1: PHOTO });
      // Nothing can be clicked again meanwhile, so no click would clear it.
      expect(downloadButton()).toBeDisabled();
      // The photo was confirmed on another page.
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        ok(reviews({ av_1: LEAVES }))
      );
      reconnect();
      await waitFor(() => expect(downloadButton()).toBeEnabled());
      expect(within(bar()).queryByText(CHANGED_NOW)).toBeNull();
    });

    it('but not with a reading that changes nothing, or one that came late', async () => {
      await renderBar({ av_1: LEAVES, av_3: LEAVES });
      mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
        refused('ads_not_exportable')
      );
      // The reading after the refusal does not get through at first.
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        refused('workspace_unavailable')
      );
      fireEvent.click(downloadButton());
      await within(bar()).findByText(CHANGED_NOW);
      await within(bar()).findByText(/We couldn't load what the check found/);
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        ok(reviews({ av_1: LEAVES, av_3: CHANGED }))
      );
      fireEvent.click(within(bar()).getByRole('button', { name: 'Try again' }));
      expect(await within(bar()).findByText(CHANGED_ROW)).toBeInTheDocument();
      expect(within(bar()).getByText(CHANGED_NOW)).toBeInTheDocument();
      reconnect();
      await settle();
      expect(within(bar()).getByText(CHANGED_NOW)).toBeInTheDocument();
    });

    it('but not with the reading of a second refusal, which is its own', async () => {
      await refusedOnce(
        { av_1: LEAVES, av_3: LEAVES },
        { av_1: LEAVES, av_3: CHANGED }
      );
      mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
        refused('ads_not_exportable')
      );
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        ok(reviews({ av_1: PHOTO, av_3: CHANGED }))
      );
      fireEvent.click(downloadButton());
      expect(await within(bar()).findByText(PHOTO_ROW)).toBeInTheDocument();
      await settle();
      expect(within(bar()).getByText(CHANGED_NOW)).toBeInTheDocument();
    });

    it('but not with the answer to a mark made before it came', async () => {
      await renderBar({ av_1: LEAVES, av_3: CHANGED });
      const refuse = held(mockGateway.downloadMarketingIdeas);
      const answer = held(mockGateway.passMarketingAd);
      fireEvent.click(downloadButton());
      fireEvent.click(screen.getByRole('button', { name: 'Confirm pass' }));
      await refuse(refused('ads_not_exportable'));
      expect(await within(bar()).findByText(CHANGED_NOW)).toBeInTheDocument();
      const now = ok(reviews({ av_1: PHOTO, av_3: LEAVES }));
      mockGateway.getMarketingIdeasReview.mockResolvedValue(now);
      await answer(now);
      expect(await within(bar()).findByText(PHOTO_ROW)).toBeInTheDocument();
      await settle();
      expect(within(bar()).getByText(CHANGED_NOW)).toBeInTheDocument();
    });

    it('the refusal of a file asked for again too', async () => {
      const { again } = await oneNotSaved();
      mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
        refused('ads_not_exportable')
      );
      mockGateway.getMarketingIdeasReview.mockResolvedValue(
        ok(reviews({ av_1: CHANGED, av_3: LEAVES }))
      );
      fireEvent.click(again);
      await within(bar()).findByText(AGAIN_CHANGED);
      await settle();
      expect(within(bar()).getByText(AGAIN_CHANGED)).toBeInTheDocument();
      held(mockGateway.passMarketingAd);
      fireEvent.click(screen.getByRole('button', { name: 'Confirm pass' }));
      expect(within(bar()).queryByText(AGAIN_CHANGED)).toBeNull();
      // What was saved before still is.
      expect(within(bar()).getByText('Downloaded 1 image')).toBeInTheDocument();
    });
  });

  it.each(['refused first', 'refused last'])(
    'keeps the refusal of one file beside the answer to another: %s (U96)',
    async (order) => {
      await renderBar({ av_1: LEAVES, av_3: LEAVES });
      mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
        files(['av_1', 'av_3'])
      );
      mockDownloadBlob
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
      fireEvent.click(downloadButton());
      await waitFor(() =>
        expect(
          within(bar()).getAllByRole('button', { name: /^Download again/ })
        ).toHaveLength(2)
      );
      const [one, other] = within(bar()).getAllByRole('button', {
        name: /^Download again/,
      });
      const first = held(mockGateway.downloadMarketingIdeas);
      const second = held(mockGateway.downloadMarketingIdeas);
      fireEvent.click(one);
      fireEvent.click(other);
      const refuse = () => first(refused('output_unavailable'));
      const save = () => second(files(['av_3']));
      const why = 'This earlier creative has no downloadable file.';
      if (order === 'refused first') {
        await refuse();
        await within(bar()).findByText(why);
        await save();
        // Said as well: this one was saved after that refusal.
        await within(bar()).findByText('Downloaded 1 image');
      } else {
        await save();
        await within(bar()).findByText('Downloaded 1 image');
        await refuse();
      }
      expect(await within(bar()).findByText(why)).toBeInTheDocument();
      expect(saved()).toEqual(['ad-MK-000003.png']);

      // Asked for once more, and now it is saved: nothing is left to say.
      mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(files(['av_1']));
      fireEvent.click(
        within(bar()).getByRole('button', { name: /^Download again/ })
      );
      await within(bar()).findByText('Downloaded 2 images');
      expect(within(bar()).queryByText(why)).toBeNull();
    }
  );

  it('says of the file alone that it was not downloaded, beside those that were', async () => {
    await renderBar({ av_1: LEAVES, av_3: LEAVES });
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
      files(['av_1', 'av_3'])
    );
    mockDownloadBlob
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(downloadButton());
    await waitFor(() =>
      expect(
        within(bar()).getAllByRole('button', { name: /^Download again/ })
      ).toHaveLength(2)
    );
    mockGateway.downloadMarketingIdeas
      .mockResolvedValueOnce(refused('ads_not_exportable'))
      .mockResolvedValueOnce(files(['av_3']));
    const [first, second] = within(bar()).getAllByRole('button', {
      name: /^Download again/,
    });
    fireEvent.click(first);
    expect(await within(bar()).findByText(AGAIN_CHANGED)).toHaveAttribute(
      'role',
      'alert'
    );
    fireEvent.click(second);
    await within(bar()).findByText('Downloaded 1 image');
    expect(within(bar()).getByText(AGAIN_CHANGED)).toBeInTheDocument();
    expect(within(bar()).queryByText(CHANGED_NOW)).toBeNull();
  });

  it('says it once when two files are refused for the same reason', async () => {
    await renderBar({ av_1: LEAVES, av_3: LEAVES });
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
      files(['av_1', 'av_3'])
    );
    mockDownloadBlob
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(downloadButton());
    await waitFor(() =>
      expect(
        within(bar()).getAllByText("This one didn't download.")
      ).toHaveLength(2)
    );
    mockGateway.downloadMarketingIdeas.mockResolvedValue(
      refused('ads_not_exportable')
    );
    for (const again of within(bar()).getAllByRole('button', {
      name: /^Download again/,
    }))
      fireEvent.click(again);
    await waitFor(() =>
      expect(
        within(bar()).getAllByText("This one didn't download.")
      ).toHaveLength(2)
    );
    expect(within(bar()).getAllByRole('alert')).toHaveLength(1);
    expect(within(bar()).getByText(AGAIN_CHANGED)).toBeInTheDocument();
  });

  it('forgets the file of an ad that has left the list', async () => {
    const { detail } = await oneNotSaved();
    const without = {
      ...detail,
      ads: detail.ads.filter((item) => item.asset_version_id !== 'av_1'),
    };
    mockGateway.getMarketingIdeas.mockResolvedValue(ok(without));
    mockGateway.listMarketingIdeasQc.mockResolvedValue(ok(qcState(without)));
    const now = ok(reviews({ av_3: LEAVES }));
    mockGateway.getMarketingIdeasReview.mockResolvedValue(now);
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
      refused('ad_not_found', undefined, 404)
    );
    fireEvent.click(
      within(bar()).getByRole('button', { name: /^Download again/ })
    );
    await waitFor(() =>
      expect(within(bar()).queryByText("This one didn't download.")).toBeNull()
    );
    expect(await within(bar()).findByText(AGAIN_CHANGED)).toBeInTheDocument();
    expect(downloadButton()).toBeEnabled();
  });
});

it('has its Chinese copy, which knows no plural: every sentence reads right for one', () => {
  expect(zh['left-out-needs_redo']).toBe(
    '{{count}} 张之前通过的图不能用了：先打回，想留就再重出'
  );
  expect(zh['left-out-go-needs_redo']).toBe('{{ad}}：去处理');
  expect(zh['download-again-changed']).toBe('这张图刚刚有变化，没有下载。');
  const copy = zh as Record<string, string>;
  for (const key of Object.keys(copy).filter((name) =>
    /^left-out-.*_one$/.test(name)
  ))
    expect(copy[key].replace(/^1 /, '{{count}} ')).toBe(
      copy[key.replace(/_one$/, '')]
    );
});

describe('what the bar counts (U68, U75)', () => {
  it('goes by the review, not by the marks', async () => {
    // Two old passes, which the marks still count.
    await renderBar(
      { av_1: LEAVES, av_2: CHANGED, av_3: REJECTED, av_4: {} },
      {
        marks: {
          av_1: { state: 'passed' },
          av_2: { state: 'passed' },
          av_3: { state: 'rejected' },
          av_4: { state: 'passed' },
        },
      }
    );
    expect(
      within(bar()).getByText('1 passed review, comparing 1 claim')
    ).toBeInTheDocument();
    expect(within(bar()).getByText('1 not reviewed yet')).toBeInTheDocument();
    expect(screen.getByTestId('ideas-take-to-test')).toHaveAttribute(
      'href',
      '/w/acme/p/prod_home/take-to-test'
    );
  });

  it('says what a pass is for before there is one, with no check in between', async () => {
    await renderBar({ av_1: {}, av_2: {} });
    expect(
      within(bar()).getByText(
        'Review each image: only the ones you pass can be downloaded or tested.'
      )
    ).toBeInTheDocument();
    expect(downloadButton()).toBeDisabled();
    expect(screen.getByTestId('ideas-take-to-test')).toBeDisabled();
    expect(within(bar()).queryByText(/None of the passed ads/)).toBeNull();
  });

  it('counts nothing and downloads nothing on a review it could not read', async () => {
    mockGateway.listMarketingIdeasQc.mockResolvedValue(
      ok(qcState(ideasDetail()))
    );
    mockGateway.getMarketingIdeas.mockResolvedValue(
      ok(ideasDetail({ pending: [] }))
    );
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      refused('workspace_unavailable')
    );
    render(
      <Fresh>
        <IdeasPage product={product()} />
      </Fresh>
    );
    await within(await screen.findByTestId('ideas-qc-bar')).findByText(
      /We couldn't load what the check found/
    );
    await settle();
    expect(bar()).not.toHaveTextContent(/passed review|not reviewed yet/);
    expect(bar()).not.toHaveTextContent(/only the ones you pass/);
    expect(downloadButton()).toBeDisabled();
    expect(screen.getByTestId('ideas-take-to-test')).toBeDisabled();

    // Read at last, it is all there.
    mockGateway.getMarketingIdeasReview.mockResolvedValue(
      ok(reviews({ av_1: LEAVES, av_2: {}, av_3: {}, av_4: {} }))
    );
    fireEvent.click(within(bar()).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(downloadButton()).toBeEnabled());
    expect(bar()).toHaveTextContent('1 passed review, comparing 1 claim');
  });

  it('still downloads from the ideas it read before, for the server has the last word', async () => {
    await renderBar({ av_1: LEAVES });
    mockGateway.getMarketingIdeas.mockResolvedValue(
      refused('workspace_unavailable')
    );
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(
      refused('ads_not_exportable')
    );
    fireEvent.click(downloadButton());
    await within(bar()).findByText(/This is what we read before/);
    mockGateway.downloadMarketingIdeas.mockResolvedValueOnce(files(['av_1']));
    fireEvent.click(downloadButton());
    expect(
      await within(bar()).findByText('Downloaded 1 image')
    ).toBeInTheDocument();
  });
});
