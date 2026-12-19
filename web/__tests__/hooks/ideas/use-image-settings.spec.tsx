/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { useImageSettings } from '@/hooks/ideas/useImageSettings';
import type { ImageSettings } from '@/hooks/ideas/useIdeasCommands';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import { generationCapabilities } from '../../components/ideas/fixtures';

/**
 * The settings an ad's draft is asked for (#191, #366). The server keeps one
 * draft per ad and revision; since #366 an ad that did not come out may have
 * been made again by another supplier, so the page remembers per ad what its
 * draft was prepared with, and offers that before the revision's and the
 * first batch's.
 */
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({ current: { slug: 'acme', workspaceId: 'ws_1' } }),
}));
const mockGateway = {
  getGenerationCapabilities: jest.fn(),
  getMarketingFirstBatch: jest.fn(),
};
jest.mock('@/lib/domain-client/gateway-provider', () => ({
  useDomainGateway: () => mockGateway,
}));

const ok = <T,>(data: T) => ({ kind: 'ok', status: 200, data, meta: {} });

const FORMAT = { aspect_ratio: '4:5', image_size: '1K', variants: 1 } as const;
const OPENAI: ImageSettings = {
  provider: 'openai',
  model: 'image-model',
  ...FORMAT,
};
const MAGE: ImageSettings = { provider: 'mage', model: 'mango-v4', ...FORMAT };

/** OpenAI and Mage, both with a bound key and a price. */
function twoSuppliers() {
  const capabilities = generationCapabilities();
  const [openai] = capabilities.provider_options;
  return {
    ...capabilities,
    provider_options: [
      openai,
      {
        ...openai,
        id: 'mage',
        label: 'Mage',
        default_model: 'mango-v4',
        models: [{ ...openai.models[0], id: 'mango-v4', image_tools: [] }],
      },
    ],
  };
}

const DETAIL = {
  first_batch: { id: 'mfb_1', state: 'done' },
} as unknown as IdeasDetail;

function wrapper({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  mockGateway.getGenerationCapabilities.mockResolvedValue(ok(twoSuppliers()));
  // The product's first batch was made by Mage.
  mockGateway.getMarketingFirstBatch.mockResolvedValue(
    ok({
      id: 'mfb_1',
      state: 'done',
      image_provider: 'mage',
      image_model: 'mango-v4',
    })
  );
});

async function settled() {
  const hook = renderHook(() => useImageSettings('mp_1', DETAIL), { wrapper });
  await waitFor(() => expect(hook.result.current.settings).toEqual(MAGE));
  return hook;
}

describe('useImageSettings', () => {
  it('starts from the first batch and offers what the revision was prepared with', async () => {
    const { result } = await settled();
    expect(result.current.candidates(3, 'c6')).toEqual([MAGE, MAGE]);
    act(() => result.current.change({ provider: 'openai', model: '' }));
    expect(result.current.settings).toEqual(OPENAI);
    expect(result.current.candidates(3, 'c6')).toEqual([OPENAI, MAGE]);
  });

  it("remembers what one ad's draft was prepared with, apart from the revision's (#366)", async () => {
    const { result } = await settled();
    // c6 did not come out with Mage and was made again by OpenAI.
    act(() => result.current.change({ provider: 'openai', model: '' }));
    act(() => result.current.prepared(3, OPENAI, 'c6'));
    // Then the settings go back to Mage, and another ad is made with them.
    act(() => result.current.change({ provider: 'mage', model: '' }));
    act(() => result.current.prepared(3, MAGE, 'c1'));

    // c6's draft is OpenAI's: asked again, it is offered before the batch's.
    expect(result.current.candidates(3, 'c6')).toEqual([
      MAGE,
      OPENAI,
      MAGE,
      MAGE,
    ]);
    // An ad nothing is remembered of gets the revision's and the batch's.
    expect(result.current.candidates(3, 'c2')).toEqual([MAGE, MAGE, MAGE]);
    // Another revision starts clean.
    expect(result.current.candidates(4, 'c6')).toEqual([MAGE, MAGE]);
  });

  it('keeps the last few revisions only, each with its ads', async () => {
    const { result } = await settled();
    for (const revision of [1, 2, 3, 4, 5, 6, 7])
      act(() => result.current.prepared(revision, OPENAI, 'c6'));
    const kept = JSON.parse(
      window.localStorage.getItem('ideas-image-prepared:ws_1:mp_1')!
    );
    expect(Object.keys(kept).sort()).toEqual(
      ['3', '3:c6', '4', '4:c6', '5', '5:c6', '6', '6:c6', '7', '7:c6'].sort()
    );
  });
});
