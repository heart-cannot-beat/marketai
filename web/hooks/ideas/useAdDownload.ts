import { useState } from 'react';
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
      /** Why a file asked for again was refused. The check sheet does not say it. */
      problem?: ProblemDetails;
    };

export interface AdDownload {
  phase: DownloadPhase;
  /** For what comes before the download itself (the check sheet records its check first). */
  show: (phase: DownloadPhase) => void;
  /** Exactly these ads, one file each. */
  download: (ids: string[]) => Promise<void>;
  /** One more try for a file that was not saved. */
  saveAgain: (id: string) => Promise<void>;
  /** The files being asked for again. */
  again: readonly string[];
  /** Something is being asked for or saved. */
  busy: boolean;
}

/**
 * Downloading ads (`download_marketing_ideas`, #198, #201): the server hands
 * out all of them or refuses them all, then each is saved as its own file.
 * Shared by the check before downloading and, while passing is checking, the
 * bottom bar of the ideas page (#383).
 *
 * `readNow` is the bar's: a refusal means that the page shows something old,
 * and there it also stands on the review; a file asked for again and refused
 * says the same. Without it, only a refused download reads the ideas again.
 */
export function useAdDownload(
  commands: Pick<IdeasCommands, 'download' | 'refresh'>,
  readNow?: () => Promise<void>
): AdDownload {
  const blobClient = useBlobTransferClient();
  const [phase, setPhase] = useState<DownloadPhase>({ kind: 'idle' });
  const [again, setAgain] = useState<readonly string[]>([]);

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
      await (readNow ?? commands.refresh)();
      const refused = refusedAds(
        (outcome.problem as { params?: Record<string, unknown> }).params
      );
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
    const outcome = await commands.download([id]);
    const fresh =
      outcome.kind === 'done'
        ? outcome.data.downloads.find((item) => item.asset_version_id === id)
        : undefined;
    const result = fresh ? await saveOne(fresh) : 'failed';
    const problem = outcome.kind === 'refused' ? outcome.problem : undefined;
    if (problem) await readNow?.();
    setPhase((current) =>
      current.kind === 'done'
        ? { ...current, saves: { ...current.saves, [id]: result }, problem }
        : current
    );
    setAgain((ids) => ids.filter((other) => other !== id));
  }

  return {
    phase,
    show: setPhase,
    download,
    saveAgain,
    again,
    busy:
      phase.kind === 'working' ||
      again.length > 0 ||
      (phase.kind === 'done' && Object.values(phase.saves).includes('saving')),
  };
}
