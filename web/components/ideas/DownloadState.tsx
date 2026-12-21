import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import { savedIn, type AdDownload } from '@/hooks/ideas/useAdDownload';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { ideasProblem } from '@/lib/ideas/ideas-problems';
import { AdThumbnail } from './AdCard';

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
export function DownloadState({
  download: { phase, again, saveAgain },
  ready,
  nameOf,
  onGone,
  children,
}: {
  download: AdDownload;
  /** The ads a download takes now. */
  ready: readonly string[];
  /** An ad's headline, for those who do not see its picture. */
  nameOf: (assetVersionId: string) => string;
  /** A file's button is gone, and the focus with it. */
  onGone: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('ideas');
  const id = useId();
  const saves = phase.kind === 'done' ? Object.values(phase.saves) : [];
  const total = phase.kind === 'working' ? phase.total : saves.length;
  const done = saves.filter((save) => save !== 'saving').length;
  const saved = phase.kind === 'done' ? savedIn(phase.saves) : 0;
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

  const why = (problem: ProblemDetails | null, changed: string) =>
    problem && ADS_CHANGED.has(problem.code)
      ? t(changed)
      : ideasProblem(t, problem);
  const refusals =
    phase.kind === 'done' ? Object.values(phase.refusals ?? {}) : [];
  // Each once: several files are mostly refused for the same reason.
  const problems = Array.from(
    new Set(
      phase.kind === 'refused'
        ? [t('download-changed')]
        : phase.kind === 'problem'
          ? [why(phase.problem, 'download-changed')]
          : // Of its own file: others may have been saved.
            refusals.map(({ problem }) =>
              why(problem, 'download-again-changed')
            )
    )
  );
  // What was saved before a refusal is not what the last click came to.
  const savedBefore = Math.max(0, ...refusals.map((refusal) => refusal.saved));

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
      {problems.map((problem) => (
        <p key={problem} className="text-sm text-red-200" role="alert">
          {problem}
        </p>
      ))}
      {(running || saved > savedBefore) && (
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
