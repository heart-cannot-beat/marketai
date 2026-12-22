import { useId } from 'react';
import { useTranslation } from 'next-i18next';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { AdThumbnail } from '@/components/ideas/AdCard';
import { PRODUCT_PHOTOS_ANCHOR } from '@/components/ideas/PhotoParts';
import { useNamedAds } from '@/hooks/tests/useNamedAds';
import { errorCodeMessage } from '@/lib/i18n/domain-errors';
import type { RefusedAd } from '@/lib/ideas/check-sheet';
import { placeOf } from '@/lib/ideas/ideas-view';
import { renewRestores } from '@/lib/ideas/photos';
import {
  LEFT_OUT_ORDER,
  onlyCheckRunning,
  undoneByFacts,
  whyLeftOut,
  type LeftOut,
} from '@/lib/ideas/review';
import { productViewHref } from '@/lib/products/workspace-products';
import { UnavailableNote } from './TestQuotePanel';

/** What the list needs beside its ads. The pages give it only while passing is checking (#383). */
export interface LeftOutPlace {
  /** The ideas the ads belong to, and their product. */
  projectId: string;
  productId: string;
  ideasHref: string;
  /** Whether the round carries this ad as an earlier round was frozen with it (`carriedOver`); in round 1 none is. */
  carried?: (assetVersionId: string) => boolean;
  /** Asks for a new quote once the ideas say something else of a named ad; round 1's follows the ideas by itself. */
  onChanged?: () => void;
}

const LINK = 'btn btn-sm min-h-11 bg-white';
/** White in the dark theme too, whose own text is light and whose own hover is black. */
const LEFT_OUT_LINK = `${LINK} text-gray-900 hover:bg-gray-100`;

/**
 * What an ad lacks and what to do, as the end of its key. An ad an earlier
 * round was frozen with can be neither rejected, which ends the round's way
 * on, nor replaced by a new image (`-only`). A check without a certain result
 * is settled by the server: nobody is asked to check that ad again.
 */
function saidOf(
  { reasons }: RefusedAd,
  why: LeftOut['why'],
  carried: boolean
): string {
  if (why === 'check' && onlyCheckRunning(reasons)) return 'checking';
  const uncertain =
    why === 'check' && reasons.some(({ code }) => code === 'check_uncertain');
  const says = uncertain ? 'uncertain' : why;
  if (!carried) return says;
  return undoneByFacts(reasons) ? 'changed-only' : `${says}-only`;
}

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
  carried,
  onChanged,
}: LeftOutPlace & {
  /** Keep the same array while the quote or the refusal is the same (`useNamedAds`). */
  ads: readonly RefusedAd[];
  /** A note in the quote, an alert for a start that was refused. */
  role: 'note' | 'alert';
}) {
  const { t } = useTranslation('tests');
  const { t: tIdeas } = useTranslation('ideas');
  const { current } = useWorkspace();
  const title = useId();
  const { detail, isLoading } = useNamedAds(projectId, ads, onChanged);

  const rows = ads.map((named) => {
    const id = named.asset_version_id;
    const item = detail?.ads.find((other) => other.asset_version_id === id);
    const known = detail && item;
    // Only the ideas say whether a photo merely ran out. Without them the ad
    // is taken for one of those: the photo's page tells, at no cost.
    const why = whyLeftOut(
      named.reasons,
      known ? renewRestores(detail, item) : true
    );
    return {
      id,
      name:
        (known && placeOf(detail, item).headline) ?? tIdeas('ideas-ad-image'),
      why,
      says: saidOf(named, why, carried?.(id) ?? false),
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
          {tIdeas('ideas-loading')}
        </p>
      ) : (
        <ul role="list" className="space-y-3" aria-labelledby={title}>
          {LEFT_OUT_ORDER.flatMap((why) =>
            rows.filter((row) => row.why === why)
          ).map(({ id, name, says }) => (
            <li key={id} className="flex items-center gap-3">
              {/* The name stays when the picture does not load. */}
              <div role="img" aria-label={name} className="shrink-0">
                <AdThumbnail versionId={id} alt="" size="xs" />
              </div>
              <p className="min-w-0 flex-1">{t(`ladder-left-out-${says}`)}</p>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <GuardedLink href={ideasHref} className={LEFT_OUT_LINK}>
          {t('ladder-left-out-go')}
        </GuardedLink>
        {!isLoading && rows.some((row) => row.why === 'photo') && (
          <GuardedLink
            href={`${productViewHref(current.slug, productId, 'profile')}#${PRODUCT_PHOTOS_ANCHOR}`}
            className={LEFT_OUT_LINK}
          >
            {tIdeas('review-photo-link')}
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
          className={leftOut ? LEFT_OUT_LINK : LINK}
        >
          {t(leftOut ? 'ladder-left-out-go' : 'take-go-check')}
        </GuardedLink>
      }
    />
  );
}
