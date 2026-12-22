import { useId } from 'react';
import { useTranslation } from 'next-i18next';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { LEFT_OUT_ORDER, type LeftOut } from '@/lib/ideas/review';
import { AdThumbnail } from './AdCard';

/** As many as fit beside each other on a phone, with "+N" after them. */
const PICTURES = 4;
/** A picture is 40 px wide; what is tapped is 44. */
const TAP =
  'flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md';

/**
 * The passed ads a download leaves behind (design 2026-12-18 §5.4, #383), a
 * row for each reason: the ads by their pictures, each leading to where that
 * is settled, and one sentence that says what they need.
 */
export function DownloadLeftOut({
  left,
  nameOf,
  photoHref,
  onGoTo,
}: {
  left: readonly LeftOut[];
  /** An ad's headline, for those who do not see its picture. */
  nameOf: (assetVersionId: string) => string;
  /** Where a product photo is confirmed or renewed. */
  photoHref: string;
  /** Goes to the ad's card or its edit page. */
  onGoTo: (item: LeftOut) => void;
}) {
  const rows = LEFT_OUT_ORDER.map((why) =>
    left.filter((item) => item.why === why)
  ).filter((items) => items.length > 0);
  if (rows.length === 0) return null;
  return (
    <ul role="list" className="space-y-2" data-testid="download-left-out">
      {rows.map((items) => (
        <Row
          key={items[0].why}
          items={items}
          nameOf={nameOf}
          photoHref={photoHref}
          onGoTo={onGoTo}
        />
      ))}
    </ul>
  );
}

function Row({
  items,
  nameOf,
  photoHref,
  onGoTo,
}: Omit<Parameters<typeof DownloadLeftOut>[0], 'left'> & {
  items: readonly LeftOut[];
}) {
  const { t } = useTranslation('ideas');
  const sentence = useId();
  const { why } = items[0];
  const nameFor = (item: LeftOut) =>
    t(`left-out-go-${why}`, { ad: nameOf(item.id) });
  const next = items[PICTURES];
  const more = items.length - PICTURES;
  const go = { photoHref, onGoTo };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div role="group" aria-labelledby={sentence} className="flex gap-1">
        {items.slice(0, PICTURES).map((item) => (
          <GoTo key={item.id} item={item} label={nameFor(item)} {...go}>
            <AdThumbnail versionId={item.id} alt="" size="xs" />
          </GoTo>
        ))}
        {next && (
          <GoTo
            item={next}
            label={t('left-out-more', { count: more, next: nameFor(next) })}
            {...go}
          >
            <span className="text-sm font-semibold underline">+{more}</span>
          </GoTo>
        )}
      </div>
      <p id={sentence} className="min-w-0 flex-1 basis-40 text-sm">
        {t(`left-out-${why}`, { count: items.length })}
      </p>
    </li>
  );
}

/** The product's photos are on another page, which is a link; the rest is on this one. */
function GoTo({
  item,
  label,
  photoHref,
  onGoTo,
  children,
}: {
  item: LeftOut;
  label: string;
  photoHref: string;
  onGoTo: (item: LeftOut) => void;
  children: JSX.Element;
}) {
  return item.goTo === 'photos' ? (
    <GuardedLink href={photoHref} className={TAP} aria-label={label}>
      {children}
    </GuardedLink>
  ) : (
    <button
      type="button"
      className={TAP}
      aria-label={label}
      onClick={() => onGoTo(item)}
    >
      {children}
    </button>
  );
}
