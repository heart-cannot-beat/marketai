import { useCallback, useState } from 'react';
import env from '@/lib/env';
import {
  checkModeOf,
  type IdeasAd,
  type IdeasDetail,
} from '@/lib/ideas/ideas-view';
import { renewRestores } from '@/lib/ideas/photos';
import type { QcCounts } from '@/lib/ideas/qc';
import {
  besideIdeas,
  downloadSplit,
  reviewMark,
  whyLeftOut,
  type IdeasReview,
  type LeftOut,
  type ReviewAd,
  type ReviewMark,
} from '@/lib/ideas/review';
import type { IdeasCommands, OneCheck } from './useIdeasCommands';
import { QcFailed, type QcBody, type UseIdeasQcResult } from './useIdeasQc';
import { useIdeasReview } from './useIdeasReview';
import { usePaidStarts, type LostCheck } from './usePaidStarts';

/** The check the user can start from one ad's card (`CheckOne`). */
export interface CheckOffer {
  one: OneCheck;
  /** Its last check did not finish: this one is another try. */
  again: boolean;
  /**
   * The user confirmed a cost for this image, and none of a check of it was
   * charged: an automatic check that could not start leaves the ad so (#383).
   */
  uncharged: boolean;
  /** The newest check the ideas know of; a new one shows that a start went through. */
  last: string | null;
  /** What it costs at most, or why none can be started now. */
  price: IdeasReview['check'];
  commands: Pick<IdeasCommands, 'quoteCheck' | 'startChecks' | 'held'>;
  /** The checks nobody answered for, by ad; they outlive the card. */
  lostChecks: Map<string, LostCheck>;
  readNow: PassIsCheck['readNow'];
}

/** What could not be read, for the page to say where ads are passed. */
export interface Unread {
  /**
   * Without the review nothing can be passed; without the newest ideas the
   * page goes on with those it read before.
   */
  line: 'review-failed' | 'review-reread-failed';
  /** Reads the ideas and the review again. */
  readAgain: () => void;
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
  /** Renewing its photo is all it needs (#233), as the bar has it too. */
  renew: boolean;
  /** Where a product photo is confirmed. */
  photoHref: string;
  /** Why its last pass did not go through, which its card says until its next mark. */
  refused?: QcFailed;
  /** Only when the review or the ideas could not be read. */
  unread?: Unread;
}

/** What the bottom bar says of the ads, out of the same review as their cards (#383). */
export interface PassBar {
  counts: QcCounts;
  /** The passed ads a download takes now, in the ideas' order. */
  ready: string[];
  /** The passed ads that stay behind, and why. */
  left: LeftOut[];
  /** A mark is on its way: its ad is in neither list, and a download waits. */
  waiting: boolean;
  /** The review is being read for the first time. */
  reading: boolean;
  /**
   * `ready` and `left` as one string, to tell whether they changed; `null`
   * while a mark is on its way or they could not be read.
   */
  lists: string | null;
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
  bar: PassBar;
  unread?: Unread;
}

/** How an image the user confirmed a cost for came to be. */
const PAID_FOR: ReadonlySet<NonNullable<IdeasAd['origin']>> = new Set([
  'generated',
  'corrected',
  'image_tool',
] as const);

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
  ideasFailed,
  qc,
  commands,
  photoHref,
}: {
  projectId: string;
  detail: IdeasDetail | undefined;
  /** The ideas could not be read; `detail` is then the reading before that. */
  ideasFailed: boolean;
  qc: Pick<UseIdeasQcResult, 'states' | 'record'>;
  commands: IdeasCommands;
  photoHref: string;
}): PassIsCheck | null {
  const review = useIdeasReview(projectId, detail, env.passIsCheckEnabled);
  const { lostChecks } = usePaidStarts(projectId);
  // The ads whose mark is on its way. Two marks of one ad never wait together,
  // or its card could not tell which of them came last.
  const [marking, setMarking] = useState<readonly string[]>([]);
  // The ads whose last pass did not go through, and why: a pass takes one
  // click, so several are on their way before the first is answered, and the
  // page's one problem line can only say the latest (U51).
  const [refusals, setRefusals] = useState<ReadonlyMap<string, QcFailed>>(
    () => new Map()
  );
  const { refresh: readIdeas } = commands;
  const { refresh: readReview } = review;
  const readNow = useCallback(async () => {
    await Promise.all([readIdeas(), readReview()]);
  }, [readIdeas, readReview]);
  if (!env.passIsCheckEnabled || !detail) return null;
  const ideas = detail;

  const unread: Unread | undefined =
    review.failed || ideasFailed
      ? {
          line: review.failed ? 'review-failed' : 'review-reread-failed',
          readAgain: () => void readNow(),
        }
      : undefined;
  const isMarking = (assetVersionId: string) =>
    marking.includes(assetVersionId);

  async function marked(assetVersionId: string, send: () => Promise<void>) {
    setMarking((ids) => [...ids, assetVersionId]);
    settle([assetVersionId]);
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

  /**
   * Whether renewing its photo is all an ad needs: one answer for the bar, its
   * card and its edit page (#383). `renewRestores` knows the photos only; the
   * ad may have to be made again all the same. By the ideas' own reasons while
   * its review is not read.
   */
  const renews = (item: IdeasAd) =>
    renewRestores(ideas, item) &&
    whyLeftOut((read(item).review ?? item).reasons ?? [], true) === 'photo';

  function settle(ids: readonly string[]) {
    setRefusals((now) =>
      ids.some((id) => now.has(id))
        ? new Map(Array.from(now).filter(([id]) => !ids.includes(id)))
        : now
    );
  }

  // The card has something else to say by now, or there is no card: what was
  // said is over for good, so it does not come back when that passes.
  const over = Array.from(refusals.keys()).filter((id) => {
    const item = ideas.ads.find((other) => other.asset_version_id === id);
    const mark = item && read(item).mark;
    return !mark || mark.state === 'passed' || mark.blockedBy !== null;
  });
  if (over.length > 0) settle(over);

  /** "The latest version is shown" is not true while it could not be read. */
  function refusalOf(assetVersionId: string) {
    const refusal = refusals.get(assetVersionId);
    return unread && refusal?.problem?.code === 'ad_changed'
      ? undefined
      : refusal;
  }

  function offer(item: IdeasAd, mark: ReviewMark): CheckOffer | undefined {
    const again = mark.blockedBy === 'check_failed';
    if (!again && mark.blockedBy !== 'check_missing') return;
    const executionMode = checkModeOf(ideas, item);
    const price = executionMode === 'mock' ? EXAMPLE_PRICE : review.check;
    return (
      price && {
        one: { assetVersionId: item.asset_version_id, executionMode },
        again,
        uncharged:
          !again &&
          executionMode === 'byok' &&
          PAID_FOR.has(item.origin ?? 'generated'),
        last: item.check?.id ?? null,
        price,
        commands,
        lostChecks,
        readNow,
      }
    );
  }

  function bar(): PassBar {
    const passed = ideas.ads.filter(
      (item) => read(item).mark.state === 'passed'
    );
    const last = ideas.ads.flatMap((item) => {
      const { review: shown, mark } = read(item);
      // A reject comes before a review that does not know of it (`reviewMark`).
      return !shown ||
        mark.state === 'rejected' ||
        isMarking(shown.asset_version_id)
        ? []
        : [shown];
    });
    const split = downloadSplit(
      last,
      new Set(ideas.ads.filter(renews).map((item) => item.asset_version_id))
    );
    const waiting = marking.length > 0;
    return {
      counts: {
        passed: passed.length,
        claims: new Set(passed.map((item) => item.angle_id).filter(Boolean))
          .size,
        unchecked: ideas.ads.filter((item) => {
          const { review: shown, mark } = read(item);
          // An ad newer than the review has not been looked at either.
          return (
            mark.state !== 'rejected' &&
            (shown?.pass_state ?? 'none') === 'none'
          );
        }).length,
      },
      ...split,
      waiting,
      reading: review.isLoading,
      lists:
        waiting || unread || review.isLoading ? null : JSON.stringify(split),
    };
  }

  return {
    readNow,
    bar: bar(),
    of: (item) => {
      const { review: shown, mark } = read(item);
      return {
        review: shown,
        mark,
        busy: isMarking(item.asset_version_id),
        waiting: review.failed || !shown,
        check: offer(item, mark),
        renew: renews(item),
        photoHref,
        refused: refusalOf(item.asset_version_id),
        unread,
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
      marked(assetVersionId, async () => {
        try {
          await review.pass(assetVersionId);
        } catch (error) {
          const why = error instanceof QcFailed ? error : new QcFailed(null);
          setRefusals((now) => new Map(now).set(assetVersionId, why));
          throw why;
        }
      }),
    reject: (assetVersionId, body) =>
      marked(assetVersionId, async () => {
        await qc.record(assetVersionId, body);
        // A rejected ad cannot leave any more, which the ideas say of it too;
        // the page does not wait for them, only for the review its card reads.
        void commands.refresh();
        await review.refresh();
      }),
    unread,
  };
}
