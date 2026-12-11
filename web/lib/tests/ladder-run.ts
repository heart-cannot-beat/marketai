import type { components } from '@/lib/domain-client/generated/domain-v1';
import { moneyLabel } from '@/lib/tests/take-to-test';

/**
 * What the ladder test page (test ladder design §5.4-§5.11) names by code.
 * Each list is made from a record keyed by the whole generated union, so a
 * new code in the contract does not compile until it is listed (and then the
 * copy spec asks for its words).
 */

type Schemas = components['schemas'];
export type MarketingLadder = Schemas['MarketingLadder'];
export type LadderRound = Schemas['MarketingLadderRound'];
export type LadderGroup = Schemas['MarketingLadderGroup'];
/** How a group (or a claim's round) ended. */
export type LadderOutcome = NonNullable<
  Schemas['MarketingClaimRound']['outcome']
>;
/** What may follow a round. */
export type LadderStep = Schemas['MarketingLadder']['next_steps'][number];
export type LadderResult = NonNullable<LadderRound['result']>;
export type LadderWhy = NonNullable<LadderRound['why_not_separated']>;
type LadderMetric = Schemas['MarketingLadderQuote']['rounds'][number]['metric'];

const OUTCOMES = {
  won: true,
  lost: true,
  retry_later: true,
  not_yet: true,
} satisfies Record<LadderOutcome, true>;
const RESULTS = {
  winner: true,
  no_conclusion: true,
  passed: true,
  none_passed: true,
} satisfies Record<LadderResult, true>;
const WHY = {
  short_of_data: true,
  unsteady_daily_numbers: true,
  uneven_spend: true,
  observational: true,
  overlapping: true,
} satisfies Record<LadderWhy, true>;
const STEPS = {
  expressions: true,
  elements: true,
  rerun_top_two: true,
  new_claims: true,
  end: true,
} satisfies Record<LadderStep, true>;
/** Every code an evaluation writes into a group's `reason_codes`; others read as `ladder-reason-other`. */
const REASONS = {
  insufficient_adds_to_cart: true,
  insufficient_purchases: true,
  insufficient_clicks: true,
  insufficient_impressions: true,
  insufficient_spend: true,
  insufficient_days: true,
  no_spend: true,
  missing_ad_day_data: true,
  missing_metric_value: true,
  invalid_metric_values: true,
  unbound_exported_assets: true,
  delivery_conditions_changed: true,
  quality_review_changed: true,
  final_checkpoint_not_mature: true,
  degenerate_daily_uncertainty: true,
} satisfies Record<string, true>;

export const LADDER_OUTCOMES = Object.keys(OUTCOMES) as LadderOutcome[];
export const LADDER_RESULTS = Object.keys(RESULTS) as LadderResult[];
export const LADDER_WHY = Object.keys(WHY) as LadderWhy[];
export const LADDER_STEPS = Object.keys(STEPS) as LadderStep[];
export const LADDER_REASONS = Object.keys(REASONS) as (keyof typeof REASONS)[];

/**
 * A group's estimate as a sentence part: adds to cart and orders are money,
 * the click rate a percentage. No estimate (`null`) is empty.
 */
export function estimateText(
  metric: LadderMetric,
  value: string | null | undefined,
  currency: string,
  lang: string
): string {
  if (value === null || value === undefined || value === '') return '';
  if (metric === 'ctr') {
    const ratio = Number(value);
    const options = {
      style: 'percent',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    } as const;
    try {
      return new Intl.NumberFormat(lang, options).format(ratio);
    } catch {
      return `${(ratio * 100).toFixed(2)}%`;
    }
  }
  return moneyLabel(lang, value, currency);
}
