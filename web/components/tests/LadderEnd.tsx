import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import { BUTTON } from '@/components/ideas/PaidImageAction';
import type { TestCommandOutcome } from '@/hooks/tests/useTestStart';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { errorMessage } from '@/lib/i18n/domain-errors';

const NOTE_LIMIT = 1000;
const DANGER =
  'inline-flex min-h-11 items-center justify-center rounded-lg bg-red-700 px-4 text-sm font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50';

/**
 * "Stop here" (test ladder design §5.10): ends the test after a confirm that
 * says what it does. Sending twice -- a double click, or asking again when
 * no answer came -- ends it once: the caller's command keeps one action id
 * until it is answered. A refusal because the test had ended or changed has
 * its own sentence; the caller reads the page again.
 */
export function LadderEnd({
  onEnd,
  onEnded,
}: {
  onEnd: (note: string) => Promise<TestCommandOutcome<unknown>>;
  /** The test is read again: it ended, or was found already ended or changed. */
  onEnded: () => void;
}) {
  const { t } = useTranslation('tests');
  const id = useId();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [uncertain, setUncertain] = useState(false);
  // One request at a time, even for two clicks before the page redraws.
  const inflight = useRef(false);
  // The button that opened the confirm is gone while it is open: focus moves
  // to the explanation, and back to that button when the user keeps going.
  const stopButton = useRef<HTMLButtonElement>(null);
  const explain = useRef<HTMLParagraphElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) explain.current?.focus();
    else if (wasOpen.current) stopButton.current?.focus();
    wasOpen.current = open;
  }, [open]);

  async function end() {
    if (inflight.current) return;
    inflight.current = true;
    setSending(true);
    try {
      const outcome = await onEnd(note.trim());
      setUncertain(outcome.kind === 'uncertain');
      setProblem(outcome.kind === 'refused' ? outcome.problem : null);
      if (outcome.kind !== 'uncertain') onEnded();
    } finally {
      inflight.current = false;
      setSending(false);
    }
  }

  function close() {
    setOpen(false);
    setNote('');
    setProblem(null);
    setUncertain(false);
  }

  if (!open)
    return (
      <div data-testid="ladder-end">
        <button
          ref={stopButton}
          type="button"
          className={classNames(BUTTON, 'w-full sm:w-auto')}
          onClick={() => setOpen(true)}
        >
          {t('ladder-next-end')}
        </button>
      </div>
    );

  return (
    <form
      className="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-700"
      data-testid="ladder-end"
      onSubmit={(event) => {
        event.preventDefault();
        void end();
      }}
    >
      <p ref={explain} tabIndex={-1} className="text-sm outline-none">
        {t('ladder-end-explain')}
      </p>
      <label className="block space-y-1 text-sm" htmlFor={`${id}-note`}>
        <span className="font-semibold">{t('ladder-end-note')}</span>
        <textarea
          id={`${id}-note`}
          className="textarea textarea-bordered min-h-20 w-full text-base"
          maxLength={NOTE_LIMIT}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <div className="flex flex-col gap-3 sm:flex-row">
        <button
          type="submit"
          className={classNames(DANGER, 'w-full sm:w-auto')}
          disabled={sending}
        >
          {t('ladder-end-confirm')}
        </button>
        <button
          type="button"
          className={classNames(BUTTON, 'w-full sm:w-auto')}
          onClick={close}
        >
          {t('ladder-end-cancel')}
        </button>
      </div>
      {uncertain && (
        <p className="text-sm" role="status">
          {t('run-no-answer')}
        </p>
      )}
      {problem && (
        <p className="text-sm text-red-700 dark:text-red-300" role="alert">
          {problem.code === 'ladder_ended'
            ? t('ladder-end-already')
            : problem.code === 'stale_marketing_revision'
              ? t('ladder-end-stale')
              : errorMessage(t, problem)}
        </p>
      )}
    </form>
  );
}
