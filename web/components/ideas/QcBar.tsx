import { useTranslation } from 'next-i18next';
import type { QcCounts } from '@/lib/ideas/qc';

/**
 * The bottom bar while the test ladder is on (design §5.2): how many pictures
 * passed the quality check and how many claims they stand for, how many are
 * not looked at yet, and the way into the check before downloading. No
 * "take to test" here: the ladder's start page comes later (F2).
 */
export function QcBar({
  counts,
  problem,
  onCheck,
}: {
  counts: QcCounts;
  problem: string | null;
  onCheck: () => void;
}) {
  const { t } = useTranslation('ideas');
  return (
    <div
      className="sticky bottom-0 z-10 -mx-4 space-y-2 border-t border-gray-800 bg-gray-900 px-4 py-3 text-white sm:mx-0 sm:rounded-xl sm:border sm:px-5"
      data-testid="ideas-qc-bar"
    >
      {problem && (
        <p className="text-sm text-red-200" role="alert">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className="min-w-0 flex-1 basis-56">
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
        </div>
        <div className="flex w-full flex-wrap gap-3 sm:w-auto">
          <button
            type="button"
            className="min-h-12 flex-1 rounded-lg border border-gray-500 px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
            disabled={counts.passed === 0}
            onClick={onCheck}
          >
            {t('ideas-download-images')}
          </button>
        </div>
      </div>
    </div>
  );
}
