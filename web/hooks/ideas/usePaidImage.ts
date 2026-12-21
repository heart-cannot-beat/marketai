import { useCallback, useRef, useState } from 'react';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import type {
  CommandOutcome,
  GenerationPreview,
  IdeasCommands,
  ImageQuote,
} from './useIdeasCommands';

/** What the button shows, and a click on it confirms. */
interface Offer {
  preview: GenerationPreview;
  /**
   * The number while passing is checking (#383): the image and its automatic
   * check together. None while that is off: the number is the preview's.
   */
  quote?: ImageQuote | null;
  /**
   * The server had another quote by the time the last one was confirmed, and
   * this is that one: nothing was started, and `beforeConfirm` was done.
   */
  changed?: boolean;
}

/**
 * One paid image of the ideas (#200, #201): a correction, an image tool, a
 * failed ad tried again, or an ad made once more. Nothing is spent until the
 * user clicks the button that carries the maximum cost, and that number is
 * the preview's (`create_generation_preview`), never a guess:
 *
 * 1. `quote(draft)` prepares the generation draft and freezes it into a
 *    preview (both free);
 * 2. `confirm()` submits that preview: the click is the confirmation.
 *
 * While passing is checking the number is the image quote's, which has the
 * automatic check of the image in it (design 2026-12-18 §5.8, #383). Between
 * the two clicks what a check costs, or whether one can be made, may change:
 * the server then starts nothing, and the button waits with the new number.
 */
export type PaidPhase =
  | { kind: 'idle' }
  | { kind: 'quoting' }
  /** `uncertain`: a confirmation got no answer; clicking again replays it. */
  | ({ kind: 'quoted'; uncertain?: boolean } & Offer)
  | ({ kind: 'submitting' } & Offer)
  /** `checked`: its automatic check was ordered with it (#383). */
  | { kind: 'started'; checked?: boolean }
  /** `problem` null: no answer arrived; asking again replays the same command. */
  | { kind: 'problem'; problem: ProblemDetails | null };

export interface PaidImage {
  phase: PaidPhase;
  /** No new image is asked for now (`IdeasCommands.held`); a quoted one may still be confirmed. */
  held?: boolean;
  quote: (draft: () => Promise<CommandOutcome<string>>) => Promise<void>;
  confirm: () => Promise<void>;
  /**
   * What was quoted is not wanted any more: the offer goes, and a quote still
   * on its way is dropped, so another may be asked for at once (#383). A start
   * that was sent goes on, and says what became of it.
   */
  cancel: () => void;
}

/** What is under way; one at a time. */
interface Turn {
  /** The user confirmed: only the answer ends it, `cancel` does not. */
  confirmed?: boolean;
  /** Cancelled since it was confirmed. */
  cancelled?: boolean;
}

export function usePaidImage(
  commands: Pick<
    IdeasCommands,
    'quoteDraft' | 'quoteImage' | 'submitPreview' | 'held'
  >,
  onStarted?: () => void,
  /**
   * Runs first when the user confirms. If it says no (or throws) nothing is
   * submitted and the same quote stays, so the caller can report its own
   * error and the user can click again. Not again for a quote that `changed`.
   */
  beforeConfirm?: () => Promise<boolean>
): PaidImage {
  const [phase, setPhase] = useState<PaidPhase>({ kind: 'idle' });
  const turn = useRef<Turn | null>(null);
  const started = useRef(onStarted);
  started.current = onStarted;

  const fail = (outcome: CommandOutcome<unknown>) =>
    setPhase({
      kind: 'problem',
      problem: outcome.kind === 'refused' ? outcome.problem : null,
    });

  const quote = useCallback(
    async (draft: () => Promise<CommandOutcome<string>>) => {
      if (turn.current) return;
      const mine: Turn = {};
      turn.current = mine;
      setPhase({ kind: 'quoting' });
      try {
        const prepared = await draft();
        // Cancelled meanwhile, it answers for other words than these.
        if (turn.current !== mine) return;
        if (prepared.kind !== 'done') return fail(prepared);
        const quoted = await commands.quoteDraft(prepared.data);
        if (turn.current !== mine) return;
        if (quoted.kind !== 'done') return fail(quoted);
        const offer: Offer = { preview: quoted.data, quote: quoted.quote };
        // This very image was confirmed before (#393): it is on its way, or
        // confirming it again sends the same start.
        if (quoted.asked === 'taken')
          setPhase({ kind: 'started', checked: quoted.checked });
        else if (quoted.asked === 'unanswered')
          setPhase({ kind: 'quoted', ...offer, uncertain: true });
        else setPhase({ kind: 'quoted', ...offer });
      } finally {
        if (turn.current === mine) turn.current = null;
      }
    },
    [commands]
  );

  const confirm = useCallback(async () => {
    if (turn.current || phase.kind !== 'quoted') return;
    const mine: Turn = { confirmed: true };
    turn.current = mine;
    const { preview, quote, changed } = phase;
    const offer: Offer = { preview, quote, changed };
    setPhase({ kind: 'submitting', ...offer });
    try {
      if (beforeConfirm && !changed) {
        let go = false;
        try {
          go = await beforeConfirm();
        } catch {
          go = false;
        }
        // Nothing was sent yet, and now nothing is.
        if (mine.cancelled) return;
        if (!go) {
          setPhase({ kind: 'quoted', ...offer });
          return;
        }
      }
      // Off there is no quote, and the call stays the one it was (#383).
      const outcome = await (quote
        ? commands.submitPreview(preview, quote)
        : commands.submitPreview(preview));
      if (outcome.kind === 'done') {
        setPhase({ kind: 'started', checked: outcome.data.checked });
        started.current?.();
      } else if (outcome.kind === 'uncertain')
        // The same preview is asked for again: never a second image.
        setPhase({ kind: 'quoted', ...offer, uncertain: true });
      else if (quote && outcome.problem.code === 'image_quote_changed') {
        // Nothing was started: from here on it is a quote like any other.
        if (mine.cancelled) return;
        mine.confirmed = false;
        const now = await commands.quoteImage(preview);
        if (turn.current !== mine) return;
        // Without a new number the refusal says why nothing was started.
        if (now.kind !== 'done')
          return fail(now.kind === 'refused' ? now : outcome);
        setPhase({ kind: 'quoted', preview, quote: now.data, changed: true });
      } else fail(outcome);
    } finally {
      if (turn.current === mine) turn.current = null;
    }
  }, [beforeConfirm, commands, phase]);

  const cancel = useCallback(() => {
    if (turn.current?.confirmed) turn.current.cancelled = true;
    else turn.current = null;
    setPhase({ kind: 'idle' });
  }, []);

  return { phase, held: commands.held, quote, confirm, cancel };
}
