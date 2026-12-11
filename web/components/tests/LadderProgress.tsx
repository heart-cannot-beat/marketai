import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { LADDER_COMPARES } from '@/lib/tests/ladder-start';
import type { MarketingLadder } from '@/lib/tests/ladder-run';
import { moneyLabel } from '@/lib/tests/take-to-test';

/**
 * The test's three stages (design §5.4): claims, ways of telling, elements.
 * The latest round's stage is the current one, the stages before it are done;
 * another round of the same stage (a rerun, new claims, another element) keeps
 * it. Under it, the cap in one line. An ended test has no current stage; a
 * stage is done there only if its round was read (a test stopped before the
 * latest round's result leaves that stage open).
 */
export function LadderProgress({ ladder }: { ladder: MarketingLadder }) {
  const { t, i18n } = useTranslation('tests');
  const latest = ladder.rounds[ladder.rounds.length - 1];
  const reached = latest ? LADDER_COMPARES.indexOf(latest.compares) : -1;
  const money = (value: string) =>
    moneyLabel(i18n.language, value, ladder.currency);

  return (
    <div className="space-y-2" data-testid="ladder-progress">
      <ol
        aria-label={t('ladder-progress-label')}
        className="flex gap-2"
        data-testid="ladder-stages"
      >
        {LADDER_COMPARES.map((stage, index) => {
          const current = !ladder.ended && index === reached;
          const done = ladder.ended
            ? index < reached || (index === reached && Boolean(latest?.result))
            : index < reached;
          return (
            <li
              key={stage}
              aria-current={current ? 'step' : undefined}
              className={classNames(
                'min-w-0 flex-1 rounded-lg border px-2 py-2 text-center text-xs font-semibold sm:text-sm',
                current
                  ? 'border-gray-900 bg-gray-900 text-white dark:border-gray-100 dark:bg-gray-100 dark:text-gray-900'
                  : done
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100'
                    : 'border-gray-200 text-gray-600 dark:border-gray-700 dark:text-gray-400'
              )}
            >
              <span className="block break-words">
                {done && <span aria-hidden="true">{'✓ '}</span>}
                {t(`ladder-progress-${stage}`)}
              </span>
              {done && (
                <span className="sr-only">{t('ladder-progress-done')}</span>
              )}
            </li>
          );
        })}
      </ol>
      <p
        className="text-sm text-gray-600 dark:text-gray-400"
        data-testid="ladder-progress-line"
      >
        {ladder.ended
          ? t('ladder-progress-line-ended', {
              spent: money(ladder.cap.spent),
              budget: money(ladder.cap.media_budget),
              count: ladder.cap.rounds_used,
            })
          : t('ladder-progress-line', {
              ordinal: latest?.ordinal ?? ladder.cap.rounds_used,
              spent: money(ladder.cap.spent),
              budget: money(ladder.cap.media_budget),
              count: ladder.cap.remaining_rounds,
            })}
      </p>
    </div>
  );
}
