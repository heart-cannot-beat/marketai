import { useRef } from 'react';
import { useTranslation } from 'next-i18next';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import type { AdDownload } from '@/hooks/ideas/useAdDownload';
import type { PassBar, Unread } from '@/hooks/ideas/usePassIsCheck';
import type { QcCounts } from '@/lib/ideas/qc';
import type { LeftOut } from '@/lib/ideas/review';
import { UnreadNote } from './AdReview';
import { DownloadLeftOut } from './DownloadLeftOut';
import { DownloadState } from './DownloadState';

/** What the bar needs to download by itself (#383). */
export interface Leaving extends Pick<PassBar, 'ready' | 'left' | 'waiting'> {
  download: AdDownload;
  /** An ad's headline, for those who do not see its picture. */
  nameOf: (assetVersionId: string) => string;
  photoHref: string;
  onGoTo: (item: LeftOut) => void;
}

/**
 * The bottom bar while the test ladder is on (design §5.2): how many pictures
 * passed the quality check and how many claims they stand for, how many are
 * not looked at yet, the way into the check before downloading, and "take to
 * test": a link to the ladder's start page once something passed and the
 * marks are read, otherwise a button that cannot be used (as `KeptBar`).
 *
 * While passing is checking (`leaving`, #383) there is no such check: the bar
 * says which passed ads stay behind and why, and downloads the others itself.
 */
export function QcBar({
  counts,
  problem,
  loading = false,
  failed = false,
  onRetry,
  unread,
  onDownload,
  testHref,
  leaving,
}: {
  counts: QcCounts;
  problem: string | null;
  /** The marks are being read for the first time: no counts yet. */
  loading?: boolean;
  /** The marks could not be read: counts would be wrong, so none are shown. */
  failed?: boolean;
  onRetry?: () => void;
  /** The ads' review or the ideas could not be read (#382). */
  unread?: Unread;
  /** Opens the check before downloading; with `leaving`, downloads. */
  onDownload: () => void;
  testHref: string;
  leaving?: Leaving;
}) {
  const { t } = useTranslation('ideas');
  const button = useRef<HTMLButtonElement>(null);
  // Without its review nobody knows which ads passed; `unread` says so.
  const unknown = !!leaving && unread?.line === 'review-failed';
  const known = !loading && !failed && !unknown;
  const busy = !!leaving?.download.busy;
  const noneCanLeave =
    !!leaving &&
    !leaving.waiting &&
    leaving.ready.length === 0 &&
    leaving.left.length > 0;
  const usable = leaving
    ? leaving.ready.length > 0 && !leaving.waiting
    : counts.passed > 0;
  return (
    <div
      className="sticky bottom-0 z-10 -mx-4 space-y-2 border-t border-gray-800 bg-gray-900 px-4 py-3 text-white sm:mx-0 sm:rounded-xl sm:border sm:px-5"
      data-testid="ideas-qc-bar"
    >
      {unread && <UnreadNote unread={unread} onDark />}
      {problem && (
        <p className="text-sm text-red-200" role="alert">
          {problem}
        </p>
      )}
      {leaving && (
        <DownloadState
          {...leaving}
          onGone={() => button.current?.focus({ preventScroll: true })}
        >
          {known && leaving.left.length > 0 && <DownloadLeftOut {...leaving} />}
        </DownloadState>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className="min-w-0 flex-1 basis-56">
          {failed ? (
            <>
              <p className="text-sm text-red-200" role="alert">
                {t('qc-bar-failed')}
              </p>
              <button
                type="button"
                className="mt-1 min-h-11 text-sm font-medium underline"
                onClick={onRetry}
              >
                {t('ideas-retry')}
              </button>
            </>
          ) : loading ? (
            <p className="text-sm text-gray-300" role="status">
              {t('qc-bar-loading')}
            </p>
          ) : (
            !unknown && (
              <>
                {/* Ads that passed and all stay behind: the line below says
                    what to do, not what passing is for. */}
                {(counts.passed > 0 || !leaving?.left.length) && (
                  <p className="text-base font-semibold">
                    {counts.passed === 0
                      ? t(leaving ? 'qc-bar-none-pass' : 'qc-bar-none')
                      : t('qc-bar-join', {
                          passed: t('qc-bar-passed', { count: counts.passed }),
                          claims: t('qc-bar-claims', { count: counts.claims }),
                        })}
                  </p>
                )}
                {noneCanLeave && (
                  <p className="text-sm">{t('download-none')}</p>
                )}
                {counts.unchecked > 0 && (
                  <p className="text-sm text-gray-300">
                    {t('qc-bar-unchecked', { count: counts.unchecked })}
                  </p>
                )}
              </>
            )
          )}
        </div>
        <div className="flex w-full flex-wrap gap-3 sm:w-auto">
          <button
            ref={button}
            type="button"
            className={
              leaving
                ? 'min-h-12 flex-1 rounded-lg border border-gray-500 px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 sm:flex-none'
                : 'min-h-12 flex-1 rounded-lg border border-gray-500 px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none'
            }
            disabled={!known || !usable}
            // Its own download holds it back without taking the focus away.
            aria-disabled={busy || undefined}
            onClick={busy ? undefined : onDownload}
          >
            {t('ideas-download-images')}
          </button>
          {counts.passed > 0 && known ? (
            <GuardedLink
              href={testHref}
              className="flex min-h-12 flex-1 items-center justify-center rounded-lg bg-white px-5 text-sm font-semibold text-gray-900 sm:flex-none"
              data-testid="ideas-take-to-test"
            >
              {t('ideas-take-to-test')}
            </GuardedLink>
          ) : (
            <button
              type="button"
              className="min-h-12 flex-1 rounded-lg bg-white px-5 text-sm font-semibold text-gray-900 disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
              disabled
              data-testid="ideas-take-to-test"
            >
              {t('ideas-take-to-test')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
