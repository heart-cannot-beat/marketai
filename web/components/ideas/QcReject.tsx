import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'next-i18next';
import { removedFactsOf } from '@/lib/ideas/claim-edit';
import { fromUpload, placeOf, type IdeasDetail } from '@/lib/ideas/ideas-view';
import { QC_REASONS, redoNote, type QcReason } from '@/lib/ideas/qc';
import { qcProblemCopy } from '@/lib/ideas/qc-problem';
import type { IdeasCommands } from '@/hooks/ideas/useIdeasCommands';
import type { UseImageSettings } from '@/hooks/ideas/useImageSettings';
import type { QcBody } from '@/hooks/ideas/useIdeasQc';
import { usePaidImage } from '@/hooks/ideas/usePaidImage';
import { AdImage } from './AdCard';
import { UnreadNote } from './AdReview';
import { BUTTON, PaidImageAction } from './PaidImageAction';

const SENTENCE_LIMIT = 500;

const BACK_LABEL = {
  ideas: 'back-to-ideas',
  check: 'qc-reject-back-check',
  edit: 'qc-reject-back-edit',
} as const;

export interface QcRejectProps {
  projectId: string;
  detail: IdeasDetail;
  assetVersionId: string;
  commands: IdeasCommands;
  image: UseImageSettings;
  /** Records the mark (`useIdeasQc`); throws `QcFailed` when it is not saved. */
  record: (assetVersionId: string, body: QcBody) => Promise<void>;
  /** A mark of this ad is still on its way: a reject waits for it (#382). */
  busy?: boolean;
  /**
   * The ideas could not be read again, which holds the redo back
   * (`commands.held`): reads them now (#383).
   */
  readAgain?: () => void;
  /** Where the user came from, for the way back's label. */
  from?: 'ideas' | 'check' | 'edit';
  /** Back to where the user came from. */
  onClose: () => void;
}

/**
 * The reject screen (test ladder, design §5.2): the picture, why it is being
 * rejected (at least one reason; Other needs a sentence), and either "reject
 * only" or "reject and redo". Redo asks the price first and records the
 * reject only when the user confirms it, before the paid run is submitted.
 */
export function QcReject({
  detail,
  assetVersionId,
  commands,
  image,
  record,
  busy = false,
  readAgain,
  from = 'ideas',
  onClose,
}: QcRejectProps) {
  const { t } = useTranslation('ideas');
  const sentenceId = useId();
  const hintId = useId();
  const [chosen, setChosen] = useState<readonly QcReason[]>([]);
  const [sentence, setSentence] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const ad = detail.ads.find(
    (item) => item.asset_version_id === assetVersionId
  );
  const reasons = useMemo(
    () => QC_REASONS.filter((reason) => chosen.includes(reason)),
    [chosen]
  );
  const note = sentence.trim();
  const needsSentence = reasons.includes('other') && !note;
  const ready = reasons.length > 0 && !needsSentence;
  const settings = image.settings;
  const uploaded = !!ad && fromUpload(detail, ad);
  const changed =
    !!ad &&
    (removedFactsOf(detail, ad.angle_id).length > 0 ||
      (ad.reasons ?? []).some((reason) => reason.code === 'ideas_changed'));
  const canRedo = !!ad && !!settings && !uploaded && !changed;
  // Why it cannot be redone; nothing while the image settings still load
  // (they would flash a reason that is not true yet).
  const cantRedo = image.loading
    ? null
    : uploaded
      ? 'qc-reject-cant-redo-upload'
      : !settings
        ? 'qc-reject-cant-redo-settings'
        : 'qc-reject-cant-redo-changed';

  /** Records the reject; false (with the problem shown) when it was not saved. */
  const reject = async (): Promise<boolean> => {
    setProblem(null);
    try {
      await record(assetVersionId, { decision: 'rejected', reasons, note });
      return true;
    } catch (error) {
      setProblem(qcProblemCopy(t, error));
      return false;
    }
  };
  // Once the redo has started there is nothing left to do here (#377): back
  // to where the user came from, where the new image shows as being made.
  const paid = usePaidImage(commands, onClose, reject);

  const change = (apply: () => void) => {
    apply();
    setProblem(null);
    // The quote was for other words: ask again.
    if (paid.phase.kind === 'quoted') paid.cancel();
  };

  const rejectOnly = async () => {
    setSaving(true);
    try {
      if (await reject()) onClose();
    } finally {
      setSaving(false);
    }
  };

  const label = ad
    ? (placeOf(detail, ad).headline ?? t('ideas-ad-image'))
    : t('ideas-ad-image');
  const redoing =
    paid.phase.kind === 'submitting' || paid.phase.kind === 'started';
  // The redo's note is made from the reasons and the sentence: they stay
  // as they were quoted while the quote is being fetched.
  const quoting = paid.phase.kind === 'quoting';

  return (
    <div className="mx-auto max-w-xl space-y-5" data-testid="qc-reject">
      <button
        type="button"
        className="inline-flex min-h-11 items-center gap-1 text-sm font-medium underline"
        onClick={onClose}
      >
        {t(BACK_LABEL[from])}
      </button>
      <h1 className="text-2xl font-bold sm:text-3xl">{t('qc-reject-title')}</h1>
      {ad && (
        <div className="max-w-xs">
          <AdImage versionId={ad.asset_version_id} alt={label} />
        </div>
      )}
      {!ad ? (
        <p className="text-sm" role="alert">
          {t('edit-gone')}
        </p>
      ) : (
        <>
          <fieldset
            className="space-y-2"
            disabled={redoing || saving || quoting}
          >
            <legend className="text-base font-semibold">
              {t('qc-reject-reasons')}
            </legend>
            {QC_REASONS.map((reason) => (
              <label
                key={reason}
                className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700"
              >
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0"
                  checked={chosen.includes(reason)}
                  onChange={(event) =>
                    change(() =>
                      setChosen((now) =>
                        event.target.checked
                          ? [...now, reason]
                          : now.filter((other) => other !== reason)
                      )
                    )
                  }
                />
                <span>{t(`qc-reason-${reason}`)}</span>
              </label>
            ))}
          </fieldset>

          <div className="space-y-1">
            <label htmlFor={sentenceId} className="text-sm font-semibold">
              {t('qc-reject-sentence')}
            </label>
            <textarea
              id={sentenceId}
              className="textarea textarea-bordered min-h-24 w-full"
              maxLength={SENTENCE_LIMIT}
              value={sentence}
              disabled={redoing || saving || quoting}
              aria-describedby={hintId}
              onChange={(event) =>
                change(() => setSentence(event.target.value))
              }
            />
            <p id={hintId} className="text-xs text-gray-600 dark:text-gray-400">
              {t('qc-reject-sentence-hint')}
            </p>
            {needsSentence && (
              <p className="text-sm text-amber-800 dark:text-amber-300">
                {t('qc-reject-other-needs')}
              </p>
            )}
          </div>

          <div className="space-y-3">
            {canRedo && readAgain && (
              <UnreadNote
                unread={{ line: 'review-reread-failed', readAgain }}
              />
            )}
            {canRedo && settings ? (
              <PaidImageAction
                paid={paid}
                primary
                startLabel={t('qc-reject-redo')}
                confirmLabel={(cost) => t('qc-reject-redo-confirm', { cost })}
                disabled={!ready || saving}
                confirmDisabled={saving || busy}
                onStart={() =>
                  void paid.quote(async () => {
                    const prepared = await commands.prepareFeedback({
                      asset_version_id: assetVersionId,
                      note: redoNote(reasons, sentence),
                      provider: settings.provider,
                      model: settings.model,
                    });
                    return prepared.kind === 'done'
                      ? { kind: 'done', data: prepared.data.draft_id }
                      : prepared;
                  })
                }
              />
            ) : (
              cantRedo && (
                <p className="text-sm text-gray-700 dark:text-gray-300">
                  {t(cantRedo)}
                </p>
              )
            )}
            {paid.phase.kind !== 'started' && (
              <button
                type="button"
                className={BUTTON}
                disabled={!ready || saving || redoing || busy}
                onClick={() => void rejectOnly()}
              >
                {t('qc-reject-only')}
              </button>
            )}
            {problem && (
              <p
                className="text-sm text-red-700 dark:text-red-300"
                role="alert"
              >
                {problem}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
