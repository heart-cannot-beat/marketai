import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { PRIMARY } from '@/components/ideas/PaidImageAction';
import {
  useLadderMake,
  type LadderMake as Make,
  type MakeStage,
} from '@/hooks/tests/useLadderMake';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import env from '@/lib/env';
import {
  errorCodeMessage,
  errorMessage,
  hasErrorMessage,
} from '@/lib/i18n/domain-errors';
import type { RefusedAd } from '@/lib/ideas/check-sheet';
import { costLabel } from '@/lib/ideas/first-batch-view';
import {
  ideasProblem,
  QUOTE_REASON_COPY,
  quoteReason,
} from '@/lib/ideas/ideas-problems';
import {
  carriedOver,
  LADDER_ELEMENTS,
  workOf,
  type GenerationQuote,
  type LadderElement,
} from '@/lib/tests/ladder-next';
import { AdsNotExportable, type LeftOutPlace } from './LadderLeftOut';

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
 * A paid button's words: what its click does and the most it costs, both
 * from the one quote it was read from (test ladder design §5.5-§5.7). Count
 * 0 is what is left (missing pictures, else the checks); more is drafting.
 */
function useButtonText(
  kind: 'expressions' | 'elements',
  element: LadderElement | null,
  claimName: string | null
) {
  const { t, i18n } = useTranslation('tests');
  return (count: number, quote: GenerationQuote): string => {
    const cost = costLabel(i18n.language, quote.maximum_cost);
    if (count === 0) {
      const images = workOf(quote)?.images ?? 0;
      return images > 0
        ? t('ladder-make-missing', { count: images, cost })
        : t('ladder-make-checks', { cost });
    }
    if (kind === 'elements')
      return t('ladder-make-elements', {
        element: element ? t(`ladder-element-in-sentence-${element}`) : '',
        cost,
      });
    return t('ladder-make-expressions', {
      claim: claimName ?? '',
      count: quote.count,
      cost,
    });
  };
}

/**
 * While passing is checking, a code without a sentence is never shown (#383):
 * the ones of the paid quotes read as on the ideas page, any other as the
 * general one. Null when its shared copy does.
 */
function ownText(
  t: ReturnType<typeof useTranslation>['t'],
  code: string | null | undefined
): string | null {
  if (!env.passIsCheckEnabled || !code) return null;
  if (QUOTE_REASON_COPY[code]) return quoteReason(t, code);
  return hasErrorMessage(t, code) ? null : errorCodeMessage(t, null);
}

/** Why a pass stopped. */
function stopText(
  t: ReturnType<typeof useTranslation>['t'],
  problem: ProblemDetails
): string {
  // The shared sentence speaks of downloading and of new images; which ads
  // they are, and what to do, is said by the quotes, read again by then.
  if (problem.code === 'ads_not_exportable')
    return t('ladder-make-stopped-ads_not_exportable');
  if (env.passIsCheckEnabled) {
    if (problem.code === 'nothing_to_check')
      return t('ladder-make-nothing-to-check');
    // The shared sentence speaks of a configuration to refresh.
    if (problem.code === 'planner_unavailable') return ideasProblem(t, problem);
  }
  return ownText(t, problem.code) ?? errorMessage(t, problem);
}

/** Why a quote cannot be used, in the card's words. */
function reasonText(
  t: ReturnType<typeof useTranslation>['t'],
  reason: string | null | undefined,
  imageProvider: string
): string {
  if (reason === 'openai_key_required')
    return t('ladder-make-openai_key_required');
  // The pictures follow whoever made the product's first batch (#366).
  if (reason === 'image_key_required')
    return t('ladder-make-image_key_required', {
      provider: t([
        `ladder-image-supplier-${imageProvider}`,
        'ladder-image-supplier-fallback',
      ]),
    });
  // Only the elements quote gives it (#334): no service refuses with it.
  if (reason === 'original_pictures_too_many')
    return t('ladder-make-original_pictures_too_many');
  return ownText(t, reason) ?? errorCodeMessage(t, reason);
}

/**
 * Makes the next round's pictures in one click (test ladder design
 * §5.5-§5.7): for elements it first asks which one to change. What the count
 * 0 quote has left comes first ("make the missing ads", or "check the new
 * ads"), then the drafting button (for ways of telling after how many new
 * ones); each carries the most its own click costs. While a pass runs only
 * the clicked button (as it read at the click) and the step are shown; after
 * it, the way to review the new ads.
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
  const { quote, known, clicked, stage } = make;
  const running = RUNNING.has(stage);
  const needsElement = kind === 'elements' && element === null;
  const text = useButtonText(kind, element, make.claimName);

  const existing = known?.ways_of_telling.length ?? 0;
  // While a pass runs the question stays (locked) only for a drafting pass.
  const showCount =
    kind === 'expressions' &&
    (running ? (clicked?.count ?? 0) > 0 : quote.kind === 'ok');

  const countQuestion = showCount && (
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
  );
  const elementsNote = (data: GenerationQuote) =>
    kind === 'elements' &&
    element && (
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {t('ladder-make-elements-note', {
          count: data.base_asset_version_ids?.length ?? 0,
          element: t(`ladder-element-in-sentence-${element}`),
        })}
      </p>
    );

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
      {!needsElement && running && (
        // The pass's own button, as it read at the click: its cost, locked.
        <>
          {countQuestion}
          {clicked && (
            <div className="space-y-2">
              <PaidButton
                label={text(clicked.count, clicked.quote)}
                disabled
                onClick={() => undefined}
              />
              {clicked.count > 0 && elementsNote(clicked.quote)}
            </div>
          )}
        </>
      )}
      {!needsElement && !running && (
        <Idle
          make={make}
          ladder={ladder}
          text={text}
          ideasHref={ideasHref}
          countQuestion={countQuestion}
          elementsNote={elementsNote}
        />
      )}
      {!needsElement && <Progress make={make} kind={kind} />}
    </div>
  );
}

/** A paid button: full width, thumb high. */
function PaidButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={classNames(PRIMARY, 'min-h-11 w-full')}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

const NO_ADS: readonly RefusedAd[] = [];
const ofOriginals = (quote: GenerationQuote) =>
  quote.unavailable_reason === 'ads_not_exportable';

/**
 * No pass runs: what is left first, the review of the new ads, the drafting
 * button, and why a quote cannot be used. A button whose quote is
 * unavailable is not shown, only its reason (never "at most $0.00").
 */
function Idle({
  make,
  ladder,
  text,
  ideasHref,
  countQuestion,
  elementsNote,
}: {
  make: Make;
  ladder: MarketingLadder;
  text: (count: number, quote: GenerationQuote) => string;
  ideasHref: string;
  countQuestion: ReactNode;
  elementsNote: (data: GenerationQuote) => ReactNode;
}) {
  const { t } = useTranslation('tests');
  const {
    zero: zeroState,
    quote: quoteState,
    known,
    work,
    newPictures,
    ready,
  } = make;

  const loading =
    quoteState.kind === 'loading' || (zeroState.kind === 'loading' && !known);
  // One sentence per problem; "Retry" asks both quotes again.
  const problems: ProblemDetails[] = [];
  for (const state of [zeroState, quoteState])
    if (
      state.kind === 'problem' &&
      !problems.some((seen) => seen.code === state.problem.code)
    )
      problems.push(state.problem);

  const leftButton = known && work && known.available;
  const more = quoteState.kind === 'ok' ? quoteState.data : null;
  const unusable = [known && work ? known : null, more].filter(
    (quote): quote is GenerationQuote => quote !== null && !quote.available
  );
  // Only the elements quote gives it (#398): the original's pictures, which
  // the round carries as they are. They are named, as its start names them.
  const heldBack = unusable.filter(ofOriginals).pop();
  // Each reason once: both quotes often give the same one.
  const reasons = Array.from(
    new Set(
      unusable
        .filter((quote) => !ofOriginals(quote))
        .map((quote) =>
          reasonText(t, quote.unavailable_reason, quote.image_provider)
        )
    )
  );
  const answered = [zeroState, quoteState].every(
    (state) => 'current' in state && state.current
  );
  const askAgain = () => {
    void zeroState.refresh();
    void quoteState.refresh();
  };
  const leftOut: LeftOutPlace | undefined = env.passIsCheckEnabled
    ? {
        projectId: ladder.source_project_id,
        productId: ladder.product_id,
        ideasHref,
        carried: carriedOver('elements', null),
        onChanged: answered ? askAgain : undefined,
      }
    : undefined;

  return (
    <>
      {loading && (
        <p className="flex items-center gap-2 text-sm" role="status">
          <span
            className="loading loading-spinner loading-sm"
            aria-hidden="true"
          />
          {t('take-quote-loading')}
        </p>
      )}
      {problems.length > 0 && (
        <div className="space-y-2">
          {problems.map((problem) => (
            <p
              key={problem.code ?? ''}
              className="text-sm text-red-700 dark:text-red-300"
              role="alert"
            >
              {errorMessage(t, problem)}
            </p>
          ))}
          <button
            type="button"
            className="btn btn-sm min-h-11"
            onClick={askAgain}
          >
            {t('take-retry')}
          </button>
        </div>
      )}
      {leftButton && (
        <PaidButton
          label={text(0, known)}
          disabled={
            !ready ||
            zeroState.kind !== 'ok' ||
            !zeroState.current ||
            zeroState.data !== known
          }
          onClick={() => void make.run(0)}
        />
      )}
      {newPictures && (
        <div className="space-y-3">
          {!work && <p className="text-sm">{t('ladder-make-done')}</p>}
          <GuardedLink
            href={ideasHref}
            className="flex min-h-11 items-center justify-center text-sm font-medium underline"
          >
            {t('ladder-make-review')}
          </GuardedLink>
        </div>
      )}
      {countQuestion}
      {more && more.available && (
        <div className="space-y-2">
          <PaidButton
            label={text(more.count, more)}
            disabled={!ready || quoteState.kind !== 'ok' || !quoteState.current}
            onClick={() => void make.run(more.count)}
          />
          {elementsNote(more)}
        </div>
      )}
      {reasons.map((reason) => (
        <p key={reason} className="text-sm text-red-700 dark:text-red-300">
          {reason}
        </p>
      ))}
      {heldBack && (
        <AdsNotExportable
          ads={heldBack.not_exportable ?? NO_ADS}
          checkHref={`${ideasHref}?check=1`}
          leftOut={leftOut}
        />
      )}
    </>
  );
}

/** What the pass is doing now, or why it stopped. */
function Progress({
  make,
  kind,
}: {
  make: Make;
  kind: 'expressions' | 'elements';
}) {
  const { t } = useTranslation('tests');
  const { stage } = make;
  let status: string | null = null;
  if (stage === 'drafting') status = t(`ladder-make-drafting-${kind}`);
  else if (stage === 'making' && make.made.total > 0)
    status = t('ladder-make-making', {
      done: make.made.done,
      total: make.made.total,
    });
  else if (stage === 'preparing' || stage === 'making')
    status = t('ladder-make-preparing');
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
        {stopText(t, make.problem)}
      </p>
    );
  return null;
}
