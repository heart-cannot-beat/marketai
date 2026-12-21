import { useId } from 'react';
import { useTranslation } from 'next-i18next';
import type { AdPass } from '@/hooks/ideas/usePassIsCheck';
import type { QcMark } from '@/lib/ideas/qc';
import { CheckOne } from './CheckOne';
import { BUTTON, PRESSED } from './PaidImageAction';

/**
 * The quality check of one picture (test ladder, design §5.2): Pass records
 * a pass; Reject always opens the reject screen. A picture the automatic
 * check stopped cannot be passed until it is redone. Shared by the ad card
 * and "Edit this ad".
 *
 * While passing is checking (`pass`, #382) the line under the buttons says
 * what holds the pass up, with the ad's check where that is what it waits
 * for, or that an earlier pass has to be confirmed.
 */
export function QcButtons({
  mark,
  adId,
  blocked = false,
  busy = false,
  disabled = false,
  pass,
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
  /** Passing is checking: its `mark` is the one shown, and `blocked` is not asked. */
  pass?: AdPass;
  onPass: () => void;
  onReject: () => void;
}) {
  const { t } = useTranslation('ideas');
  const line = useId();
  const passed = mark.state === 'passed';
  const rejected = mark.state === 'rejected';
  const blockedBy = pass?.mark.blockedBy;
  const confirmAgain = !!pass?.mark.confirmAgain;
  const held = pass ? !!blockedBy : blocked;
  const checking = blockedBy === 'check_in_progress';
  const why = blockedBy
    ? t(`review-blocked-${blockedBy}`)
    : confirmAgain
      ? t('review-confirm-again')
      : held
        ? t('qc-cant-pass')
        : null;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2 [&>button]:flex-1">
        {/* A passed picture's Pass stays reachable (aria-disabled, no-op) so a
            keyboard user lands on "Passed"; a blocked one is not clickable. */}
        <button
          type="button"
          aria-pressed={passed}
          aria-disabled={passed || held ? true : undefined}
          aria-describedby={why ? line : undefined}
          disabled={busy || disabled || pass?.waiting}
          className={passed ? PRESSED : BUTTON}
          onClick={passed || held ? undefined : onPass}
        >
          {passed
            ? t('qc-passed')
            : confirmAgain
              ? t('review-confirm-pass')
              : t('qc-pass')}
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
      {why && (
        <p
          id={line}
          className="text-xs text-amber-800 dark:text-amber-300"
          role={checking ? 'status' : undefined}
        >
          {checking && (
            <span
              className="loading loading-spinner loading-xs mr-1 align-middle"
              aria-hidden="true"
            />
          )}
          {why}
        </p>
      )}
      {pass?.check && (
        // "Edit this ad" goes from one version to another in place.
        <CheckOne key={pass.check.one.assetVersionId} {...pass.check} />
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
