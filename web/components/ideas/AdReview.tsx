import { useTranslation } from 'next-i18next';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import classNames from 'classnames';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import type { Unread } from '@/hooks/ideas/usePassIsCheck';
import type { IdeasAd } from '@/lib/ideas/ideas-view';
import {
  problemLine,
  toMakeAgain,
  unsureLine,
  type ReviewAd,
} from '@/lib/ideas/review';

/** A line that opens; its marker shows that it does, so it is no flex box. */
const FOLDED = 'min-h-11 cursor-pointer py-3';

/**
 * An ad's words right under its picture (design 2026-12-18 §5.1, #382): the
 * body is not in the picture but is published with it, so both are looked at
 * together. An image of content its place no longer holds shows none: the
 * review gives the words the ideas hold there now, which are not its own (#198).
 */
export function AdCopy({
  review,
  language,
}: {
  review: ReviewAd;
  /** The ads' language. */
  language?: string;
}) {
  const { t } = useTranslation('ideas');
  if (review.reasons.some((reason) => reason.code === 'ideas_changed'))
    return null;
  return (
    <div className="space-y-1 break-words text-sm">
      <p>
        <span className="font-medium">{t('ideas-ad-headline')}</span>{' '}
        <span lang={language}>{review.headline}</span>
      </p>
      <p>
        <span className="font-medium">{t('review-body')}</span>{' '}
        <span lang={language}>{review.body_copy}</span>
      </p>
    </div>
  );
}

/**
 * What the user needs beside the picture to pass or reject an ad (design
 * 2026-12-18 §5.1, #382): a line for each thing that did not pass its check,
 * or that nothing was found; how many the check was not sure about and which
 * facts the ad uses, each folded away, for a pass needs neither opened; and a
 * product photo nobody confirmed yet, which a pass does not settle (§5.3).
 * Shared by the ad's card and "Edit this ad".
 */
export function AdReview({
  ad,
  review,
  photoHref,
}: {
  ad: IdeasAd;
  review: ReviewAd;
  /** Where the photo is confirmed: the photos of the product's profile. */
  photoHref: string;
}) {
  const { t, i18n } = useTranslation('ideas');
  // An item of the ad's own checklist is named by what it asks, which the
  // review does not carry.
  const asked = new Map(
    (ad.check?.findings ?? []).map((item) => [item.check_id, item.description])
  );
  const { problems, unsure, facts } = review;
  const again = toMakeAgain(review);
  const clear =
    !!review.check_id && problems.length === 0 && unsure.length === 0 && !again;
  const photo =
    !again &&
    review.reasons.some((reason) => reason.code === 'photo_unverified');
  return (
    <div className="min-w-0 break-words text-sm">
      {problems.length > 0 && (
        <ul
          role="list"
          aria-label={t('review-problems')}
          className="space-y-1 text-amber-900 dark:text-amber-200"
        >
          {problems.map((finding) => (
            <li key={finding.check_id} className="flex gap-1.5">
              <ExclamationTriangleIcon
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0">
                {problemLine(
                  t,
                  i18n.language,
                  finding,
                  asked.get(finding.check_id)
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {clear && (
        <p className="text-gray-700 dark:text-gray-300">{t('review-clear')}</p>
      )}
      {unsure.length > 0 && (
        <details>
          <summary
            className={classNames(FOLDED, 'text-amber-900 dark:text-amber-200')}
          >
            {t('review-unsure', { count: unsure.length })}
          </summary>
          <ul className="list-disc space-y-1 pb-2 pl-5">
            {unsure.map((finding) => (
              <li key={finding.check_id}>
                {unsureLine(
                  t,
                  i18n.language,
                  finding,
                  asked.get(finding.check_id)
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {facts.length > 0 && (
        <details>
          <summary
            className={classNames(FOLDED, 'text-gray-700 dark:text-gray-300')}
          >
            {t('review-facts', { count: facts.length })}
          </summary>
          <ul role="list" className="space-y-2 pb-2">
            {facts.map((fact) => (
              <li key={fact.id}>
                <p>{fact.statement}</p>
                {fact.source_quote && (
                  <p className="text-xs text-gray-600 dark:text-gray-400">
                    {t('ideas-panel-fact-source', { quote: fact.source_quote })}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {photo && (
        <div>
          <p className="text-amber-800 dark:text-amber-300">
            {t('review-photo-unconfirmed')}
          </p>
          <GuardedLink
            href={photoHref}
            className="link inline-flex min-h-11 items-center font-medium underline-offset-2"
          >
            {t('review-photo-link')}
          </GuardedLink>
        </div>
      )}
    </div>
  );
}

/**
 * The review or the ideas could not be read, and the way to read them again.
 * In the page's bottom bar (`onDark`) and beside the Pass button of "Edit
 * this ad".
 */
export function UnreadNote({
  unread,
  onDark = false,
}: {
  unread: Unread;
  onDark?: boolean;
}) {
  const { t } = useTranslation('ideas');
  return (
    <div className="text-sm">
      <p
        className={onDark ? 'text-red-200' : 'text-red-700 dark:text-red-300'}
        role="alert"
      >
        {t(unread.line)}
      </p>
      <button
        type="button"
        className="min-h-11 font-medium underline"
        onClick={unread.readAgain}
      >
        {t('ideas-retry')}
      </button>
    </div>
  );
}
