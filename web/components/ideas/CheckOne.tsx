import { useState } from 'react';
import { useTranslation } from 'next-i18next';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { costCents, costLabel } from '@/lib/ideas/first-batch-view';
import { quoteReason } from '@/lib/ideas/ideas-problems';
import type { ChecksQuote } from '@/hooks/ideas/useIdeasCommands';
import type { CheckOffer } from '@/hooks/ideas/usePassIsCheck';
import { ChecksUnavailable } from './ChecksButton';
import { BUTTON } from './PaidImageAction';
import { ProblemNote } from './ProblemNote';

/** What the last click came to, when it did not start the check. */
type Said =
  /** The button has a new number: the next click confirms that one. */
  | { kind: 'repriced' }
  /** The ad is not as it was quoted, at the same number. */
  | { kind: 'changed' }
  /** The Workspace cannot check now. */
  | { kind: 'unavailable'; reason: string }
  /** This ad cannot be checked as it was made. */
  | { kind: 'skipped'; code: string }
  /** `null`: no answer arrived; asking again does not do it twice. */
  | { kind: 'problem'; problem: ProblemDetails | null };

/**
 * "Check · up to $X" on one ad's card (design 2026-12-18 §5.8, #382), for an
 * image nobody confirmed the check of, or whose check did not finish. The
 * number is the review's, the same for every real image, so a page of cards
 * asks for no quote; a click asks for this ad's, and starts the check when it
 * is not more than the button said. When it is, the button says the new
 * number and waits for another click.
 *
 * A start whose answer is lost, of this ad alone or of all of them, may have
 * gone through, and its check may even have failed since. What there is now is
 * read before the button can be pressed again, and only that same start is
 * sent again without saying more: under another quote it would be a second
 * check, paid again. A refusal does not settle it, for the first start may
 * still be worked on; nor does leaving the card (`lostChecks`).
 *
 * An image the user confirmed a cost for with its check in it (#383) can still
 * be here, when that check could not start: the card says that nothing was
 * charged for it, as long as that is certain.
 */
export function CheckOne({
  one,
  again,
  uncharged,
  last,
  price,
  commands,
  lostChecks,
  readNow,
  onPress,
}: CheckOffer & {
  /** The button was pressed; it may be gone by the time that is answered. */
  onPress?: () => void;
}) {
  const { t, i18n } = useTranslation('ideas');
  const [busy, setBusy] = useState(false);
  // `after`: the newest check the ad had then. Once there is another, the card
  // speaks of that one, and what was said here is over.
  const [answer, setAnswer] = useState<{
    said: Said;
    after: string | null;
  } | null>(null);
  const said = answer?.after === last ? answer.said : null;
  const setSaid = (what: Said) => setAnswer({ said: what, after: last });
  // A number a quote gave, in place of the price it was asked over.
  const [quoted, setQuoted] = useState<{ over: string; cost: string }>();
  if (!price.available)
    return <ChecksUnavailable reason={price.unavailable_reason ?? ''} />;
  const cost =
    quoted?.over === price.maximum_cost ? quoted.cost : price.maximum_cost;

  /** This ad's quote; without one to start on, says why. */
  async function ask(): Promise<ChecksQuote | null> {
    const answer = await commands.quoteCheck(one);
    if (answer.kind !== 'done') {
      setSaid({
        kind: 'problem',
        problem: answer.kind === 'refused' ? answer.problem : null,
      });
      return null;
    }
    const quote = answer.data;
    if (quote.quantity === 0) {
      const skipped = quote.skipped.find(
        (item) => item.asset_version_id === one.assetVersionId
      );
      if (skipped) setSaid({ kind: 'skipped', code: skipped.code });
      else await readNow();
      return null;
    }
    if (!quote.available) {
      setSaid({ kind: 'unavailable', reason: quote.unavailable_reason ?? '' });
      return null;
    }
    return quote;
  }

  /** Another quote than the one the click confirmed: the next click may. */
  async function show(quote: ChecksQuote) {
    const repriced = costCents(quote.maximum_cost) !== costCents(cost);
    // At the same number it is the ad that changed: the card is read again,
    // as it is to see what became of a lost start.
    const sent = lostChecks.get(one.assetVersionId);
    if (sent || !repriced) await readNow();
    // The lost start may still be worked on after this read, and its check
    // fail before the next click: that one goes by the quote shown now.
    if (sent)
      lostChecks.set(one.assetVersionId, {
        hash: quote.quote_hash,
        after: last,
        withOthers: false,
      });
    setQuoted({ over: price.maximum_cost, cost: quote.maximum_cost });
    if (repriced) setSaid({ kind: 'repriced' });
    // A quote of all the ads is never this one's: that says nothing of the ad.
    else if (sent?.withOthers) setSaid({ kind: 'problem', problem: null });
    else setSaid({ kind: 'changed' });
  }

  async function start() {
    onPress?.();
    setBusy(true);
    setAnswer(null);
    try {
      const quote = await ask();
      if (!quote) return;
      const sent = lostChecks.get(one.assetVersionId);
      if (
        // Against what the button says, which is whole cents.
        costCents(quote.maximum_cost) > costCents(cost) ||
        (sent && sent.after === last && sent.hash !== quote.quote_hash)
      )
        return await show(quote);
      const outcome = await commands.startChecks(quote.quote_hash, one);
      if (outcome.kind === 'done') return;
      if (outcome.kind === 'uncertain') {
        await readNow();
        setSaid({ kind: 'problem', problem: null });
      } else if (outcome.problem.code === 'checks_quote_changed') {
        const now = await ask();
        if (now) await show(now);
      } else {
        if (sent) await readNow();
        setSaid({ kind: 'problem', problem: outcome.problem });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1">
      <button
        type="button"
        // A card is half a phone wide: the label takes two lines there.
        className={`${BUTTON} w-full py-2 text-center`}
        disabled={busy || commands.held}
        data-qc-check={one.assetVersionId}
        onClick={() => void start()}
      >
        {t(again ? 'check-again' : 'check-one', {
          cost: costLabel(i18n.language, cost),
        })}
      </button>
      {uncharged && !lostChecks.has(one.assetVersionId) && (
        <p className="text-xs text-gray-600 dark:text-gray-400">
          {t('check-one-not-charged')}
        </p>
      )}
      {(said?.kind === 'repriced' ||
        // "The latest version is shown" is not true while it was not read.
        (said?.kind === 'changed' && !commands.held)) && (
        <p className="text-sm" role="alert">
          {t(
            said.kind === 'repriced'
              ? 'ideas-refusal-checks_quote_changed'
              : 'review-changed'
          )}
        </p>
      )}
      {said?.kind === 'unavailable' && (
        <ChecksUnavailable reason={said.reason} />
      )}
      {said?.kind === 'skipped' && (
        <p className="text-sm text-red-700 dark:text-red-300" role="alert">
          {quoteReason(t, said.code)}
        </p>
      )}
      {said?.kind === 'problem' && <ProblemNote problem={said.problem} />}
    </div>
  );
}
