import { useEffect, useRef, useState } from 'react';
import { useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import type { RefusedAd } from '@/lib/ideas/check-sheet';
import { standingOf } from '@/lib/ideas/review';

/**
 * The ideas behind the passed ads a quote or a refused start names (#383).
 *
 * They are read again with each new list, also one of the same ads for the
 * same reasons: whether a photo only ran out is said by the ideas alone.
 *
 * `onChanged` is called when they say something else of a named ad than the
 * list does, as when its check has finished: the quote is then out of date.
 * Only a reading that is not older than the list counts, and each thing it
 * says is told once, so a quote that does not agree is not asked for on and
 * on. Leave it out while a quote is on its way, which may know already.
 */
export function useNamedAds(
  projectId: string,
  ads: readonly RefusedAd[],
  onChanged?: () => void
) {
  const { detail, failed, isLoading, refresh } = useIdeasProject(
    projectId,
    true
  );
  const loading = useRef(isLoading);
  loading.current = isLoading;
  /** The list the ideas were last read for. */
  const [readFor, setReadFor] = useState<readonly RefusedAd[] | null>(null);
  useEffect(() => {
    // The first reading is on its way already.
    if (loading.current) {
      setReadFor(ads);
      return;
    }
    // One that comes late is not of the list that has taken this one's place.
    let replaced = false;
    void refresh().then(() => {
      if (!replaced) setReadFor(ads);
    });
    return () => {
      replaced = true;
    };
  }, [ads, refresh]);

  const standing =
    detail && !failed && readFor === ads
      ? standingOf(
          ads.map(
            (named) =>
              detail.ads.find(
                (item) => item.asset_version_id === named.asset_version_id
              ) ?? named
          )
        )
      : null;
  const news = standing !== null && standing !== standingOf(ads);
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (!news || !onChanged || told.current === standing) return;
    told.current = standing;
    onChanged();
  }, [news, onChanged, standing]);

  return { detail, isLoading };
}
