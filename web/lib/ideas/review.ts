import type { useTranslation } from 'next-i18next';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import { strategyLanguageFor } from '@/lib/i18n/locales';
import { checkOnItsWay, type IdeasAd, type IdeasDetail } from './ideas-view';
import type { QcMark } from './qc';

/**
 * What the QC card shows of an ad while passing it is checking it (design
 * 2026-12-18 §5.1, #382), read from `get_marketing_ideas_review`: one line
 * for each thing its check found, and what its last pass or reject is worth.
 */

export type IdeasReview = components['schemas']['IdeasReview'];
export type ReviewAd = components['schemas']['IdeasReviewAd'];
export type ReviewFinding = components['schemas']['IdeasReviewFinding'];
/** Why an ad cannot be passed now. */
export type PassBlock = NonNullable<ReviewAd['blocked_by']>;
type ReasonCode = components['schemas']['AdReason']['code'];

type Translate = ReturnType<typeof useTranslation>['t'];

/** Checks the page names in its own words; an ad's own checklist items read as written. */
export const KNOWN_CHECKS: ReadonlySet<string> = new Set([
  'file_valid',
  'product_fidelity',
  'facts_supported',
  'proposition_clear',
  'expression_realized',
  'copy_consistent',
  'language_correct',
  'brand_style',
  'text_readable',
]);
/**
 * Reasons that say what is wrong on their own. "The check wasn't sure"
 * (`low_confidence`) does not: such a finding is named by what was checked,
 * with its "needs you to look" mark.
 */
export const KNOWN_GATES: ReadonlySet<string> = new Set([
  'rendered_text_mismatch',
  'rendered_text_missing',
  'claim_evidence_missing',
  'product_reference_missing',
  'supporting_facts_missing',
  'brand_logo_missing',
  // #265: the image shows words besides its copy.
  'extra_text',
  'extra_text_unsupported',
]);

/**
 * The most exact words there are for a finding: the page's own for its
 * reason, else the check's sentence when it is in the interface's language
 * (plan D5). `null` when there are neither.
 */
function exactLine(
  t: Translate,
  uiLanguage: string,
  finding: ReviewFinding
): string | null {
  if (finding.gate_reason && KNOWN_GATES.has(finding.gate_reason))
    return t(`finding-gate-${finding.gate_reason}`);
  // A check writes in the strategy language (`en-US`), which the interface
  // language (`en`) names differently.
  return finding.text && finding.language === strategyLanguageFor(uiLanguage)
    ? finding.text
    : null;
}

/**
 * One line for a finding that did not pass: the exact words, else what is
 * wrong for a check the page knows, else the finding's own `description`. The
 * review does not carry that one: for an item of the ad's own checklist it is
 * in the ad's check (`IdeasCheckFinding.description`). It says what should
 * be, so the line says that this was not met. Never an id.
 */
export function problemLine(
  t: Translate,
  uiLanguage: string,
  finding: ReviewFinding,
  description?: string
): string {
  const exact = exactLine(t, uiLanguage, finding);
  if (exact !== null) return exact;
  if (KNOWN_CHECKS.has(finding.check_id))
    return t(`review-problem-${finding.check_id}`);
  const item = description?.trim();
  return item
    ? t('review-problem-item', { item })
    : t('review-problem-fallback');
}

/**
 * One line for a finding the check could not settle. Like `problemLine`, but
 * a check the page knows is named by what was checked: nothing says that
 * anything is wrong.
 */
export function unsureLine(
  t: Translate,
  uiLanguage: string,
  finding: ReviewFinding,
  description?: string
): string {
  return (
    exactLine(t, uiLanguage, finding) ??
    (KNOWN_CHECKS.has(finding.check_id)
      ? t(`finding-check-${finding.check_id}`)
      : description?.trim() || t('review-unsure-fallback'))
  );
}

/**
 * An ad that only making it again helps: neither its check nor an unconfirmed
 * photo of it matters any more, so its card says nothing of them. An outdated
 * check is looked for among the reasons: `blocked_by` names the first obstacle
 * only, and an image check still on its way comes before it.
 */
export function toMakeAgain(review: ReviewAd): boolean {
  return (
    review.blocked_by === 'needs_redo' ||
    review.reasons.some((reason) => reason.code === 'check_outdated')
  );
}

/** States of a first batch that will not check its images by itself. */
const BATCH_STOPPED: ReadonlySet<string> = new Set([
  'done',
  'needs_attention',
  'failed',
]);

/**
 * An ad's review as its card shows it now: one without a finished check goes
 * by the ideas, which hear first that a check is on its way or has failed,
 * and reads as being checked while the first batch still has to check it.
 */
export function besideIdeas(
  review: ReviewAd,
  ad: IdeasAd,
  detail: IdeasDetail
): ReviewAd {
  const missing = review.blocked_by === 'check_missing';
  if (!missing && review.blocked_by !== 'check_failed') return review;
  if (missing && ad.check?.state === 'failed')
    return { ...review, blocked_by: 'check_failed' };
  const batch = detail.first_batch;
  const byTheBatch =
    missing &&
    ad.origin === 'generated' &&
    !!batch &&
    !BATCH_STOPPED.has(batch.state);
  return checkOnItsWay(ad) || byTheBatch
    ? { ...review, blocked_by: 'check_in_progress' }
    : review;
}

/** An ad's mark as the card shows it. */
export interface ReviewMark extends QcMark {
  /** It was passed, something has changed since, and passing it again in place settles that. */
  confirmAgain: boolean;
  /** Why it cannot be passed now; then no earlier pass shows, for it no longer helps. */
  blockedBy: PassBlock | null;
}

/**
 * The one mark of an ad, for its card, "Edit this ad" and the list of its
 * versions, out of its review (`useIdeasReview`) and its QC mark
 * (`useIdeasQc`), each with what is still on its way laid over it.
 *
 * What a pass is worth only the review knows; a reject is recorded with the
 * QC marks, and the review hears of it when it is next read. So a reject the
 * QC mark holds, on its way or answered, comes before a review that does not
 * know of it. The one exception is a pass on its way over a reject: only then
 * does the review read `counts` and still give `rejected` among its reasons,
 * and the ad shows as passed.
 *
 * Until the review is read an ad may show as rejected, never as passed: the
 * pass may be an old one that has to be confirmed.
 */
export function reviewMark(
  review: ReviewAd | undefined,
  qc: QcMark | undefined
): ReviewMark {
  const blockedBy = review?.blocked_by ?? null;
  const worth = review?.pass_state;
  const takenBack =
    review?.pass_state === 'counts' &&
    review.reasons.some((reason) => reason.code === 'rejected');
  const held = qc?.state === 'rejected' && !takenBack ? qc : null;
  if (held || worth === 'rejected')
    return {
      state: 'rejected',
      reasons: held?.reasons ?? [],
      note: held?.note ?? '',
      confirmAgain: false,
      blockedBy,
    };
  return {
    state: worth === 'counts' && !blockedBy ? 'passed' : 'unchecked',
    reasons: [],
    note: '',
    confirmAgain: worth === 'confirm_again' && !blockedBy,
    blockedBy,
  };
}

/** What a passed ad that cannot leave yet still needs (#383), and where that is settled. */
export type LeftOut = {
  id: string;
  why: 'needs_redo' | 'confirm_again' | 'check' | 'photo';
  /** "Edit this ad", the ad's own card, or the photos of the product's profile. */
  goTo: 'edit' | 'card' | 'photos';
};

/** What settles each reason an ad may not leave for. */
const SETTLED_BY: Record<ReasonCode, LeftOut['why']> = {
  ideas_changed: 'needs_redo',
  facts_changed: 'needs_redo',
  facts_removed: 'needs_redo',
  photo_unavailable: 'needs_redo',
  image_blocked: 'needs_redo',
  // Only making it again helps then too (`toMakeAgain`).
  check_outdated: 'needs_redo',
  check_missing: 'check',
  check_in_progress: 'check',
  image_check_in_progress: 'check',
  check_failed: 'check',
  check_uncertain: 'check',
  pass_outdated: 'confirm_again',
  not_passed: 'confirm_again',
  facts_unverified: 'confirm_again',
  findings_open: 'confirm_again',
  appearance_unconfirmed: 'confirm_again',
  rejected: 'confirm_again',
  photo_unverified: 'photo',
};

/**
 * What comes first of several, and the order the page lists them in. An ad
 * without a check cannot be confirmed yet, so its check comes before that, as
 * on its card.
 */
export const LEFT_OUT_ORDER = [
  'needs_redo',
  'check',
  'confirm_again',
  'photo',
] as const satisfies readonly LeftOut['why'][];

const GO_TO: Record<LeftOut['why'], LeftOut['goTo']> = {
  needs_redo: 'edit',
  check: 'card',
  confirm_again: 'card',
  photo: 'photos',
};

/**
 * Why an ad that passed stays behind, from its reasons (#383): the one
 * sentence for the bar of the ideas page and for "take to test", whether the
 * ad comes from the review or from a refusal (`{ asset_version_id, status,
 * reasons }`).
 *
 * `renewable`: its photo's check ran out and nothing else happened to its
 * photos (`renewRestores`), which the reasons do not say. Renewing brings the
 * ad back as it was, unless something else means making it again.
 */
export function whyLeftOut(
  reasons: readonly { code: ReasonCode }[],
  renewable = false
): LeftOut['why'] {
  const codes = reasons.map((reason) => reason.code);
  const redo = codes.filter((code) => SETTLED_BY[code] === 'needs_redo');
  if (
    renewable &&
    redo.length > 0 &&
    redo.every((code) => code === 'photo_unavailable')
  )
    return 'photo';
  const found = new Set(codes.map((code) => SETTLED_BY[code]));
  // A reason this page does not know: the ad's card is where to look.
  return LEFT_OUT_ORDER.find((why) => found.has(why)) ?? 'confirm_again';
}

/** Check reasons that ask something of the user, or of an administrator. */
const CHECK_TO_SETTLE: ReadonlySet<ReasonCode> = new Set<ReasonCode>([
  'check_missing',
  'check_failed',
  'check_uncertain',
]);

/** Whether all an ad's check needs is time: it is running, and nobody has to do anything about it. */
export function onlyCheckRunning(
  reasons: readonly { code: ReasonCode }[]
): boolean {
  const codes = reasons.map((reason) => reason.code);
  return (
    codes.some(
      (code) =>
        code === 'check_in_progress' || code === 'image_check_in_progress'
    ) && !codes.some((code) => CHECK_TO_SETTLE.has(code))
  );
}

/**
 * Reasons to make an ad again that go when its product facts are as they were.
 * Not `ideas_changed`: no page offers the copy an image was made with to be
 * changed back before a new one was paid for.
 */
const UNDONE_BY_FACTS: ReadonlySet<ReasonCode> = new Set<ReasonCode>([
  'facts_changed',
  'check_outdated',
]);

/** Whether an ad that needs making again would be right as it is once its facts are changed back, which costs nothing. */
export function undoneByFacts(
  reasons: readonly { code: ReasonCode }[]
): boolean {
  const redo = reasons.filter(
    (reason) => SETTLED_BY[reason.code] === 'needs_redo'
  );
  return (
    redo.length > 0 && redo.every((reason) => UNDONE_BY_FACTS.has(reason.code))
  );
}

/**
 * What keeps each of these ads from leaving, or nothing, as one string: the
 * ideas and a quote that names ads say the same of an ad unless one of them
 * is older (#383).
 */
export function standingOf(
  ads: readonly {
    asset_version_id: string;
    status: string;
    reasons?: readonly { code: string }[] | null;
  }[]
): string {
  return JSON.stringify(
    ads.map((ad) => [
      ad.asset_version_id,
      ad.status,
      ...(ad.reasons ?? []).map((reason) => reason.code),
    ])
  );
}

/**
 * What a download takes now and what stays behind (design 2026-12-18 §5.4,
 * #383), of the ads whose last mark is a pass; the others are in neither
 * list. `renewable`: the ads whose photo only has to be renewed, which a
 * review does not know (`renewRestores`).
 */
export function downloadSplit(
  ads: Iterable<ReviewAd>,
  renewable: ReadonlySet<string> = new Set()
): { ready: string[]; left: LeftOut[] } {
  const ready: string[] = [];
  const left: LeftOut[] = [];
  for (const ad of Array.from(ads)) {
    if (ad.pass_state !== 'counts' && ad.pass_state !== 'confirm_again')
      continue;
    const id = ad.asset_version_id;
    if (ad.exportable) ready.push(id);
    else {
      const why = whyLeftOut(ad.reasons, renewable.has(id));
      left.push({ id, why, goTo: GO_TO[why] });
    }
  }
  return { ready, left };
}
