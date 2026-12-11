import useSWR from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { components } from '@/lib/domain-client/generated/domain-v1';

export type MarketingClaimResult =
  components['schemas']['MarketingClaimResults']['claims'][number];

/**
 * The claims rounds each claim of one product's ideas reached
 * (`list_marketing_claim_results`, test ladder). Off (`enabled` false) it
 * asks for nothing; while loading or when it cannot be read there are none,
 * and the ideas page carries on without the round labels.
 */
export function useClaimResults(
  projectId: string,
  enabled: boolean
): { claims: MarketingClaimResult[] } {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const query = useSWR(
    enabled
      ? ['marketing-claim-results', current.workspaceId, projectId]
      : null,
    async () => {
      const result = await gateway.listMarketingClaimResults({
        workspaceSlug: current.slug,
        projectId,
      });
      if (result.kind === 'ok') return result.data.claims;
      throw new Error('claim-results-unreadable');
    },
    { revalidateOnFocus: false }
  );
  return { claims: query.data ?? [] };
}
