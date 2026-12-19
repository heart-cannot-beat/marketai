import { useCallback, useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';

/** Who makes the first batch's images, and with which model (#366). */
export interface FirstBatchImageChoice {
  provider: string;
  model: string;
}

export interface FirstBatchImageOption extends FirstBatchImageChoice {
  /** The supplier's name as the server lists it. */
  label: string;
}

export interface UseFirstBatchImageChoice {
  /** Every supplier and model that can make the first batch now, in the server's order. */
  options: FirstBatchImageOption[];
  /** What to quote and start with; `null` leaves it to the server's default. */
  choice: FirstBatchImageChoice | null;
  /** False while a remembered choice waits to be checked against what is offered now. */
  ready: boolean;
  choose: (next: FirstBatchImageChoice) => void;
}

/** The first batch makes 1K images (#193): a model without a 1K price cannot make it. */
const FIRST_BATCH_SIZE = '1K';

const storageKey = (workspaceId: string) =>
  `first-batch-image-choice:${workspaceId}`;

function readStored(key: string): FirstBatchImageChoice | null {
  try {
    const raw = window.localStorage.getItem(key);
    const value = raw
      ? (JSON.parse(raw) as Partial<FirstBatchImageChoice>)
      : null;
    return value &&
      typeof value.provider === 'string' &&
      typeof value.model === 'string'
      ? { provider: value.provider, model: value.model }
      : null;
  } catch {
    return null;
  }
}

/**
 * "Who makes the images" on the start form (#366, design §5.9). The choices
 * are the suppliers whose key this workspace has bound and whose models the
 * deployment has a price for. The server keeps no such setting, so the last
 * choice is remembered per workspace in this browser, like the ideas' image
 * settings; one that is no longer offered is dropped, and nothing is sent
 * until the user has chosen, so the default stays the server's.
 */
export function useFirstBatchImageChoice(): UseFirstBatchImageChoice {
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const caps = useSWR(
    ['marketing-generation-capabilities', current.workspaceId],
    async () => {
      const result = await gateway.getGenerationCapabilities({
        workspaceSlug: current.slug,
      });
      if (!('data' in result) || !result.data)
        throw new Error('marketing-action-failed');
      return result.data;
    },
    { revalidateOnFocus: false }
  );

  const options = useMemo<FirstBatchImageOption[]>(
    () =>
      (caps.data?.provider_options ?? [])
        .filter((p) => p.available && p.execution_mode === 'byok')
        .flatMap((p) =>
          p.models
            .filter(
              (m) => m.available && m.image_sizes.includes(FIRST_BATCH_SIZE)
            )
            .map((m) => ({ provider: p.id, model: m.id, label: p.label }))
        ),
    [caps.data]
  );

  const keyName = storageKey(current.workspaceId);
  // `undefined` until this browser's remembered choice has been read.
  const [stored, setStored] = useState<
    FirstBatchImageChoice | null | undefined
  >(undefined);
  useEffect(() => {
    setStored(readStored(keyName));
  }, [keyName]);

  const settled = caps.data !== undefined || Boolean(caps.error);
  const choice = useMemo(
    () =>
      stored &&
      options.some(
        (o) => o.provider === stored.provider && o.model === stored.model
      )
        ? stored
        : null,
    [options, stored]
  );

  const choose = useCallback(
    (next: FirstBatchImageChoice) => {
      const kept = { provider: next.provider, model: next.model };
      setStored(kept);
      try {
        window.localStorage.setItem(keyName, JSON.stringify(kept));
      } catch {
        /* A remembered choice is a convenience only. */
      }
    },
    [keyName]
  );

  return {
    options,
    choice,
    // Without a remembered choice the default is quoted at once.
    ready: stored !== undefined && (stored === null || settled),
    choose,
  };
}
