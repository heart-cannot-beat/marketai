import { useMemo } from 'react';
import { useSWRConfig } from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { settlesCommand } from '@/lib/domain-client/intent';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import type {
  Answer,
  CommandOutcome,
  GenerationPreview,
  ImageQuote,
} from './useIdeasCommands';

type Problem = Extract<Answer<never>, { problem: ProblemDetails }>;
type Send<T> = (action: string) => Promise<Answer<T>>;

/** A paid start the page still has to account for. */
export interface PaidStart {
  /** Its action id, so its `Idempotency-Key` (the gateway keeps that one). */
  action: string;
  /** Sends it, with the revision, quote and content it was confirmed with. */
  send: Send<unknown>;
  /** What an image was confirmed at. */
  preview?: GenerationPreview;
  /** With its automatic check in the number, while passing is checking (#383). */
  quote?: ImageQuote | null;
  /** The server has it, though the page may not show it yet. */
  taken: boolean;
  /** The server's answer, once one arrived. */
  answer?: { data: unknown };
}

/** The check of one ad nobody answered for (#382). */
export interface LostCheck {
  /** The quote it was sent under, or the one its card has shown since. */
  hash: string;
  /** The newest check the ad had then: with another one, this is over. */
  after: string | null;
  /** Sent with the others, under a quote this ad's own never has. */
  withOthers: boolean;
}

/** The name of the checks of every ad a quote counts: one at a time. */
export const CHECKS = 'checks';

/**
 * The name of one ad's check. The quote of the only unchecked ad has the hash
 * of the quote of them all: the ad makes it another command. Its hash stays
 * in the name: it holds the ad's last check, so a check asked for again once
 * the lost one has shown up as failed is another one, and the server takes
 * only one of two quotes.
 */
export const oneCheckName = (quoteHash: string, assetVersionId: string) =>
  `${CHECKS}:${quoteHash}:${assetVersionId}`;

/**
 * The paid starts of one product's ideas nobody has answered yet (#393). The
 * server may have taken them: sent again they go exactly as they were, under
 * the same key, so they are paid for once. A server error is no answer: the
 * BFF gives one when it lost the server's own.
 *
 * An image stays here after its answer too, until a read of the ideas that
 * started later has arrived: the server does not know a second image of the
 * same draft from a wanted one, so the page has to.
 */
export class PaidStarts {
  private readonly open = new Map<string, PaidStart>();
  /**
   * The ads whose check may have been started, alone or with the others. The
   * check may have failed by the time its button is pressed again, and that
   * one is then paid for again: its button says so first (`CheckOne`).
   */
  readonly lostChecks = new Map<string, LostCheck>();

  get(identity: string): PaidStart | undefined {
    return this.open.get(identity);
  }

  /**
   * Nobody answered for the check of these ads, as the page shows them, sent
   * under this quote. The ideas page and the ladder say so alike (#383).
   */
  loseChecks(ads: IdeasDetail['ads'], quoteHash: string, withOthers: boolean) {
    for (const ad of ads)
      this.lostChecks.set(ad.asset_version_id, {
        hash: quoteHash,
        after: ad.check?.id ?? null,
        withOthers,
      });
  }

  /** What became of it is known: the next one is another start. */
  settle(identity: string) {
    this.open.delete(identity);
  }

  /**
   * Starts it, or sends the one still open under `identity` again. What
   * names it must not change when the page is read again.
   */
  async start<T>(
    identity: string,
    send: Send<T>,
    preview?: GenerationPreview,
    quote?: ImageQuote | null
  ): Promise<CommandOutcome<T>> {
    const earlier = this.open.get(identity);
    if (earlier?.answer)
      return { kind: 'done', data: earlier.answer.data as T };
    const start: PaidStart = earlier ?? {
      action: crypto.randomUUID(),
      send,
      preview,
      quote,
      taken: false,
    };
    this.open.set(identity, start);
    let result: Answer<T>;
    try {
      result = (await start.send(start.action)) as Answer<T>;
    } catch {
      return { kind: 'uncertain' };
    }
    if (
      result.kind === 'ok' ||
      result.kind === 'created' ||
      result.kind === 'accepted'
    ) {
      const { data } = result as { data: T };
      start.taken = true;
      start.answer = { data };
      if (!start.preview) this.settle(identity);
      return { kind: 'done', data };
    }
    if (result.kind === 'problem') {
      const { status, problem } = result as Problem;
      if (settlesCommand(status, earlier !== undefined)) this.settle(identity);
      if (status < 500) return { kind: 'refused', problem };
    }
    // Too old to send again: the server has forgotten its key, and what it
    // did with it has long been on the page (#395).
    if (result.kind === 'reconciliation_required') this.settle(identity);
    return { kind: 'uncertain' };
  }

  /**
   * A read of the ideas starts now; call what this returns once it has
   * arrived. It shows every image the server had by now.
   */
  reading(): () => void {
    const taken = Array.from(this.open).filter(([, start]) => start.taken);
    return () =>
      taken.forEach(([identity, start]) => {
        if (this.open.get(identity) === start) this.settle(identity);
      });
  }
}

const books = new WeakMap<object, Map<string, PaidStarts>>();

/**
 * The open paid starts of one project. They live as long as the page's cache
 * does, so leaving a screen or a page forgets none of them, and belong to one
 * Workspace, so another one never sends them.
 */
export function usePaidStarts(projectId: string): PaidStarts {
  const { current } = useWorkspace();
  const { cache } = useSWRConfig();
  const { workspaceId } = current;
  return useMemo(() => {
    const kept = books.get(cache) ?? new Map<string, PaidStarts>();
    books.set(cache, kept);
    const id = `${workspaceId}:${projectId}`;
    const starts = kept.get(id) ?? new PaidStarts();
    kept.set(id, starts);
    return starts;
  }, [cache, projectId, workspaceId]);
}
