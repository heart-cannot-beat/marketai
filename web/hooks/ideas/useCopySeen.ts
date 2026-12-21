import { useEffect } from 'react';
import {
  placeOf,
  type IdeasAd,
  type IdeasDetail,
} from '@/lib/ideas/ideas-view';
import type { ReviewAd } from '@/lib/ideas/review';

/**
 * Whether the copy "Edit this ad" shows for an ad is the copy its pass would
 * record as looked at (#382). The page shows the ideas' copy and a pass sends
 * the review's, and the two are read separately: an uploaded image stays the
 * same ad when its words are changed elsewhere, so nothing else tells that
 * one of them is old. While they differ Pass waits, and the ideas are read
 * again, once for each copy the review brings (the review follows the ideas
 * by itself). An ad that cannot be passed has nothing to wait for.
 */
export function useCopySeen(
  detail: IdeasDetail,
  ad: IdeasAd | undefined,
  review: ReviewAd | undefined,
  refresh: () => Promise<void>
): boolean {
  const shown = ad && placeOf(detail, ad);
  const seen =
    !shown ||
    !review ||
    !!review.blocked_by ||
    (review.headline === shown.headline && review.body_copy === shown.bodyCopy);
  const copyHash = review?.copy_hash;
  useEffect(() => {
    if (!seen) void refresh();
  }, [seen, copyHash, refresh]);
  return seen;
}
