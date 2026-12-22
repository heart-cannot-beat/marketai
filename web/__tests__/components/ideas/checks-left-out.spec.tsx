/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { SWRConfig } from 'swr';
import { IdeasPage } from '@/components/ideas/IdeasPage';
import { useChecksQuote } from '@/hooks/ideas/useIdeasCommands';
import { useIdeasQc, useRejectedAds } from '@/hooks/ideas/useIdeasQc';
import env from '@/lib/env';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import {
  ad,
  checksQuote,
  generationCapabilities,
  ideasDetail,
  plannerCapabilities,
  product,
  qcState,
  reviewAd,
  reviewState,
} from './fixtures';

/**
 * "Check N ads" counts only images somebody can still use (#401): the quote
 * leaves out the rejected ones and the ones to make again. The page asks for
 * no check of those either, and reads the quote again when one of them
 * changes, so the number on the button is the one the server takes.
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
  getMarketingIdeasChecksQuote: jest.fn(),
  listMarketingIdeasQc: jest.fn(),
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

function ok<T>(data: T) {
  return { kind: 'ok' as const, status: 200, data, meta: {} };
}

/** The server: the ads, the newest mark of each, and a quote by its rule. */
let detail: IdeasDetail;
let marks: Record<string, { state: 'passed' | 'rejected' }>;
const unchecked = (id: string, extra: Parameters<typeof ad>[2] = {}) =>
  ad(id, 'c1', { reasons: [{ code: 'check_missing' }], ...extra });
const redo = (id: string) =>
  unchecked(id, {
    status: 'needs_redo',
    reasons: [{ code: 'facts_changed' }, { code: 'check_missing' }],
  });

function quoted() {
  const open = detail.ads.filter(
    (item) =>
      !item.check &&
      item.status !== 'needs_redo' &&
      marks[item.asset_version_id]?.state !== 'rejected'
  );
  return checksQuote({
    quantity: open.length,
    maximum_cost: (open.length * 0.02).toFixed(2),
    quote_hash: open
      .map((item) => item.asset_version_id)
      .join()
      .padEnd(64, '0'),
    asset_version_ids: open.map((item) => item.asset_version_id),
    ...(open.length === 0 && {
      available: false,
      unavailable_reason: 'nothing_to_check',
    }),
  });
}

function Fresh({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

async function open() {
  render(
    <Fresh>
      <IdeasPage product={product()} />
    </Fresh>
  );
  await screen.findByRole('heading', { level: 2, name: /claims/ });
}

const HINT =
  /^(Some new images aren't checked yet\.|Some images haven't been checked)/;
const checkAll = (name: string) => screen.findByRole('button', { name });
const card = async (index: number) =>
  (await screen.findAllByTestId('ad-card'))[index];

async function reject(index: number) {
  fireEvent.click(
    within(await card(index)).getByRole('button', { name: 'Reject' })
  );
  fireEvent.click(await screen.findByLabelText(/^Clearly unusable/));
  fireEvent.click(
    screen.getByRole('button', { name: "Reject only, don't redo" })
  );
  await waitFor(async () =>
    expect(
      within(await card(index)).getByRole('button', { name: 'Rejected' })
    ).toBeEnabled()
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  window.scrollTo = jest.fn();
  marks = {};
  detail = ideasDetail({
    ads: [unchecked('av_1'), unchecked('av_2')],
    pending: [],
  });
  mockGateway.getMarketingIdeas.mockImplementation(async () => ok(detail));
  mockGateway.getMarketingIdeasChecksQuote.mockImplementation(async () =>
    ok(quoted())
  );
  mockGateway.listMarketingIdeasQc.mockImplementation(async () =>
    ok(qcState(detail, marks))
  );
  mockGateway.recordMarketingAdQc.mockImplementation(
    async ({ assetVersionId, body }) => {
      marks = { ...marks, [assetVersionId]: { state: body.decision } };
      return ok(qcState(detail, marks));
    }
  );
  mockGateway.getMarketingIdeasReview.mockImplementation(async () =>
    ok(
      reviewState(
        detail.ads.map(({ asset_version_id: id }) =>
          reviewAd(id, {
            blocked_by: 'check_missing',
            check_id: null,
            pass_state: marks[id]?.state === 'rejected' ? 'rejected' : 'none',
          })
        )
      )
    )
  );
  mockGateway.getMarketingCapabilities.mockResolvedValue(
    ok(plannerCapabilities())
  );
  mockGateway.getGenerationCapabilities.mockResolvedValue(
    ok(generationCapabilities())
  );
});
afterEach(() => {
  env.testLadderEnabled = false;
  env.passIsCheckEnabled = false;
});

describe('images to make again', () => {
  it('asks for no check when they are the only unchecked ones', async () => {
    detail = { ...detail, ads: [redo('av_1'), redo('av_2')] };
    await open();
    expect(await screen.findAllByText('Needs redoing')).not.toHaveLength(0);
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Check/ })).toBeNull();
  });

  it('counts the others beside them', async () => {
    detail = { ...detail, ads: [redo('av_1'), unchecked('av_2')] };
    await open();
    expect(await checkAll('Check 1 ad · up to $0.02')).toBeEnabled();
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it('reads the quote again when an image has to be made again, and when it no longer has to', async () => {
    const { result, rerender } = renderHook(
      () => useChecksQuote('mp_secret', detail),
      { wrapper: Fresh }
    );
    const quantity = () =>
      result.current.kind === 'ok' ? result.current.data.quantity : null;
    await waitFor(() => expect(quantity()).toBe(2));
    const before = detail;
    detail = { ...detail, ads: [redo('av_1'), unchecked('av_2')] };
    rerender();
    await waitFor(() => expect(quantity()).toBe(1));
    detail = before;
    rerender();
    await waitFor(() => expect(quantity()).toBe(2));
  });
});

describe.each([
  ['the test ladder is on', false],
  ['passing is checking', true],
])('rejected images while %s', (_name, passIsCheck) => {
  beforeEach(() => {
    env.testLadderEnabled = true;
    env.passIsCheckEnabled = passIsCheck;
  });

  it('are taken off the number at once, and the last one takes the button along', async () => {
    await open();
    expect(await checkAll('Check 2 ads · up to $0.04')).toBeEnabled();
    await reject(0);
    expect(await checkAll('Check 1 ad · up to $0.02')).toBeEnabled();
    await reject(1);
    await waitFor(() => expect(screen.queryByText(HINT)).toBeNull());
    expect(screen.queryByRole('button', { name: /^Check \d/ })).toBeNull();
  });

  it('are not asked for when the page opens', async () => {
    marks = { av_1: { state: 'rejected' }, av_2: { state: 'rejected' } };
    await open();
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Rejected' })).toHaveLength(
        2
      )
    );
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Check \d/ })).toBeNull();
  });
});

describe('a rejected image while the test ladder is on', () => {
  beforeEach(() => {
    env.testLadderEnabled = true;
  });

  it('counts again once it is passed after all', async () => {
    marks = { av_1: { state: 'rejected' } };
    await open();
    expect(await checkAll('Check 1 ad · up to $0.02')).toBeEnabled();
    fireEvent.click(
      within(await card(0)).getByRole('button', { name: 'Pass' })
    );
    expect(await checkAll('Check 2 ads · up to $0.04')).toBeEnabled();
  });

  it('is offered no check of the others on its own page', async () => {
    marks = { av_1: { state: 'rejected' } };
    await open();
    await checkAll('Check 1 ad · up to $0.02');
    fireEvent.click(
      within(await card(0)).getByRole('button', { name: 'Edit' })
    );
    const edit = await screen.findByTestId('edit-ad');
    expect(
      within(edit).getByText("This image isn't checked yet.")
    ).toBeInTheDocument();
    expect(
      within(edit).queryByRole('button', { name: /^Check \d/ })
    ).toBeNull();
  });
});

it("follows the page's own reading of the marks, and does not keep it from reading again", async () => {
  env.testLadderEnabled = true;
  // The button is mounted before the page's own reading, as on a page whose
  // ideas are known already.
  function Button() {
    return <p>{`Rejected: ${useRejectedAds('mp_secret').size}`}</p>;
  }
  let refresh: () => Promise<void>;
  function Page() {
    ({ refresh } = useIdeasQc('mp_secret', detail, true));
    return <Button />;
  }
  render(
    <Fresh>
      <Page />
    </Fresh>
  );
  expect(await screen.findByText('Rejected: 0')).toBeInTheDocument();
  await waitFor(() =>
    expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(1)
  );
  marks = { av_1: { state: 'rejected' } };
  await act(async () => refresh());
  expect(await screen.findByText('Rejected: 1')).toBeInTheDocument();
  expect(mockGateway.listMarketingIdeasQc).toHaveBeenCalledTimes(2);
});

it('without the test ladder no mark is asked for, and none counts', async () => {
  await open();
  expect(await checkAll('Check 2 ads · up to $0.04')).toBeEnabled();
  expect(mockGateway.listMarketingIdeasQc).not.toHaveBeenCalled();
});
