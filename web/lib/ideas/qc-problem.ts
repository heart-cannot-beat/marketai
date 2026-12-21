import { QcFailed } from '@/hooks/ideas/useIdeasQc';
import { errorMessage } from '@/lib/i18n/domain-errors';

type Translate = Parameters<typeof errorMessage>[0];

/** Problems whose shared copy speaks of something else; the page says its own. */
export const KEEP_PROBLEM_COPY: Record<string, string> = {
  ad_not_found: 'ideas-keep-ad-gone',
  marketing_project_not_found: 'ideas-keep-ad-gone',
};

/** The same for a quality mark; the page has read an ad that changed again by the time it says so (#382). */
const QC_PROBLEM_COPY: Record<string, string> = {
  ...KEEP_PROBLEM_COPY,
  ad_changed: 'review-changed',
};

/** What a quality mark that did not go through says, on the ideas page and the reject screen. */
export function qcProblemCopy(t: Translate, error: unknown): string {
  if (error instanceof QcFailed && error.problem)
    return QC_PROBLEM_COPY[error.problem.code]
      ? t(QC_PROBLEM_COPY[error.problem.code])
      : errorMessage(t, error.problem);
  return error instanceof QcFailed && error.uncertain
    ? t('qc-uncertain')
    : t('qc-failed');
}
