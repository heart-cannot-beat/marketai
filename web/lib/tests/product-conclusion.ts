import type { components } from '@/lib/domain-client/generated/domain-v1';
import { takeToTestHref, testHref } from '@/lib/products/workspace-products';

/**
 * What a product's Results view reads (`get_marketing_product_conclusion`,
 * step 3 design §5.2, #421). Nothing here computes a number: every amount,
 * count and range is the round's latest evaluation's, as the server read it.
 */

type Schemas = components['schemas'];
export type ProductConclusion = Schemas['MarketingProductConclusion'];
export type ConclusionTest = Schemas['MarketingConclusionTest'];
export type ConclusionRound = Schemas['MarketingConclusionRound'];
export type ConclusionSummary = Schemas['MarketingConclusionSummary'];
export type ConclusionHandoff = Schemas['MarketingConclusionHandoff'];
export type ConclusionFinding = Schemas['MarketingConclusionFinding'];
export type ConclusionWaiting = Schemas['MarketingConclusionWaiting'];
export type ConclusionOpenRound = Schemas['MarketingConclusionOpenRound'];

/** A product with no card of its own has no tests (`product_not_found`). */
export function emptyConclusion(productId: string): ProductConclusion {
  return {
    product_id: productId,
    empty: 'no_tests',
    waiting: null,
    tests: [],
    test: null,
    findings: [],
  };
}

/**
 * Where the test still waiting for its first result opens: its own page once
 * its ad package is made, the "take to test" screen while its checks run.
 */
export function waitingTestHref(
  slug: string,
  productId: string,
  waiting: ConclusionWaiting
): string {
  return waiting.package_made
    ? testHref(slug, productId, waiting.test_id)
    : takeToTestHref(slug, productId);
}

/** Localization opened on one handed-off ad. */
export function localizationHref(slug: string, decisionId: string): string {
  return `/w/${slug}/localization?source=${encodeURIComponent(decisionId)}`;
}

/**
 * The word a finding's result reads as: an order round says whether the
 * group met the goal, any other round whether it won. Only an order round
 * ever reads "meets the goal".
 */
export function findingStatusKey(finding: ConclusionFinding): string {
  return finding.metric === 'cpa'
    ? `run-result-status-${finding.goal ?? 'not_clear'}`
    : `ladder-outcome-${finding.outcome}`;
}
