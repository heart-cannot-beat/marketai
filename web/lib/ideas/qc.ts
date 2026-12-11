import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { IdeasDetail } from './ideas-view';

/**
 * The quality check of the ads on the ideas page (test ladder, design §5.2):
 * each picture is passed, rejected (with reasons) or not looked at yet. The
 * server holds the marks (`IdeasQc`); the page lays the ones not answered yet
 * over them, so a click shows at once.
 */

export type IdeasQc = components['schemas']['IdeasQc'];

/** The reasons a rejected picture can carry, in the order the page lists them. */
export const QC_REASONS = [
  'product_wrong',
  'unsupported_claim',
  'text_wrong',
  'unusable',
  'other',
] as const;
export type QcReason = (typeof QC_REASONS)[number];

export type QcState = 'unchecked' | 'passed' | 'rejected';

export interface QcMark {
  state: QcState;
  reasons: string[];
  note: string;
}

/** A mark sent and not answered yet. */
export interface PendingQc {
  assetVersionId: string;
  decision: 'passed' | 'rejected';
  reasons: string[];
  note: string;
}

const UNCHECKED: QcMark = { state: 'unchecked', reasons: [], note: '' };

/**
 * The mark of every ad of the ideas. An ad the server has not answered for
 * yet (a new picture, or the first read still on its way) is unchecked; the
 * marks still on their way show over the answer, oldest first.
 */
export function qcStates(
  detail: IdeasDetail,
  qc: IdeasQc | undefined,
  pending: readonly PendingQc[]
): Map<string, QcMark> {
  const held = new Map(qc?.ads.map((mark) => [mark.asset_version_id, mark]));
  const states = new Map<string, QcMark>();
  for (const item of detail.ads) {
    const mark = held.get(item.asset_version_id);
    states.set(
      item.asset_version_id,
      mark
        ? { state: mark.state, reasons: mark.reasons, note: mark.note }
        : { ...UNCHECKED }
    );
  }
  for (const mark of pending) {
    if (!states.has(mark.assetVersionId)) continue;
    states.set(mark.assetVersionId, {
      state: mark.decision,
      reasons: mark.reasons,
      note: mark.note,
    });
  }
  return states;
}

export interface QcCounts {
  passed: number;
  unchecked: number;
  /** Distinct claims the passed ads stand for. */
  claims: number;
}

/** The numbers the bottom bar says; the server's `qc_dict` counts the same way. */
export function qcCounts(
  detail: IdeasDetail,
  states: ReadonlyMap<string, QcMark>
): QcCounts {
  let passed = 0;
  let unchecked = 0;
  const claims = new Set<string>();
  for (const item of detail.ads) {
    const state = states.get(item.asset_version_id)?.state ?? 'unchecked';
    if (state === 'passed') {
      passed += 1;
      // An ad without a claim stands for none, as the server counts it.
      if (item.angle_id) claims.add(item.angle_id);
    } else if (state === 'unchecked') unchecked += 1;
  }
  return { passed, unchecked, claims: claims.size };
}

export function passedIds(
  detail: IdeasDetail,
  states: ReadonlyMap<string, QcMark>
): Set<string> {
  return new Set(
    detail.ads
      .filter((item) => states.get(item.asset_version_id)?.state === 'passed')
      .map((item) => item.asset_version_id)
  );
}

/** What goes to the image model for a reason: fixed English, never the page's language. */
const REDO_SENTENCES: Partial<Record<QcReason, string>> = {
  product_wrong:
    'The product is drawn wrong: make its shape, ports and colours match the product photos exactly.',
  unsupported_claim:
    'Remove any words or claims on the image that the product facts do not support.',
  text_wrong:
    'Fix the text on the image: it must be spelled correctly and match the ad copy.',
  unusable:
    'This image is unusable (ugly, broken or unclear): make a clean, clear, finished image.',
};

const NOTE_LIMIT = 1200;

/** The correction note of a redo: the chosen reasons' sentences, then the user's own. */
export function redoNote(reasons: readonly string[], sentence: string): string {
  const parts: string[] = [];
  for (const reason of QC_REASONS) {
    const fixed = REDO_SENTENCES[reason];
    if (fixed && reasons.includes(reason)) parts.push(fixed);
  }
  const own = sentence.trim();
  if (own) parts.push(own);
  return parts.join(' ').slice(0, NOTE_LIMIT);
}
