import { useEffect, useState } from 'react';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import env from '@/lib/env';

/**
 * What the start command last said: a refusal, `null` for no answer, or
 * nothing. While passing is checking (#383), a refusal over ads that cannot be
 * used lasts until the next quote, which names them itself or finds them put
 * right.
 */
export function useStartProblem(
  quote: { unavailable_reason: string | null } | null
) {
  const [problem, setProblem] = useState<ProblemDetails | null | undefined>(
    undefined
  );
  const overAds =
    env.passIsCheckEnabled && problem?.code === 'ads_not_exportable';
  useEffect(() => {
    if (quote && env.passIsCheckEnabled)
      setProblem((now) =>
        now?.code === 'ads_not_exportable' ? undefined : now
      );
  }, [quote]);
  // The refusal may also arrive after the quote that names the same ads.
  const said = quote?.unavailable_reason === 'ads_not_exportable';
  return [overAds && said ? undefined : problem, setProblem] as const;
}
