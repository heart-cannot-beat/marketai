import { useTranslation } from 'next-i18next';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import type { Unread } from '@/hooks/ideas/usePassIsCheck';
import type { QcCounts } from '@/lib/ideas/qc';
import { UnreadNote } from './AdReview';

/**
 * The bottom bar while the test ladder is on (design §5.2): how many pictures
 * passed the quality check and how many claims they stand for, how many are
 * not looked at yet, the way into the check before downloading, and "take to
 * test": a link to the ladder's start page once something passed and the
 * marks are read, otherwise a button that cannot be used (as `KeptBar`).
 */
export function QcBar({
  counts,
  problem,
  loading = false,
  failed = false,
  onRetry,
  unread,
  onCheck,
  testHref,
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
  onCheck: () => void;
  testHref: string;
}) {
  const { t } = useTranslation('ideas');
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
            <>
              <p className="text-base font-semibold">
                {counts.passed === 0
                  ? t('qc-bar-none')
                  : t('qc-bar-join', {
                      passed: t('qc-bar-passed', { count: counts.passed }),
                      claims: t('qc-bar-claims', { count: counts.claims }),
                    })}
              </p>
              {counts.unchecked > 0 && (
                <p className="text-sm text-gray-300">
                  {t('qc-bar-unchecked', { count: counts.unchecked })}
                </p>
              )}
            </>
          )}
        </div>
        <div className="flex w-full flex-wrap gap-3 sm:w-auto">
          <button
            type="button"
            className="min-h-12 flex-1 rounded-lg border border-gray-500 px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
            disabled={loading || failed || counts.passed === 0}
            onClick={onCheck}
          >
            {t('ideas-download-images')}
          </button>
          {counts.passed > 0 && !loading && !failed ? (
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
