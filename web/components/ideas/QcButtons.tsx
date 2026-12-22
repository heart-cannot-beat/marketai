import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'next-i18next';
import type { AdPass } from '@/hooks/ideas/usePassIsCheck';
import type { QcMark } from '@/lib/ideas/qc';
import { CheckOne } from './CheckOne';
import { BUTTON, HELD, PRESSED } from './PaidImageAction';

/**
 * Two cards stand side by side on a phone, and Pass and Reject side by side
 * in each: a label has about 60 px there, and would break inside its button
 * (U48). The padding is replaced, not added to: of two, the stylesheet would
 * choose.
 */
const onOneLine = (style: string) =>
  style.replace('px-4', 'whitespace-nowrap px-1');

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
  problem,
  quiet = false,
  onPass,
  onReject,
}: {
  mark: QcMark;
  /** The picture's id: its buttons carry it so the page can put the focus there. */
  adId?: string;
  /** The automatic check stopped this picture (`needs_redo`). */
  blocked?: boolean;
  busy?: boolean;
  /** The marks are not known yet (still loading, or the read failed). */
  disabled?: boolean;
  /** Passing is checking: its `mark` is the one shown, and `blocked` is not asked. */
  pass?: AdPass;
  /** Why the last pass of this picture did not go through. */
  problem?: string | null;
  /** The page announces the problem: here it is only read. */
  quiet?: boolean;
  onPass: () => void;
  onReject: () => void;
}) {
  const { t } = useTranslation('ideas');
  const line = useId();
  const passed = mark.state === 'passed';
  const rejected = mark.state === 'rejected';
  const blockedBy = pass?.mark.blockedBy;
  const confirmAgain = !!pass?.mark.confirmAgain;
  const style = (base: string) => (pass ? onOneLine(base) : base);
  const held = pass ? !!blockedBy : blocked;
  const checking = blockedBy === 'check_in_progress';
  const why = blockedBy
    ? t(
        `review-blocked-${blockedBy === 'needs_redo' && pass?.renew ? 'renew' : blockedBy}`
      )
    : confirmAgain
      ? t('review-confirm-again')
      : held
        ? t('qc-cant-pass')
        : null;

  // The check button goes once its check is on its way, and the focus with
  // it: Pass, whose line now says so, takes it, unless the user went
  // elsewhere meanwhile. (One "Edit this ad" serves every version in turn.)
  const passButton = useRef<HTMLButtonElement>(null);
  const checked = useRef<string | null>(null);
  const offered = !!pass?.check;
  useEffect(() => {
    if (offered) return;
    const here = checked.current !== null && checked.current === adId;
    checked.current = null;
    if (here && document.activeElement === document.body)
      passButton.current?.focus({ preventScroll: true });
  }, [offered, adId]);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2 [&>button]:flex-1">
        {/* A passed picture's Pass stays reachable (aria-disabled, no-op) so a
            keyboard user lands on "Passed"; a blocked one is not clickable. */}
        <button
          ref={passButton}
          type="button"
          aria-pressed={passed}
          aria-disabled={passed || held ? true : undefined}
          aria-describedby={why ? line : undefined}
          disabled={busy || disabled || pass?.waiting}
          data-qc-pass={pass && adId}
          className={style(passed ? PRESSED : pass && held ? HELD : BUTTON)}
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
          className={style(rejected ? PRESSED : BUTTON)}
          onClick={onReject}
        >
          {rejected ? t('qc-rejected') : t('qc-reject')}
        </button>
      </div>
      {problem && (
        <p
          className="text-sm text-red-700 dark:text-red-300"
          role={quiet ? undefined : 'alert'}
        >
          {problem}
        </p>
      )}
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
        <CheckOne
          key={pass.check.one.assetVersionId}
          {...pass.check}
          onPress={() => {
            checked.current = adId ?? null;
          }}
        />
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
