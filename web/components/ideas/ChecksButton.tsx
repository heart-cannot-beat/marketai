import { useState } from 'react';
import { useTranslation } from 'next-i18next';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import env from '@/lib/env';
import { costLabel } from '@/lib/ideas/first-batch-view';
import { checksReason, ideasProblem } from '@/lib/ideas/ideas-problems';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import {
  useChecksQuote,
  type IdeasCommands,
} from '@/hooks/ideas/useIdeasCommands';
import { CHECKS, usePaidStarts } from '@/hooks/ideas/usePaidStarts';
import { BUTTON, PRIMARY } from './PaidImageAction';
import { ProblemNote } from './ProblemNote';
import { SpendLimitLink, isSpendLimit } from './SpendLimitLink';

/**
 * Why no check can be started now, in one sentence, with the way to the spend
 * limits when they are why. Shared with the check of one ad (`CheckOne`).
 */
export function ChecksUnavailable({ reason }: { reason: string }) {
  const { t } = useTranslation('ideas');
  const { text, own } = checksReason(t, reason);
  return (
    <>
      <p className="text-sm text-gray-700 dark:text-gray-300" role="note">
        {own ? text : t('checks-unavailable-reason', { reason: text })}
      </p>
      {isSpendLimit(reason) && <SpendLimitLink />}
    </>
  );
}

/**
 * "Check N ads · up to $X" (#197, #200): new versions are not checked by
 * themselves, so the user starts their check. The number is the checks
 * quote's; clicking confirms it (`quote_hash`). The quote counts every ad of
 * the ideas without a finished check that somebody can still use, not the
 * rejected ones nor those to make again (#401). With none left there is no
 * button.
 *
 * While passing is checking (#383): a check of one of these ads whose answer
 * was lost may have been taken, and may have failed since, without the page
 * knowing. A click then reads the ideas and the quote first; another quote is
 * shown, and the next click confirms that one.
 */
export function ChecksButton({
  projectId,
  detail,
  commands,
  primary,
}: {
  projectId: string;
  detail: IdeasDetail;
  commands: Pick<IdeasCommands, 'startChecks' | 'refresh'>;
  primary?: boolean;
}) {
  const { t, i18n } = useTranslation('ideas');
  const quote = useChecksQuote(projectId, detail);
  const paid = usePaidStarts(projectId);
  const [busy, setBusy] = useState(false);
  /** The quote the page said is another one than was clicked; only of it. */
  const [changed, setChanged] = useState<string | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null | undefined>(
    undefined
  );
  if (quote.kind === 'loading') return null;
  if (quote.kind === 'problem')
    return (
      <p className="text-sm text-red-700 dark:text-red-300" role="alert">
        {ideasProblem(t, quote.problem)}
      </p>
    );
  const data = quote.data;
  if (!data.available) {
    const reason = data.unavailable_reason ?? '';
    if (reason === 'nothing_to_check') return null;
    return <ChecksUnavailable reason={reason} />;
  }
  /** A lost check of an ad the button counts, and no newer one on the page. */
  const unseen = () =>
    data.asset_version_ids.some((id) => {
      const lost = paid.lostChecks.get(id);
      const ad = detail.ads.find((item) => item.asset_version_id === id);
      return lost !== undefined && lost.after === (ad?.check?.id ?? null);
    });
  /** Whether what the button said still holds; when it does not, says so. */
  async function holds(): Promise<boolean> {
    await commands.refresh();
    const now = await quote.readNow();
    if (!now) setProblem(null);
    // A refused read takes the button's place, as any other does.
    if (now?.kind !== 'ok') return false;
    const { available, quote_hash: hash } = now.data;
    if (hash === data.quote_hash) return available;
    // A quote holds the newest check of its ads: under another one, the lost
    // start of them all was taken, or never will be.
    paid.settle(CHECKS);
    setChanged(available ? hash : null);
    return false;
  }
  async function start() {
    setBusy(true);
    setProblem(undefined);
    setChanged(null);
    try {
      if (env.passIsCheckEnabled && unseen() && !(await holds())) return;
      const outcome = await commands.startChecks(data.quote_hash);
      if (outcome.kind === 'refused') {
        const other = outcome.problem.code === 'checks_quote_changed';
        const now =
          other && env.passIsCheckEnabled ? await quote.readNow() : null;
        // Said of the quote the button shows now, and gone with it (#383).
        // One that cannot be started gives its reason instead of the button.
        if (now?.kind === 'ok')
          setChanged(now.data.available ? now.data.quote_hash : null);
        else {
          setProblem(outcome.problem);
          // Nothing came: once more, for the refusal speaks of a new number.
          if (other && !now) await quote.refresh();
        }
      } else if (outcome.kind === 'uncertain') setProblem(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <button
        type="button"
        className={primary ? PRIMARY : BUTTON}
        disabled={busy}
        onClick={() => void start()}
      >
        {t('checks-start', {
          count: data.quantity,
          cost: costLabel(i18n.language, data.maximum_cost),
        })}
      </button>
      {changed === data.quote_hash && (
        <p className="text-sm text-red-700 dark:text-red-300" role="alert">
          {t('ideas-refusal-checks_quote_changed')}
        </p>
      )}
      {problem !== undefined && <ProblemNote problem={problem} />}
    </div>
  );
}
