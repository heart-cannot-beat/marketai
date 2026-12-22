import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { DomainOperationMap } from '@/lib/domain-client/generated/operation-map';

/**
 * What the ladder's next-round steps (test ladder design §5.5-§5.11) turn the
 * user's answers into: the round's form, the pictures to make, the cap to
 * raise. Every number the page shows is the server's quote's.
 */

export type RoundQuote = components['schemas']['MarketingLadderRoundQuote'];
export type RoundAnswers = components['schemas']['MarketingLadderRoundAnswers'];
export type GenerationQuote =
  components['schemas']['MarketingLadderGenerationQuote'];
export type LadderCapData = components['schemas']['MarketingLadderCap'];
type LadderRound = components['schemas']['MarketingLadderRound'];
type IdeasDraft = components['schemas']['IdeasGenerationDraft'];

/** The next step a round's result offers, as the plan names them. */
export type NextKind = RoundAnswers['kind'];
/** The element a round of elements changes (`ladder-element-<code>`). */
export type LadderElement = NonNullable<RoundAnswers['element']>;
export type RoundQuoteQuery =
  DomainOperationMap['get_marketing_ladder_round_quote']['queryParams'];
export type GenerationQuoteQuery =
  DomainOperationMap['get_marketing_ladder_generation_quote']['queryParams'];

const ELEMENTS = {
  scene: true,
  person: true,
  headline: true,
} satisfies Record<LadderElement, true>;
// Made from a record keyed by the whole generated union, so a new element in
// the contract does not compile until it is listed (and then the copy spec
// asks for its words).
export const LADDER_ELEMENTS = Object.keys(ELEMENTS) as LadderElement[];

/**
 * Which of a round's ads it carries as an earlier round was frozen with them
 * (#383): rejecting one ends that way on (`ads_not_passed`), and a new image
 * is not taken in its place. The top two again are all such ads. A round of
 * elements carries its original, the quote's first group, and what no group
 * has; the groups after it are versions, which are ads like any other.
 */
export function carriedOver(
  kind: NextKind,
  quote: Pick<RoundQuote, 'subjects'> | null
): (assetVersionId: string) => boolean {
  if (kind === 'rerun_top_two') return () => true;
  if (kind !== 'elements') return () => false;
  const versions = new Set(
    quote?.subjects.slice(1).flatMap((group) => group.asset_version_ids)
  );
  return (assetVersionId) => !versions.has(assetVersionId);
}

/** What the user typed for the next round: its money, its days and the claims added back. */
export interface RoundForm {
  budget: string;
  days: string;
  /** New claims only: the claims of the last round added back. */
  claimIds: string[];
}

export const ROUND_DEFAULT_DAYS = '7';
const MIN_DAYS = 7;
const MAX_DAYS = 90;

export interface RoundFormProblems {
  budget?: 'required' | 'invalid';
  days?: 'required' | 'invalid';
}

const plainAmount = (value: string) => value.replace(/[,\s]/g, '');
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

export function roundFormProblems(form: RoundForm): RoundFormProblems {
  const problems: RoundFormProblems = {};
  const budget = plainAmount(form.budget);
  if (!budget) problems.budget = 'required';
  else if (!MONEY.test(budget) || Number(budget) <= 0)
    problems.budget = 'invalid';
  const days = form.days.trim();
  if (!days) problems.days = 'required';
  else if (
    !/^\d{1,3}$/.test(days) ||
    Number(days) < MIN_DAYS ||
    Number(days) > MAX_DAYS
  )
    problems.days = 'invalid';
  return problems;
}

/**
 * The answers the quote reads and the start command sends, or `null` while
 * any is not a value the server takes, or an elements round has no element.
 * Only the kind that needs an element or claims carries them.
 */
export function roundAnswersOf(
  kind: NextKind,
  form: RoundForm,
  element: LadderElement | null
): RoundAnswers | null {
  if (Object.keys(roundFormProblems(form)).length > 0) return null;
  if (kind === 'elements' && !element) return null;
  const answers: RoundAnswers = {
    kind,
    round_budget: plainAmount(form.budget),
    duration_days: Number(form.days.trim()),
  };
  if (kind === 'elements' && element) answers.element = element;
  if (kind === 'new_claims') answers.claim_ids = [...form.claimIds];
  return answers;
}

/** The answers as the quote's query: values as text, `claim_ids` a list. */
export function roundQueryOf(answers: RoundAnswers): RoundQuoteQuery {
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (value === undefined || value === null) continue;
    query[key] = Array.isArray(value) ? [...value] : String(value);
  }
  return query as unknown as RoundQuoteQuery;
}

/** The query of the picture quote: `count` as text, `element` only for elements. */
export function generationQueryOf(query: {
  kind: 'expressions' | 'elements';
  count: number;
  element?: LadderElement | null;
}): GenerationQuoteQuery {
  return {
    kind: query.kind,
    count: String(query.count),
    ...(query.kind === 'elements' && query.element
      ? { element: query.element }
      : {}),
  };
}

const cents = (value: string) => Math.round(Number(plainAmount(value)) * 100);

/**
 * What "raise the cap" starts with: the budget the round needs (what is spent
 * plus this round's, up to a whole unit, never under the current), and one
 * more round only when the rounds are used up.
 */
export function capPrefill(
  cap: LadderCapData,
  reason: string | null | undefined,
  roundBudget: string
): { budget: string; rounds: string } {
  const current = cents(cap.media_budget);
  const round = Number(plainAmount(roundBudget));
  const needed =
    plainAmount(roundBudget) !== '' && Number.isFinite(round)
      ? cents(cap.spent) + Math.round(round * 100)
      : 0;
  const budget = Math.ceil(Math.max(current, needed) / 100);
  return {
    budget: String(budget),
    rounds: String(
      cap.max_small_rounds + (reason === 'ladder_rounds_used_up' ? 1 : 0)
    ),
  };
}

/** What the count 0 quote still has to do: pictures to make, checks to run. */
export interface MakeWork {
  images: number;
  checks: number;
}

/**
 * The work the count 0 quote reports, or `null` when no step has any. The
 * page does not guess whether a pass started before: the claim's ways of
 * telling may come from the first batch, so this is the only thing it reads.
 */
export function workOf(zero: GenerationQuote): MakeWork | null {
  if (!zero.steps.some((step) => step.quantity > 0)) return null;
  const quantity = (name: string) =>
    zero.steps.find((step) => step.step === name)?.quantity ?? 0;
  return { images: quantity('images'), checks: quantity('checks') };
}

/**
 * Whether the count 0 quote shows pictures for the next round to review: a
 * way of telling the latest round did not use, or a version, with a picture.
 */
export function newPicturesOf(zero: GenerationQuote): boolean {
  return zero.kind === 'elements'
    ? (zero.versions ?? []).some((version) => version.images > 0)
    : zero.ways_of_telling.some(
        (way) => !way.in_latest_round && way.images > 0
      );
}

export interface PictureToMake {
  combinationId: string;
  draftId: string;
  /** The original's picture a version is made from. */
  base?: string;
}

/**
 * The pictures still to make, each with the draft that makes it. A way of
 * telling makes one picture per `missing`, all from its single draft; a
 * version's drafts follow the order of the originals the request named, so
 * the i-th is made from the i-th original. A picture without a draft is
 * counted in `unmatched`.
 */
export function picturesToMake(
  quote: GenerationQuote,
  drafts: IdeasDraft[]
): { items: PictureToMake[]; unmatched: number } {
  const items: PictureToMake[] = [];
  let unmatched = 0;
  if (quote.kind === 'elements') {
    const bases = quote.base_asset_version_ids ?? [];
    for (const version of quote.versions ?? []) {
      const own = drafts.filter(
        (draft) => draft.combination_id === version.combination_id
      );
      bases.forEach((base, index) => {
        if (!version.missing_from.includes(base)) return;
        const draft = own[index];
        if (draft)
          items.push({
            combinationId: version.combination_id,
            draftId: draft.draft_id,
            base,
          });
        else unmatched += 1;
      });
    }
  } else {
    for (const way of quote.ways_of_telling) {
      if (way.missing <= 0) continue;
      const draft = drafts.find(
        (candidate) => candidate.combination_id === way.combination_id
      );
      for (let i = 0; i < way.missing; i += 1) {
        if (draft)
          items.push({
            combinationId: way.combination_id,
            draftId: draft.draft_id,
          });
        else unmatched += 1;
      }
    }
  }
  return { items, unmatched };
}

/**
 * The claims of the last round that can be added back to a new-claims round:
 * the groups outside the top two (they come along anyway), named by the
 * group's label, with the claim of the group's first combination. A group
 * whose combination is not in the ideas is left out.
 */
export function addBackCandidates(
  latest: Pick<LadderRound, 'groups' | 'top_two'>,
  angleOf: (combinationId: string) => string | null | undefined
): { angleId: string; label: string }[] {
  const seen = new Set<string>();
  const found: { angleId: string; label: string }[] = [];
  for (const group of latest.groups) {
    if (latest.top_two.includes(group.id)) continue;
    const first = group.combination_ids[0];
    const angleId = first ? angleOf(first) : undefined;
    if (!angleId || seen.has(angleId)) continue;
    seen.add(angleId);
    found.push({ angleId, label: group.label });
  }
  return found;
}
