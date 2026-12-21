import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'next-i18next';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { AdThumbnail } from '@/components/ideas/AdCard';
import { PRODUCT_PHOTOS_ANCHOR } from '@/components/ideas/PhotoParts';
import { useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import env from '@/lib/env';
import { errorCodeMessage } from '@/lib/i18n/domain-errors';
import type { RefusedAd } from '@/lib/ideas/check-sheet';
import { placeOf } from '@/lib/ideas/ideas-view';
import { renewRestores } from '@/lib/ideas/photos';
import { LEFT_OUT_ORDER, whyLeftOut } from '@/lib/ideas/review';
import { productViewHref } from '@/lib/products/workspace-products';
import { UnavailableNote } from './TestQuotePanel';

/** What the list needs beside its ads. The pages give it only while passing is checking (#383). */
export interface LeftOutPlace {
  /** The ideas the ads belong to, and their product. */
  projectId: string;
  productId: string;
  ideasHref: string;
  /** Whether the round can go on without an ad that is rejected. */
  canReject: boolean;
}

/**
 * What the start command last said: a refusal, `null` for no answer, or
 * nothing. While passing is checking, a refusal over ads that cannot be used
 * lasts until the next quote, which names them itself or finds them put right.
 */
export function useStartProblem(
  quote: { unavailable_reason: string | null } | null
) {
  const [problem, setProblem] = useState<ProblemDetails | null | undefined>(
    undefined
  );
  const overAds =
    env.passIsCheckEnabled && problem?.code === 'ads_not_exportable';
  useEffect(() => {
    if (quote && env.passIsCheckEnabled)
      setProblem((now) =>
        now?.code === 'ads_not_exportable' ? undefined : now
      );
  }, [quote]);
  // The refusal may also arrive after the quote that names the same ads.
  const said = quote?.unavailable_reason === 'ads_not_exportable';
  return [overAds && said ? undefined : problem, setProblem] as const;
}

const LINK = 'btn btn-sm min-h-11 bg-white';

/**
 * The passed ads that keep a round from starting (design 2026-12-18 §5.4,
 * #383), a row for each: its picture, what it lacks and what to do. A round
 * carries every ad that passed, so none is left out silently: each is put
 * right, or rejected, on the ideas page, whose bar has a way to each of them.
 */
export function LadderLeftOut({
  ads,
  role,
  projectId,
  productId,
  ideasHref,
  canReject,
}: LeftOutPlace & {
  ads: readonly RefusedAd[];
  /** A note in the quote, an alert for a start that was refused. */
  role: 'note' | 'alert';
}) {
  const { t } = useTranslation('tests');
  const { current } = useWorkspace();
  const title = useId();
  const { detail, isLoading, refresh } = useIdeasProject(projectId, true);

  // The ideas tell a photo that only ran out from one that is gone. SWR reads
  // them as the list opens; a list that changes is newer than that.
  const named = JSON.stringify(ads);
  const read = useRef(named);
  useEffect(() => {
    if (read.current === named) return;
    read.current = named;
    void refresh();
  }, [named, refresh]);

  const rows = ads.map(({ asset_version_id: id, reasons }) => {
    const item = detail?.ads.find((other) => other.asset_version_id === id);
    const known = detail && item;
    return {
      id,
      name:
        (known && placeOf(detail, item).headline) ??
        t('ideas-ad-image', { ns: 'ideas' }),
      why: whyLeftOut(reasons, known && renewRestores(detail, item)),
    };
  });
  return (
    <div
      className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
      role={role}
      data-testid="ladder-left-out"
    >
      <p id={title} className="font-semibold">
        {t('ladder-left-out-title', { count: ads.length })}
      </p>
      {isLoading ? (
        <p className="flex items-center gap-2" role="status">
          <span
            className="loading loading-spinner loading-sm"
            aria-hidden="true"
          />
          {t('ideas-loading', { ns: 'ideas' })}
        </p>
      ) : (
        <ul role="list" className="space-y-3" aria-labelledby={title}>
          {LEFT_OUT_ORDER.flatMap((why) =>
            rows.filter((row) => row.why === why)
          ).map(({ id, name, why }) => (
            <li key={id} className="flex items-center gap-3">
              {/* The name stays when the picture does not load. */}
              <div role="img" aria-label={name} className="shrink-0">
                <AdThumbnail versionId={id} alt="" size="xs" />
              </div>
              <p className="min-w-0 flex-1">
                {t(`ladder-left-out-${why}${canReject ? '' : '-only'}`)}
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <GuardedLink href={ideasHref} className={LINK}>
          {t('take-back-to-ideas')}
        </GuardedLink>
        {rows.some((row) => row.why === 'photo') && (
          <GuardedLink
            href={`${productViewHref(current.slug, productId, 'profile')}#${PRODUCT_PHOTOS_ANCHOR}`}
            className={LINK}
          >
            {t('review-photo-link', { ns: 'ideas' })}
          </GuardedLink>
        )}
      </div>
    </div>
  );
}

/**
 * A ladder quote's `ads_not_exportable`: each ad by name while passing is
 * checking (`leftOut`); else how many there are, and the check before
 * downloading.
 */
export function AdsNotExportable({
  ads,
  checkHref,
  leftOut,
}: {
  ads: readonly RefusedAd[];
  checkHref: string;
  leftOut?: LeftOutPlace;
}) {
  const { t } = useTranslation('tests');
  if (leftOut && ads.length > 0)
    return <LadderLeftOut ads={ads} role="note" {...leftOut} />;
  return (
    <UnavailableNote
      sentence={
        leftOut
          ? errorCodeMessage(t, 'ads_not_exportable')
          : t('ladder-unavailable-ads_not_exportable', { count: ads.length })
      }
      action={
        <GuardedLink
          href={leftOut ? leftOut.ideasHref : checkHref}
          className={LINK}
        >
          {t(leftOut ? 'take-back-to-ideas' : 'take-go-check')}
        </GuardedLink>
      }
    />
  );
}
