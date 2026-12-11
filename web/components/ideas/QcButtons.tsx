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
  blocked = false,
  busy = false,
  onPass,
  onReject,
}: {
  mark: QcMark;
  /** The automatic check stopped this picture (`needs_redo`). */
  blocked?: boolean;
  busy?: boolean;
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
        <button
          type="button"
          aria-pressed={passed}
          aria-describedby={blocked ? why : undefined}
          disabled={busy || blocked || passed}
          className={passed ? PRESSED : BUTTON}
          onClick={onPass}
        >
          {passed ? t('qc-passed') : t('qc-pass')}
        </button>
        <button
          type="button"
          aria-pressed={rejected}
          disabled={busy}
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
