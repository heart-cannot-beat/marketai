import { useCallback } from 'react';
import useSWR from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { DomainGateway } from '@/lib/domain-client/gateway';
import {
  emptyConclusion,
  type ProductConclusion,
} from '@/lib/tests/product-conclusion';

/**
 * The SWR key of a product's Results view. It sits under the prefix of the
 * product's tests, so a command on the test page (a result read, a handoff)
 * reads it again with them (`refreshProductTests`).
 */
export const productConclusionKey = (
  workspaceId: string,
  productId: string,
  testId: string | undefined
) =>
  [
    'marketing-tests',
    workspaceId,
    productId,
    'conclusion',
    testId ?? '',
  ] as const;

type Read =
  | { kind: 'ok'; conclusion: ProductConclusion }
  /** The test asked for is not one of the product's tests with a result. */
  | { kind: 'test_missing' }
  | { kind: 'failed' };

/**
 * `get_marketing_product_conclusion` (#421). A product with no card of its
 * own has no tests (`product_not_found`), as in the test history.
 */
export async function readProductConclusion(
  gateway: DomainGateway,
  workspaceSlug: string,
  productId: string,
  testId?: string
): Promise<Read> {
  const result = await gateway.getMarketingProductConclusion({
    workspaceSlug,
    productId,
    testId,
  });
  if (result.kind === 'ok') return { kind: 'ok', conclusion: result.data };
  const code =
    result.kind === 'problem'
      ? (result as { problem: { code?: string } }).problem.code
      : undefined;
  if (code === 'product_not_found')
    return { kind: 'ok', conclusion: emptyConclusion(productId) };
  if (code === 'marketing_test_not_found' && testId)
    return { kind: 'test_missing' };
  return { kind: 'failed' };
}

export interface UseProductConclusionResult {
  conclusion: ProductConclusion | undefined;
  loading: boolean;
  /** Another test was asked for and is being read; the earlier one stays on screen meanwhile. */
  switching: boolean;
  /** The view could not be read; it offers to read it again. */
  failed: boolean;
  /** The test asked for is not there any more: show the default one. */
  testMissing: boolean;
  refresh: () => Promise<void>;
}

/**
 * What a product's tests have found so far, for the test `testId` or, with
 * none, the newest that has a result. Reading it evaluates nothing.
 */
export function useProductConclusion(
  productId: string,
  testId?: string
): UseProductConclusionResult {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const query = useSWR(
    productConclusionKey(current.workspaceId, productId, testId),
    () => readProductConclusion(gateway, current.slug, productId, testId),
    { revalidateOnFocus: false, keepPreviousData: true }
  );
  const { mutate } = query;
  const refresh = useCallback(async () => {
    await mutate();
  }, [mutate]);
  const read = query.data;
  return {
    conclusion: read?.kind === 'ok' ? read.conclusion : undefined,
    loading: read === undefined && !query.error,
    switching: read !== undefined && query.isLoading,
    failed: read?.kind === 'failed' || Boolean(query.error),
    testMissing: read?.kind === 'test_missing',
    refresh,
  };
}
