import { useId, useState } from 'react';
import { useTranslation } from 'next-i18next';
import { useRouter } from 'next/router';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import type { TestInProgress } from '@/hooks/tests/useTestInProgress';
import type { MarketingLadder } from '@/hooks/tests/useLadder';
import env from '@/lib/env';
import {
  addBackCandidates,
  LADDER_ELEMENTS,
  type LadderElement,
  type NextKind,
} from '@/lib/tests/ladder-next';
import { LadderMake } from './LadderMake';
import { LadderRoundStart } from './LadderRoundStart';

/** The element the address names, or none for a value that is not an element. */
function elementOf(value: string | string[] | undefined): LadderElement | null {
  return typeof value === 'string' &&
    (LADDER_ELEMENTS as string[]).includes(value)
    ? (value as LadderElement)
    : null;
}

/**
 * What an open next-step card holds (test ladder design §5.5-§5.11, F4.5):
 * for the two picture steps the pictures card and then "Start round N"; for
 * the top two again their names and "Start round N"; for new claims the
 * explanation, the way to the ad ideas page and the claims of the last round
 * that can be added back. The element a round of elements changes is the
 * address's `element`, so a refresh keeps it.
 */
export function LadderNextRound({
  ladder,
  step,
  run,
  takeHref,
  ideasHref,
}: {
  ladder: MarketingLadder;
  step: NextKind;
  run: TestInProgress;
  takeHref: string;
  ideasHref: string;
}) {
  const router = useRouter();
  const element = step === 'elements' ? elementOf(router.query.element) : null;

  function setElementInUrl(chosen: LadderElement) {
    void router.replace(
      {
        pathname: router.pathname,
        query: { ...router.query, element: chosen },
      },
      undefined,
      { shallow: true }
    );
  }

  const start = (claimIds?: string[]) => (
    <LadderRoundStart
      ladder={ladder}
      kind={step}
      element={element}
      claimIds={claimIds}
      run={run}
      takeHref={takeHref}
      ideasHref={ideasHref}
    />
  );

  return (
    <div className="space-y-4 pt-2" data-testid={`ladder-next-round-${step}`}>
      {(step === 'expressions' || step === 'elements') && (
        <>
          <LadderMake
            ladder={ladder}
            kind={step}
            element={element}
            onElement={setElementInUrl}
            ideasHref={ideasHref}
          />
          {start()}
        </>
      )}
      {step === 'rerun_top_two' && (
        <>
          <RerunBody ladder={ladder} />
          {start()}
        </>
      )}
      {step === 'new_claims' && (
        <NewClaims ladder={ladder} ideasHref={ideasHref} start={start} />
      )}
    </div>
  );
}

function RerunBody({ ladder }: { ladder: MarketingLadder }) {
  const { t } = useTranslation('tests');
  const { t: tc } = useTranslation('common');
  const latest = ladder.rounds[ladder.rounds.length - 1];
  const names = latest.groups
    .filter((group) => latest.top_two.includes(group.id))
    .map((group) => group.label)
    .join(tc('list-comma'));
  return (
    <p className="break-words">{t('ladder-round-rerun-body', { names })}</p>
  );
}

function NewClaims({
  ladder,
  ideasHref,
  start,
}: {
  ladder: MarketingLadder;
  ideasHref: string;
  start: (claimIds?: string[]) => JSX.Element;
}) {
  const { t } = useTranslation('tests');
  const id = useId();
  const latest = ladder.rounds[ladder.rounds.length - 1];
  const ideas = useIdeasProject(
    ladder.source_project_id,
    env.passIsCheckEnabled
  );
  const [checked, setChecked] = useState<string[]>([]);

  // While the ideas are loading or unreadable nothing can be added back.
  const combinations = ideas.detail?.ideas?.combinations;
  const angleOf = new Map(
    (combinations ?? []).map((item) => [item.id, item.angle_id])
  );
  const candidates = combinations
    ? addBackCandidates(latest, (combinationId) => angleOf.get(combinationId))
    : [];
  // Only claims still offered count, in the order they were ticked.
  const claimIds = checked.filter((angleId) =>
    candidates.some((item) => item.angleId === angleId)
  );

  return (
    <>
      <p className="break-words">{t('ladder-round-new-claims-body')}</p>
      <GuardedLink
        href={ideasHref}
        className="btn btn-sm min-h-11 bg-white text-gray-900 hover:bg-gray-100"
        data-testid="ladder-new-claims-link"
      >
        {t('ladder-round-new-claims-link')}
      </GuardedLink>
      {candidates.length > 0 && (
        <fieldset className="space-y-2" aria-labelledby={`${id}-add-back`}>
          <legend id={`${id}-add-back`} className="text-sm font-semibold">
            {t('ladder-round-add-back')}
          </legend>
          {candidates.map((item) => (
            <label
              key={item.angleId}
              className="flex min-h-11 items-center gap-3 break-words"
            >
              <input
                type="checkbox"
                className="checkbox"
                checked={claimIds.includes(item.angleId)}
                onChange={(event) =>
                  setChecked((now) =>
                    event.target.checked
                      ? [...now, item.angleId]
                      : now.filter((angleId) => angleId !== item.angleId)
                  )
                }
              />
              <span>{item.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      {start(claimIds)}
    </>
  );
}
