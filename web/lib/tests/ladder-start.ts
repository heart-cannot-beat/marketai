import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { DomainOperationMap } from '@/lib/domain-client/generated/operation-map';
import {
  formProblems,
  MIN_DAYS,
  browserTimezone,
  type FormProblems,
  type TakeToTestForm,
} from '@/lib/tests/take-to-test';

/**
 * What the ladder's start page (test ladder design §5.3) turns its answers
 * into. The same four questions as step 2's, except that the attribution is
 * not asked (each round sets its own) and the store says whether it records
 * adds to cart. Every number the page shows is the quote's.
 */

export type LadderQuote = components['schemas']['MarketingLadderQuote'];
/** The answers, as the quote reads them and the start command sends them. */
export type LadderAnswers = components['schemas']['MarketingLadderAnswers'];
/** The same answers as the quote's query string. */
export type LadderQuoteQuery =
  DomainOperationMap['get_marketing_ladder_quote']['queryParams'];

type Round = LadderQuote['rounds'][number];

/** What a round can compare, and how it is judged: each has its own words (`ladder-round-<code>`, `ladder-groups-<code>`, `ladder-metric-<code>`). */
const COMPARES = {
  claims: true,
  expressions: true,
  elements: true,
} satisfies Record<Round['compares'], true>;
const METRICS = {
  cost_per_add_to_cart: true,
  ctr: true,
  cpa: true,
} satisfies Record<Round['metric'], true>;
// The contract knows more windows than the ladder's rounds use: `true` marks
// the ones with words on this page.
const WINDOWS = {
  '1d_click': true,
  '7d_click': false,
  '1d_view': false,
  '1d_click_1d_view': false,
  '7d_click_1d_view': true,
} satisfies Record<Round['attribution_window'], boolean>;
// Each list is made from a record keyed by the whole generated union, so a
// new code in the contract does not compile until it is listed (and then the
// copy spec asks for its words).
export const LADDER_COMPARES = Object.keys(COMPARES) as Round['compares'][];
export const LADDER_METRICS = Object.keys(METRICS) as Round['metric'][];
/** The attribution windows the ladder's rounds use (`ladder-window-<code>`). */
export const LADDER_WINDOWS = (
  Object.keys(WINDOWS) as Round['attribution_window'][]
).filter((code) => WINDOWS[code]);

/** What the user typed; step 2's fields without the attribution window. */
export interface LadderForm extends Omit<TakeToTestForm, 'attributionWindow'> {
  /** Whether the store records adds to cart in Meta; fixed once the test starts. */
  addsToCartTracked: boolean;
}

export function emptyLadderForm(timezone = browserTimezone()): LadderForm {
  return {
    targetCost: '',
    roundBudget: '',
    durationDays: String(MIN_DAYS),
    landingPage: '',
    audience: '',
    offer: '',
    placement: '',
    currency: '',
    accountTimezone: timezone,
    startDate: '',
    maxSmallRounds: '',
    mediaBudget: '',
    addsToCartTracked: true,
  };
}

export type LadderFormProblems = FormProblems;

/** The rules are step 2's: the attribution window is not a ladder answer. */
export function ladderFormProblems(
  form: LadderForm,
  landingRequired: boolean
): LadderFormProblems {
  return formProblems({ ...form, attributionWindow: '' }, landingRequired);
}

const plainAmount = (value: string) => value.replace(/[,\s]/g, '');

/**
 * The quote's query for these answers (`MarketingLadderAnswers`), or `null`
 * while any of them is not a value the server takes. The start command sends
 * the same answers, so the quote and the start agree on what was asked.
 */
export function ladderQuoteQuery(form: LadderForm): LadderAnswers | null {
  if (Object.keys(ladderFormProblems(form, false)).length > 0) return null;
  const text = (value: string) => value.trim() || undefined;
  const answers: LadderAnswers = {
    target_cost: plainAmount(form.targetCost),
    round_budget: plainAmount(form.roundBudget),
    duration_days: Number(form.durationDays.trim()),
    adds_to_cart_tracked: form.addsToCartTracked,
  };
  if (text(form.landingPage)) answers.landing_page = text(form.landingPage);
  if (text(form.audience)) answers.audience = text(form.audience);
  if (text(form.offer)) answers.offer = text(form.offer);
  if (text(form.placement)) answers.placement = text(form.placement);
  if (form.currency) answers.currency = form.currency;
  if (text(form.accountTimezone))
    answers.account_timezone = text(form.accountTimezone);
  if (form.startDate) answers.start_date = form.startDate;
  if (form.maxSmallRounds.trim())
    answers.max_small_rounds = Number(form.maxSmallRounds.trim());
  if (form.mediaBudget.trim())
    answers.media_budget = plainAmount(form.mediaBudget);
  return answers;
}

/** The answers as the quote's query string: every given value, as text. */
export function ladderQueryOf(answers: LadderAnswers): LadderQuoteQuery {
  return Object.fromEntries(
    Object.entries(answers)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key, String(value)])
  ) as LadderQuoteQuery;
}
