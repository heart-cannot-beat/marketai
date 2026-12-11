import { useId, useState } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { PRIMARY } from '@/components/ideas/PaidImageAction';
import { useLadderMake, type MakeStage } from '@/hooks/tests/useLadderMake';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import { errorCodeMessage, errorMessage } from '@/lib/i18n/domain-errors';
import { costLabel } from '@/lib/ideas/first-batch-view';
import {
  LADDER_ELEMENTS,
  type GenerationQuote,
  type LadderElement,
  type MakeMode,
} from '@/lib/tests/ladder-next';

const COUNTS = [1, 2, 3];
const RUNNING = new Set<MakeStage>([
  'drafting',
  'preparing',
  'making',
  'waiting',
  'checking',
]);

/** One radio of a group, as wide as a thumb. */
function Choice({
  name,
  label,
  checked,
  disabled,
  onChange,
}: {
  name: string;
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <label
      className={classNames(
        'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-base',
        checked
          ? 'border-gray-900 dark:border-gray-100'
          : 'border-gray-200 dark:border-gray-700',
        disabled && 'cursor-not-allowed opacity-60'
      )}
    >
      <input
        type="radio"
        name={name}
        className="radio"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <span>{label}</span>
    </label>
  );
}

/**
 * The button's words: what one click does, from the quote the button shows
 * (test ladder design §5.5-§5.7). Nothing is made when the quote says there
 * is nothing left to make.
 */
function useButtonText(
  mode: MakeMode | null,
  kind: 'expressions' | 'elements',
  element: LadderElement | null,
  count: number,
  claimName: string | null,
  quote: GenerationQuote
): string {
  const { t, i18n } = useTranslation('tests');
  const cost = costLabel(i18n.language, quote.maximum_cost);
  if (mode === 'resume') {
    const images = quote.steps.find((step) => step.step === 'images');
    if (images && images.quantity > 0)
      return t('ladder-make-missing', { count: images.quantity, cost });
    return t('ladder-make-checks', { cost });
  }
  if (kind === 'elements')
    return t('ladder-make-elements', {
      element: element ? t(`ladder-element-in-sentence-${element}`) : '',
      cost,
    });
  return t('ladder-make-expressions', {
    claim: claimName ?? '',
    count,
    cost,
  });
}

/**
 * Makes the next round's pictures in one click (test ladder design
 * §5.5-§5.7): for elements it first asks which one to change, for ways of
 * telling how many new ones; then the button with its most-it-costs, the
 * steps of the pass as they run, and the way to review the new ads.
 */
export function LadderMake({
  ladder,
  kind,
  element,
  onElement,
  ideasHref,
}: {
  ladder: MarketingLadder;
  kind: 'expressions' | 'elements';
  element: LadderElement | null;
  onElement: (element: LadderElement) => void;
  ideasHref: string;
}) {
  const { t } = useTranslation('tests');
  const id = useId();
  const [asked, setAsked] = useState(2);
  const count = kind === 'expressions' ? asked : 2;
  const make = useLadderMake(ladder, kind, element, count);
  const { quote, mode, stage } = make;
  const running = RUNNING.has(stage);
  const done = stage === 'done' || mode === 'done';
  const needsElement = kind === 'elements' && element === null;

  const existing =
    make.zero.kind === 'ok' ? make.zero.data.ways_of_telling.length : 0;
  const showCount = kind === 'expressions' && mode === 'fresh';

  return (
    <div className="space-y-4" data-testid="ladder-make">
      {kind === 'elements' && (
        <fieldset
          role="radiogroup"
          aria-labelledby={`${id}-element`}
          className="space-y-2"
        >
          <legend id={`${id}-element`} className="text-base font-semibold">
            {t('ladder-element-question')}
          </legend>
          <div className="flex flex-wrap gap-2">
            {LADDER_ELEMENTS.map((option) => (
              <Choice
                key={option}
                name={`${id}-element`}
                label={t(`ladder-element-${option}`)}
                checked={element === option}
                disabled={running}
                onChange={() => onElement(option)}
              />
            ))}
          </div>
        </fieldset>
      )}
      {showCount && (
        <fieldset
          role="radiogroup"
          aria-labelledby={`${id}-count`}
          className="space-y-2"
        >
          <legend id={`${id}-count`} className="text-base font-semibold">
            {t('ladder-make-count-question')}
          </legend>
          <div className="flex flex-wrap gap-2">
            {COUNTS.map((option) => (
              <Choice
                key={option}
                name={`${id}-count`}
                label={String(option)}
                checked={asked === option}
                disabled={running}
                onChange={() => setAsked(option)}
              />
            ))}
          </div>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {t('ladder-make-ways-total', {
              existing,
              ordinal: ladder.rounds.length + 1,
              total: existing + asked,
            })}
          </p>
        </fieldset>
      )}
      {!needsElement && quote.kind === 'loading' && (
        <p className="flex items-center gap-2 text-sm" role="status">
          <span
            className="loading loading-spinner loading-sm"
            aria-hidden="true"
          />
          {t('take-quote-loading')}
        </p>
      )}
      {!needsElement && quote.kind === 'problem' && (
        <div className="space-y-2">
          <p className="text-sm text-red-700 dark:text-red-300" role="alert">
            {errorMessage(t, quote.problem)}
          </p>
          <button
            type="button"
            className="btn btn-sm min-h-11"
            onClick={() => void quote.refresh()}
          >
            {t('take-retry')}
          </button>
        </div>
      )}
      {!needsElement && quote.kind === 'ok' && done && (
        <div className="space-y-3">
          <p className="text-sm">{t('ladder-make-done')}</p>
          <GuardedLink
            href={ideasHref}
            className="flex min-h-11 items-center justify-center text-sm font-medium underline"
          >
            {t('ladder-make-review')}
          </GuardedLink>
        </div>
      )}
      {!needsElement && quote.kind === 'ok' && !done && (
        <Action
          make={make}
          kind={kind}
          element={element}
          count={count}
          running={running}
          quote={quote.data}
          current={quote.current}
        />
      )}
      {!needsElement && <Progress make={make} kind={kind} />}
    </div>
  );
}

/** The one button, with why it can't be pressed and what an elements pass starts from. */
function Action({
  make,
  kind,
  element,
  count,
  running,
  quote,
  current,
}: {
  make: ReturnType<typeof useLadderMake>;
  kind: 'expressions' | 'elements';
  element: LadderElement | null;
  count: number;
  running: boolean;
  quote: GenerationQuote;
  current: boolean;
}) {
  const { t } = useTranslation('tests');
  const text = useButtonText(
    make.mode ?? 'fresh',
    kind,
    element,
    count,
    make.claimName,
    quote
  );
  const usable = quote.available && current && make.mode !== null;
  const reason = quote.unavailable_reason;
  return (
    <div className="space-y-2">
      <button
        type="button"
        className={classNames(PRIMARY, 'min-h-11 w-full')}
        disabled={running || !usable}
        onClick={() => void make.run()}
      >
        {text}
      </button>
      {kind === 'elements' && make.mode === 'fresh' && element && (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t('ladder-make-elements-note', {
            count: quote.base_asset_version_ids?.length ?? 0,
            element: t(`ladder-element-in-sentence-${element}`),
          })}
        </p>
      )}
      {!quote.available && (
        <p className="text-sm text-red-700 dark:text-red-300">
          {reason === 'openai_key_required'
            ? t('ladder-make-openai_key_required')
            : errorCodeMessage(t, reason)}
        </p>
      )}
    </div>
  );
}

/** What the pass is doing now, or why it stopped. */
function Progress({
  make,
  kind,
}: {
  make: ReturnType<typeof useLadderMake>;
  kind: 'expressions' | 'elements';
}) {
  const { t } = useTranslation('tests');
  const { stage } = make;
  let status: string | null = null;
  if (stage === 'drafting') status = t(`ladder-make-drafting-${kind}`);
  else if (stage === 'preparing' || stage === 'making')
    status = t('ladder-make-making', {
      done: make.made.done,
      total: make.made.total,
    });
  else if (stage === 'waiting') status = t('ladder-make-waiting');
  else if (stage === 'checking') status = t('ladder-make-checking');
  else if (stage === 'stopped' && !make.uncertain && make.missing > 0)
    status = t('ladder-make-still-missing', { count: make.missing });
  if (status)
    return (
      <p className="text-sm" role="status">
        {status}
      </p>
    );
  if (stage === 'stopped' && make.uncertain)
    return (
      <p className="text-sm text-red-700 dark:text-red-300" role="alert">
        {t('run-no-answer')}
      </p>
    );
  if (stage === 'stopped' && make.problem)
    return (
      <p className="text-sm text-red-700 dark:text-red-300" role="alert">
        {errorMessage(t, make.problem)}
      </p>
    );
  return null;
}
