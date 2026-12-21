import { useCallback, useState } from 'react';
import env from '@/lib/env';
import {
  checkModeOf,
  type IdeasAd,
  type IdeasDetail,
} from '@/lib/ideas/ideas-view';
import { renewRestores } from '@/lib/ideas/photos';
import {
  besideIdeas,
  reviewMark,
  type IdeasReview,
  type ReviewAd,
  type ReviewMark,
} from '@/lib/ideas/review';
import type { IdeasCommands, OneCheck } from './useIdeasCommands';
import type { QcBody, UseIdeasQcResult } from './useIdeasQc';
import { useIdeasReview } from './useIdeasReview';

/** The check the user can start from one ad's card (`CheckOne`). */
export interface CheckOffer {
  one: OneCheck;
  /** Its last check did not finish: this one is another try. */
  again: boolean;
  /** The newest check the ideas know of; a new one shows that a start went through. */
  last: string | null;
  /** What it costs at most, or why none can be started now. */
  price: IdeasReview['check'];
  commands: Pick<IdeasCommands, 'quoteCheck' | 'startChecks'>;
  readNow: PassIsCheck['readNow'];
}

/** What one ad's card and "Edit this ad" show while passing is checking (#382). */
export interface AdPass {
  /** Absent until it is read, and when it could not be. */
  review: ReviewAd | undefined;
  mark: ReviewMark;
  /** A pass or a reject of this ad is on its way: its buttons wait. */
  busy: boolean;
  /** The review is not read, or could not be: Pass waits, Reject does not. */
  waiting: boolean;
  /** Absent where no check can be asked for. */
  check?: CheckOffer;
  /** It cannot be passed, and renewing its photo is all it needs (#233). */
  renew: boolean;
  /** Where a product photo is confirmed. */
  photoHref: string;
  /** Only when the review could not be read: reads it again. */
  onReadAgain?: () => void;
}

export interface PassIsCheck {
  /** Reads the ideas and the review as they are now; always the same function. */
  readNow: () => Promise<void>;
  of: (item: IdeasAd) => AdPass;
  markOf: (assetVersionId: string) => ReviewMark;
  /** Whether a pass or a reject of this ad is on its way. */
  marking: (assetVersionId: string) => boolean;
  /** Both throw `QcFailed` when the mark is not saved. */
  pass: (assetVersionId: string) => Promise<void>;
  reject: (assetVersionId: string, body: QcBody) => Promise<void>;
  onReadAgain?: () => void;
}

/** An example (Mock) image is checked as an example, which is free and needs no key. */
const EXAMPLE_PRICE: IdeasReview['check'] = {
  available: true,
  unavailable_reason: null,
  maximum_cost: '0',
};

/**
 * The ideas page while passing is checking (design 2026-12-18 §5, #382): what
 * each ad's card reads out of the review and the QC marks, the check it can
 * offer, and its marks. `null` while the switch is off, when it asks for
 * nothing, or until the ideas are read.
 */
export function usePassIsCheck({
  projectId,
  detail,
  qc,
  commands,
  photoHref,
}: {
  projectId: string;
  detail: IdeasDetail | undefined;
  qc: Pick<UseIdeasQcResult, 'states' | 'record'>;
  commands: IdeasCommands;
  photoHref: string;
}): PassIsCheck | null {
  const review = useIdeasReview(projectId, detail, env.passIsCheckEnabled);
  // The ads whose mark is on its way. Two marks of one ad never wait together,
  // or its card could not tell which of them came last.
  const [marking, setMarking] = useState<readonly string[]>([]);
  const { refresh: readIdeas } = commands;
  const { refresh: readReview } = review;
  const readNow = useCallback(async () => {
    await Promise.all([readIdeas(), readReview()]);
  }, [readIdeas, readReview]);
  if (!env.passIsCheckEnabled || !detail) return null;
  const ideas = detail;

  const onReadAgain = review.failed ? () => void review.refresh() : undefined;
  const isMarking = (assetVersionId: string) =>
    marking.includes(assetVersionId);

  async function marked(assetVersionId: string, send: () => Promise<void>) {
    setMarking((ids) => [...ids, assetVersionId]);
    try {
      await send();
    } finally {
      setMarking((ids) => ids.filter((id) => id !== assetVersionId));
    }
  }

  const read = (item: IdeasAd) => {
    const held = review.byAd.get(item.asset_version_id);
    const shown = held && besideIdeas(held, item, ideas);
    return {
      review: shown,
      mark: reviewMark(shown, qc.states.get(item.asset_version_id)),
    };
  };

  function offer(item: IdeasAd, mark: ReviewMark): CheckOffer | undefined {
    const again = mark.blockedBy === 'check_failed';
    if (!again && mark.blockedBy !== 'check_missing') return;
    const executionMode = checkModeOf(ideas, item);
    const price = executionMode === 'mock' ? EXAMPLE_PRICE : review.check;
    return (
      price && {
        one: { assetVersionId: item.asset_version_id, executionMode },
        again,
        last: item.check?.id ?? null,
        price,
        commands,
        readNow,
      }
    );
  }

  return {
    readNow,
    of: (item) => {
      const { review: shown, mark } = read(item);
      return {
        review: shown,
        mark,
        busy: isMarking(item.asset_version_id),
        waiting: review.failed || !shown,
        check: offer(item, mark),
        renew: mark.blockedBy === 'needs_redo' && renewRestores(ideas, item),
        photoHref,
        onReadAgain,
      };
    },
    markOf: (assetVersionId) => {
      const item = ideas.ads.find(
        (other) => other.asset_version_id === assetVersionId
      );
      return item
        ? read(item).mark
        : reviewMark(undefined, qc.states.get(assetVersionId));
    },
    marking: isMarking,
    pass: (assetVersionId) =>
      marked(assetVersionId, () => review.pass(assetVersionId)),
    reject: (assetVersionId, body) =>
      marked(assetVersionId, async () => {
        await qc.record(assetVersionId, body);
        // A rejected ad cannot leave any more, which the ideas say of it too;
        // the page does not wait for them, only for the review its card reads.
        void commands.refresh();
        await review.refresh();
      }),
    onReadAgain,
  };
}
