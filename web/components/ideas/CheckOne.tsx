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
  | { kind: 'dearer' }
  /** The Workspace cannot check now. */
  | { kind: 'unavailable'; reason: string }
  /** This ad cannot be checked as it was made. */
  | { kind: 'skipped'; code: string }
  /** `null`: no answer arrived. */
  | { kind: 'problem'; problem: ProblemDetails | null };

/**
 * "Check · up to $X" on one ad's card (design 2026-12-18 §5.8, #382), for an
 * image nobody confirmed the check of, or whose check did not finish. The
 * number is the review's, the same for every real image, so a page of cards
 * asks for no quote; a click asks for this ad's, and starts the check when it
 * is not more than the button said. When it is, the button says the new
 * number and waits for another click.
 */
export function CheckOne({
  one,
  again,
  price,
  commands,
  onNothingToCheck,
}: CheckOffer) {
  const { t, i18n } = useTranslation('ideas');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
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
      else await onNothingToCheck();
      return null;
    }
    if (!quote.available) {
      setSaid({ kind: 'unavailable', reason: quote.unavailable_reason ?? '' });
      return null;
    }
    return quote;
  }

  function show(quote: ChecksQuote) {
    setQuoted({ over: price.maximum_cost, cost: quote.maximum_cost });
    setSaid({ kind: 'dearer' });
  }

  async function start() {
    setBusy(true);
    setSaid(null);
    try {
      const quote = await ask();
      if (!quote) return;
      // Against what the button says, which is whole cents.
      if (costCents(quote.maximum_cost) > costCents(cost)) return show(quote);
      const outcome = await commands.startChecks(quote.quote_hash, one);
      if (outcome.kind === 'uncertain')
        setSaid({ kind: 'problem', problem: null });
      else if (outcome.kind === 'refused') {
        if (outcome.problem.code !== 'checks_quote_changed')
          return setSaid({ kind: 'problem', problem: outcome.problem });
        const now = await ask();
        if (now) show(now);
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
        disabled={busy}
        onClick={() => void start()}
      >
        {t(again ? 'check-again' : 'check-one', {
          cost: costLabel(i18n.language, cost),
        })}
      </button>
      {said?.kind === 'dearer' && (
        <p className="text-sm" role="alert">
          {t('ideas-refusal-checks_quote_changed')}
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
