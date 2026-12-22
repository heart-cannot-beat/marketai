import { useEffect, useRef, useState } from 'react';
import type { DownloadGrant } from '@/lib/domain-client/blob-transfer';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { useBlobTransferClient } from '@/lib/domain-client/upload-deps';
import { refusedAds, type RefusedAd } from '@/lib/ideas/check-sheet';
import { saveBlob } from '@/lib/ideas/save-file';
import type { IdeasCommands, IdeasDownload } from './useIdeasCommands';

type Files = IdeasDownload['downloads'];

/** How far one ad's file is. */
export type Save = 'saving' | 'saved' | 'failed';

export type DownloadPhase =
  | { kind: 'idle' }
  /** `total`: how many ads were asked for. */
  | { kind: 'working'; total: number }
  | { kind: 'refused'; ads: RefusedAd[] }
  /** `null`: no answer arrived. */
  | { kind: 'problem'; problem: ProblemDetails | null }
  | {
      kind: 'done';
      downloads: Files;
      saves: Record<string, Save>;
      /** Why files asked for again were refused, each its own. The check sheet does not say it. */
      refusals?: Record<string, Refusal>;
    };

export interface Refusal {
  problem: ProblemDetails;
  /** How many files were saved when it came. */
  saved: number;
}

/** What the bar has and the check sheet does not (#383). */
export interface DownloadBar {
  /** Reads the ideas and the review as they are now. */
  readNow: () => Promise<void>;
  /** Which ads can leave and which cannot (`PassBar.lists`). */
  lists: string | null;
}

export interface AdDownload {
  phase: DownloadPhase;
  /** For what comes before the download itself (the check sheet records its check first). */
  show: (phase: DownloadPhase) => void;
  /** Exactly these ads, one file each. */
  download: (ids: string[]) => Promise<void>;
  /** One more try for a file that was not saved. */
  saveAgain: (id: string) => Promise<void>;
  /** A mark was made: what a refusal said is over. */
  forget: () => void;
  /** The files being asked for again. */
  again: readonly string[];
  /** Something is being asked for or saved. */
  busy: boolean;
}

export const savedIn = (saves: Record<string, Save>): number =>
  Object.values(saves).filter((save) => save === 'saved').length;

/**
 * The phase without what a refusal said, or without what it said of one file;
 * the same phase when there is nothing to take away. A download that got no
 * answer is no refusal: nobody knows what became of it, whatever changes.
 */
function forgotten(phase: DownloadPhase, id?: string): DownloadPhase {
  if (phase.kind === 'done') {
    const { refusals = {} } = phase;
    const left = Object.entries(refusals).filter(
      ([other]) => id !== undefined && other !== id
    );
    return left.length === Object.keys(refusals).length
      ? phase
      : { ...phase, refusals: Object.fromEntries(left) };
  }
  const refused =
    phase.kind === 'refused' || (phase.kind === 'problem' && !!phase.problem);
  return refused && id === undefined ? { kind: 'idle' } : phase;
}

/**
 * Downloading ads (`download_marketing_ideas`, #198, #201): the server hands
 * out all of them or refuses them all, then each is saved as its own file.
 * Shared by the check before downloading and, while passing is checking, the
 * bottom bar of the ideas page (#383).
 *
 * With `bar`, a refusal means that the page shows something old, and there it
 * also stands on the review; a file asked for again and refused says the same.
 * What it said goes once the ads that can or cannot leave are others than
 * those read after it. Without `bar`, only a refused download reads the ideas
 * again, and what it said stays until the next one.
 */
export function useAdDownload(
  commands: Pick<IdeasCommands, 'download' | 'refresh'>,
  bar?: DownloadBar | null
): AdDownload {
  const blobClient = useBlobTransferClient();
  const [phase, setPhase] = useState<DownloadPhase>({ kind: 'idle' });
  const [again, setAgain] = useState<readonly string[]>([]);

  // The lists as they were read after the last refusal: that reading is the
  // one its words are about, so it does not take them away.
  const readAfter = useRef<string | null>(null);
  const lists = bar?.lists ?? null;
  useEffect(() => {
    if (lists === null || forgotten(phase) === phase) return;
    if (readAfter.current === null) readAfter.current = lists;
    else if (readAfter.current !== lists)
      setPhase((current) => forgotten(current));
  }, [lists, phase]);

  async function saveOne(item: Files[number]): Promise<Save> {
    try {
      const blob = await blobClient.downloadBlob(
        item.download_grant as unknown as DownloadGrant
      );
      saveBlob(item.filename, blob);
      return 'saved';
    } catch {
      return 'failed';
    }
  }

  async function saveAll(downloads: Files) {
    const saves: Record<string, Save> = Object.fromEntries(
      downloads.map((item) => [item.asset_version_id, 'saving' as Save])
    );
    setPhase({ kind: 'done', downloads, saves: { ...saves } });
    // One file at a time: browsers handle a row of saves better than a burst.
    for (const item of downloads) {
      saves[item.asset_version_id] = await saveOne(item);
      setPhase({ kind: 'done', downloads, saves: { ...saves } });
    }
  }

  async function download(ids: string[]) {
    setPhase({ kind: 'working', total: ids.length });
    const outcome = await commands.download(ids);
    if (outcome.kind === 'done') return saveAll(outcome.data.downloads);
    if (outcome.kind === 'refused') {
      await (bar?.readNow ?? commands.refresh)();
      const refused = refusedAds(
        (outcome.problem as { params?: Record<string, unknown> }).params
      );
      readAfter.current = null;
      return setPhase(
        outcome.problem.code === 'ads_not_exportable' && refused.length > 0
          ? { kind: 'refused', ads: refused }
          : { kind: 'problem', problem: outcome.problem }
      );
    }
    setPhase({ kind: 'problem', problem: null });
  }

  async function saveAgain(id: string) {
    if (phase.kind !== 'done') return;
    setAgain((ids) => [...ids, id]);
    // Its own refusal is over; another file's is not.
    setPhase((current) => forgotten(current, id));
    const outcome = await commands.download([id]);
    const fresh =
      outcome.kind === 'done'
        ? outcome.data.downloads.find((item) => item.asset_version_id === id)
        : undefined;
    const result = fresh ? await saveOne(fresh) : 'failed';
    const problem = outcome.kind === 'refused' ? outcome.problem : undefined;
    if (problem) {
      await bar?.readNow();
      readAfter.current = null;
    }
    setPhase((current) => {
      if (current.kind !== 'done') return current;
      const saves = { ...current.saves, [id]: result };
      if (!problem) return { ...current, saves };
      const refusal = { problem, saved: savedIn(saves) };
      return {
        ...current,
        saves,
        refusals: { ...current.refusals, [id]: refusal },
      };
    });
    setAgain((ids) => ids.filter((other) => other !== id));
  }

  return {
    phase,
    show: setPhase,
    download,
    saveAgain,
    forget: () => setPhase((current) => forgotten(current)),
    again,
    busy:
      phase.kind === 'working' ||
      again.length > 0 ||
      (phase.kind === 'done' && Object.values(phase.saves).includes('saving')),
  };
}
