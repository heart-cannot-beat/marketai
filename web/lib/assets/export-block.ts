import type { components } from '@/lib/domain-client/generated/domain-v1';
import env from '@/lib/env';
import type { DomainProblem } from '@/lib/i18n/domain-errors';
import { REDO_REASONS } from '@/lib/ideas/check-sheet';

/**
 * Why an image may not leave through the creative library (Issue #219):
 * it is an ad of ads-first ideas that is still a draft, or one that needs
 * redoing. The server derives it; the pages only say it in plain words.
 */
export type AssetExportBlock = components['schemas']['AssetExportBlock'];

/** One ad a refusal names (`ads_not_exportable`'s `params.ads`). */
export interface RefusedAd extends AssetExportBlock {
  asset_version_id: string;
}

export interface ExportRefusal {
  /** The first refused ads, in the order they were asked for. */
  ads: RefusedAd[];
  /** How many ads were refused in all; `ads` may name fewer. */
  count: number;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The reason codes the `assets` copy has a sentence for. */
const REASONS = new Set([
  'ideas_changed',
  'facts_changed',
  'facts_removed',
  'photo_unavailable',
  'image_blocked',
  'facts_unverified',
  'photo_unverified',
  'appearance_unconfirmed',
  'image_check_in_progress',
  'check_missing',
  'check_in_progress',
  'check_failed',
  'check_uncertain',
  'findings_open',
  'check_outdated',
  'rejected',
  'pass_outdated',
  'not_passed',
]);

/** The reasons a pass settles: there is one thing to do about them (#384). */
const SETTLED_BY_PASS: ReadonlySet<string> = new Set([
  'facts_unverified',
  'appearance_unconfirmed',
  'findings_open',
  'not_passed',
]);

/** Beside these, passing the ad is not the way out, or they say so themselves. */
const NOT_BY_A_PASS: ReadonlySet<string> = new Set([
  ...Array.from(REDO_REASONS),
  'check_outdated',
  'rejected',
  'pass_outdated',
]);

/** A check that has no result yet: it comes before the pass. */
const CHECK_PENDING: ReadonlySet<string> = new Set([
  'image_check_in_progress',
  'check_missing',
  'check_in_progress',
  'check_failed',
  'check_uncertain',
]);

/** "Ad draft · can't be exported yet" / "Needs redoing · can't be exported". */
export function exportBlockLabel(
  t: Translate,
  block: Pick<AssetExportBlock, 'status'>
): string {
  return t(
    block.status === 'needs_redo'
      ? 'export-block-needs-redo'
      : 'export-block-draft'
  );
}

/** "Ad draft" / "Ad that needs redoing": what the ad is, in a list of refused ads. */
export function exportBlockStatus(
  t: Translate,
  block: Pick<AssetExportBlock, 'status'>
): string {
  return t(
    block.status === 'needs_redo'
      ? 'export-block-status-needs-redo'
      : 'export-block-status-draft'
  );
}

const sentenceKey = (code: string) =>
  REASONS.has(code)
    ? `export-block-reason-${code}`
    : 'export-block-reason-other';

/**
 * While passing is checking (#384), nobody checks a fact or a look one by one:
 * what a pass settles is said once, as passing the ad, in the first one's
 * place or after a check that has to come first. The server does not tell an
 * ad nobody passed from one whose pass does not cover its facts, so the
 * sentence is true of both.
 */
function sentenceKeysWhilePassing(codes: string[]): string[] {
  const others = codes.filter((code) => !SETTLED_BY_PASS.has(code));
  const keys = others.map((code) =>
    // "Needs checking again" is no way out here: a new check is not offered.
    code === 'check_outdated'
      ? 'export-block-reason-check_outdated-pass'
      : sentenceKey(code)
  );
  const first = codes.findIndex((code) => SETTLED_BY_PASS.has(code));
  if (first === -1 || others.some((code) => NOT_BY_A_PASS.has(code)))
    return keys;
  const place = others.reduce(
    (at, code, index) =>
      CHECK_PENDING.has(code) ? Math.max(at, index + 1) : at,
    first
  );
  keys.splice(place, 0, 'export-block-reason-needs_pass');
  return keys;
}

/**
 * The block's reasons as sentences, each once and in the server's order; while
 * passing is checking, the pass's sentence may come after a check's (#384). A
 * code this page has no sentence for reads as "something isn't checked yet"
 * rather than as the code itself.
 */
export function exportBlockReasons(
  t: Translate,
  block: Pick<AssetExportBlock, 'reasons'>
): string[] {
  const codes = (block.reasons ?? []).map((reason) => reason.code);
  const keys = env.passIsCheckEnabled
    ? sentenceKeysWhilePassing(codes)
    : codes.map(sentenceKey);
  return Array.from(new Set(keys.map((key) => t(key))));
}

/** The ads an `ads_not_exportable` refusal names, or `null` for any other problem. */
export function exportRefusal(
  problem: DomainProblem | null | undefined
): ExportRefusal | null {
  if (problem?.code !== 'ads_not_exportable') return null;
  const params = (problem.params ?? {}) as {
    ads?: RefusedAd[];
    count?: number;
  };
  const ads = Array.isArray(params.ads) ? params.ads : [];
  return {
    ads,
    count: typeof params.count === 'number' ? params.count : ads.length,
  };
}
