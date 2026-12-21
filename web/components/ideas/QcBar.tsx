import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import type { AdDownload } from '@/hooks/ideas/useAdDownload';
import type { PassBar, Unread } from '@/hooks/ideas/usePassIsCheck';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { ideasProblem } from '@/lib/ideas/ideas-problems';
import type { QcCounts } from '@/lib/ideas/qc';
import type { LeftOut } from '@/lib/ideas/review';
import { AdThumbnail } from './AdCard';
import { UnreadNote } from './AdReview';
import { DownloadLeftOut } from './DownloadLeftOut';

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

/** Refusals that say an ad is not what the page took it for, or is gone. */
const ADS_CHANGED = new Set([
  'ads_not_exportable',
  'ads_not_passed',
  'ad_not_found',
]);

/**
 * How the bar's download goes (#383): how many files are saved, why nothing
 * was, and each file that did not arrive, by its picture, to ask for again.
 * An ad that can no longer leave is not offered here: `children`, the ads that
 * stay behind, say why.
 *
 * On a phone both lists scroll within one small height, for the bar stays over
 * the page; what the last click came to is always in sight.
 */
function DownloadState({
  download: { phase, again, saveAgain },
  ready,
  nameOf,
  onGone,
  children,
}: Pick<Leaving, 'download' | 'ready' | 'nameOf'> & {
  /** A file's button is gone, and the focus with it. */
  onGone: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('ideas');
  const id = useId();
  const saves = phase.kind === 'done' ? Object.values(phase.saves) : [];
  const total = phase.kind === 'working' ? phase.total : saves.length;
  const done = saves.filter((save) => save !== 'saving').length;
  const saved = saves.filter((save) => save === 'saved').length;
  const running = done < total;
  const failed =
    phase.kind === 'done' && !running
      ? phase.downloads
          .map((item) => item.asset_version_id)
          .filter((item) => phase.saves[item] === 'failed')
          .filter((item) => ready.includes(item))
      : [];

  const pressed = useRef<string | null>(null);
  const waitsFor = failed.join();
  useEffect(() => {
    if (!pressed.current || waitsFor.split(',').includes(pressed.current))
      return;
    pressed.current = null;
    // Not when the user has gone elsewhere meanwhile.
    if (document.activeElement === document.body) onGone();
    // Only a change of the files left matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitsFor]);

  const why = (problem: ProblemDetails | null) =>
    problem && ADS_CHANGED.has(problem.code)
      ? t('download-changed')
      : ideasProblem(t, problem);
  const problem =
    phase.kind === 'refused'
      ? t('download-changed')
      : phase.kind === 'problem'
        ? why(phase.problem)
        : phase.kind === 'done' && phase.problem
          ? why(phase.problem)
          : null;

  return (
    <>
      {(failed.length > 0 || children) && (
        <div className="-m-1 max-h-40 space-y-2 overflow-y-auto p-1 sm:max-h-none">
          {failed.length > 0 && (
            <ul role="list" className="space-y-2">
              {failed.map((item) => {
                const asking = again.includes(item);
                return (
                  <li key={item} className="flex items-center gap-3 text-sm">
                    <AdThumbnail versionId={item} alt="" size="xs" />
                    <span id={`${id}-${item}`} className="sr-only">
                      {nameOf(item)}
                    </span>
                    <p className="min-w-0 flex-1" role="status">
                      {t(asking ? 'check-save-saving' : 'check-save-failed')}
                    </p>
                    <button
                      id={`${id}-${item}-again`}
                      type="button"
                      className="min-h-11 shrink-0 px-2 font-medium underline aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
                      aria-labelledby={`${id}-${item}-again ${id}-${item}`}
                      aria-disabled={asking || undefined}
                      onClick={() => {
                        if (asking) return;
                        pressed.current = item;
                        void saveAgain(item);
                      }}
                    >
                      {t('check-save-again')}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {children}
        </div>
      )}
      {problem && (
        <p className="text-sm text-red-200" role="alert">
          {problem}
        </p>
      )}
      {/* A refusal is of the last click: not beside what one before it saved. */}
      {(running || (saved > 0 && !problem)) && (
        <div className="text-sm" role="status">
          {running ? (
            <p>{t('download-saving', { done, total })}</p>
          ) : (
            <>
              <p className="font-semibold">
                {t('check-done-title', { count: saved })}
              </p>
              <p className="text-gray-300">{t('check-done-note')}</p>
            </>
          )}
        </div>
      )}
    </>
  );
}
