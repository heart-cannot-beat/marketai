import { useId } from 'react';
import { useTranslation } from 'next-i18next';
import type { QcMark } from '@/lib/ideas/qc';
import { BUTTON, PRESSED } from './PaidImageAction';

/**
 * The quality check of one picture (test ladder, design §5.2): Pass records
 * a pass; Reject always opens the reject screen. A picture the automatic
 * check stopped cannot be passed until it is redone. Shared by the ad card
 * and "Edit this ad".
 */
export function QcButtons({
  mark,
  adId,
  blocked = false,
  busy = false,
  disabled = false,
  onPass,
  onReject,
}: {
  mark: QcMark;
  /** The picture's id: the Reject button carries it so the page can return focus to it. */
  adId?: string;
  /** The automatic check stopped this picture (`needs_redo`). */
  blocked?: boolean;
  busy?: boolean;
  /** The marks are not known yet (still loading, or the read failed). */
  disabled?: boolean;
  onPass: () => void;
  onReject: () => void;
}) {
  const { t } = useTranslation('ideas');
  const why = useId();
  const passed = mark.state === 'passed';
  const rejected = mark.state === 'rejected';
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2 [&>button]:flex-1">
        {/* A passed picture's Pass stays reachable (aria-disabled, no-op) so a
            keyboard user lands on "Passed"; a blocked one is not clickable. */}
        <button
          type="button"
          aria-pressed={passed}
          aria-disabled={passed || blocked ? true : undefined}
          aria-describedby={blocked ? why : undefined}
          disabled={busy || disabled}
          className={passed ? PRESSED : BUTTON}
          onClick={passed || blocked ? undefined : onPass}
        >
          {passed ? t('qc-passed') : t('qc-pass')}
        </button>
        {/* Reject opens a screen, so it is not a toggle. */}
        <button
          type="button"
          disabled={busy || disabled}
          data-qc-reject={adId}
          className={rejected ? PRESSED : BUTTON}
          onClick={onReject}
        >
          {rejected ? t('qc-rejected') : t('qc-reject')}
        </button>
      </div>
      {blocked && (
        <p id={why} className="text-xs text-amber-800 dark:text-amber-300">
          {t('qc-cant-pass')}
        </p>
      )}
      {rejected && mark.reasons.length > 0 && (
        <p className="text-xs text-gray-700 dark:text-gray-300">
          {mark.reasons
            .map((reason) => t(`qc-reason-${reason}`))
            .join(t('list-separator'))}
        </p>
      )}
    </div>
  );
}
