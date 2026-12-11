import { useRef, useState } from 'react';
import { useTranslation } from 'next-i18next';
import { useSWRConfig } from 'swr';
import { PRIMARY } from '@/components/ideas/PaidImageAction';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { ladderKey, type MarketingLadder } from '@/hooks/tests/useLadder';
import { useRaiseCap } from '@/hooks/tests/useLadderNext';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { errorMessage } from '@/lib/i18n/domain-errors';
import {
  capPrefill,
  roundFormProblems,
  type LadderCapData,
  type RoundQuote,
} from '@/lib/tests/ladder-next';
import { moneyLabel } from '@/lib/tests/take-to-test';
import { INPUT, MoneyInput, Question } from './TakeFormParts';

const MAX_ROUNDS = 20;
const NOTE_LENGTH = 1000;

const budgetProblem = (budget: string) => {
  const found = roundFormProblems({ budget, days: '7', claimIds: [] }).budget;
  return found === 'invalid' ? 'money' : found;
};
const roundsProblem = (rounds: string) => {
  const value = rounds.trim();
  if (!value) return 'required';
  return /^\d{1,2}$/.test(value) &&
    Number(value) >= 1 &&
    Number(value) <= MAX_ROUNDS
    ? undefined
    : 'rounds';
};

/**
 * "Raise the cap" (test ladder design §5.9-§5.11, F4.4): the whole test's
 * money and rounds, no cost. It opens when the next round does not fit what
 * is left; the numbers it starts with are the quote's, worked out once by
 * `capPrefill`. Once raised, the page reads the ladder again, so the quote
 * asks again by itself.
 */
export function LadderCap({
  ladder,
  quote,
  roundBudget,
  onRaised,
}: {
  ladder: MarketingLadder;
  quote: RoundQuote;
  /** This round's budget as typed, what the prefill adds to what is spent. */
  roundBudget: string;
  /** The cap was raised (the page may keep this card on screen). */
  onRaised?: () => void;
}) {
  const { t, i18n } = useTranslation('tests');
  const { current } = useWorkspace();
  const { mutate } = useSWRConfig();
  const { raise } = useRaiseCap(ladder.test_id);
  const [prefill] = useState(() =>
    capPrefill(
      quote.cap,
      quote.plan_error === 'small_round_budget_exceeds_media_budget'
        ? 'ladder_budget_short'
        : quote.unavailable_reason,
      roundBudget
    )
  );
  const [budget, setBudget] = useState(prefill.budget);
  const [rounds, setRounds] = useState(prefill.rounds);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const [raised, setRaised] = useState<LadderCapData | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null | undefined>(
    undefined
  );
  const valid = !budgetProblem(budget) && !roundsProblem(rounds);

  async function onRaise() {
    if (busy.current || !valid) return;
    busy.current = true;
    setWorking(true);
    setProblem(undefined);
    setRaised(null);
    try {
      const outcome = await raise({
        revision: ladder.revision,
        mediaBudget: budget.replace(/[,\s]/g, ''),
        maxRounds: Number(rounds.trim()),
        note,
      });
      if (outcome.kind === 'done') {
        setRaised(outcome.data);
        onRaised?.();
      } else if (outcome.kind === 'uncertain') setProblem(null);
      else {
        setProblem(outcome.problem);
        if (outcome.problem.code === 'stale_marketing_revision')
          await mutate(ladderKey(current.workspaceId, ladder.test_id));
      }
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  const edited = () => {
    setProblem(undefined);
    setRaised(null);
  };

  return (
    <section className="min-w-0 space-y-4" data-testid="ladder-cap">
      <h3 className="text-lg font-bold">{t('ladder-cap-title')}</h3>
      <Question
        label={t('ladder-cap-budget')}
        problem={touched ? budgetProblem(budget) : undefined}
      >
        {(id, described) => (
          <MoneyInput
            id={id}
            described={described}
            currency={ladder.currency}
            value={budget}
            invalid={touched && Boolean(budgetProblem(budget))}
            onChange={(value) => {
              setBudget(value);
              edited();
            }}
            onBlur={() => setTouched(true)}
          />
        )}
      </Question>
      <Question
        label={t('ladder-cap-rounds')}
        problem={roundsProblem(rounds) && touched ? 'rounds' : undefined}
      >
        {(id, described) => (
          <input
            id={id}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_ROUNDS}
            className={`${INPUT} max-w-[10rem]`}
            aria-describedby={described}
            value={rounds}
            onChange={(event) => {
              setRounds(event.target.value);
              edited();
            }}
            onBlur={() => setTouched(true)}
          />
        )}
      </Question>
      <Question label={t('ladder-cap-note')} help={t('ladder-cap-help')}>
        {(id, described) => (
          <textarea
            id={id}
            rows={2}
            maxLength={NOTE_LENGTH}
            className="textarea textarea-bordered w-full text-base dark:bg-gray-900"
            aria-describedby={described}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              edited();
            }}
          />
        )}
      </Question>
      <button
        type="button"
        className={`${PRIMARY} min-h-11 w-full sm:w-auto`}
        disabled={!valid || working}
        onClick={() => void onRaise()}
      >
        {t('ladder-cap-raise')}
      </button>
      {raised && (
        <p className="text-sm font-semibold" role="status">
          {t('ladder-cap-raised', {
            budget: moneyLabel(
              i18n.language,
              raised.media_budget,
              ladder.currency
            ),
            count: raised.max_small_rounds,
          })}
        </p>
      )}
      {problem === null && (
        <p className="text-sm" role="status">
          {t('run-no-answer')}
        </p>
      )}
      {problem && (
        <p className="text-sm text-red-700 dark:text-red-300" role="alert">
          {errorMessage(t, problem)}
        </p>
      )}
    </section>
  );
}
