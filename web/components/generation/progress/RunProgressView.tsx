import { useState, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import { useRunProgress } from '@/components/generation/shared/useRunProgress';
import { RunSummary } from './RunSummary';
import { ProductName } from '@/components/products/ProductName';
import { RunItemGrid } from './RunItemGrid';
import { RunItemDetail } from './RunItemDetail';
import { OperationTracker } from './OperationTracker';

interface RunProgressViewProps {
  runId: string;
  /** Recovery-flow UI (cancel/retry/resume/reconcile entry points) --
   * rendered as soon as the Run has loaded, whatever its state: `Cancel Run`
   * is only *eligible* while the Run is still active
   * (`run_queries.run_actions`, `run_not_active` otherwise) and `Reconcile`
   * while it is `uncertain`, which `derive_run_state` does not count as
   * terminal, so gating the slot on `isRunTerminal` made both unreachable.
   * The server's `allowed_actions` decide what is enabled; the slot is just
   * where they render. `RunProgressView` never imports `progress/`'s
   * sibling recovery module itself (no lateral imports between feature
   * modules), the caller supplies this slot instead. */
  recoverySlot?: ReactNode;
}

/**
 * Root display for a GenerationRun's live progress (spec: Task 9, wiring
 * Task 8's `useRunProgress`). Polls the Run, its latest command's Operation,
 * and the current RunItems page together, and renders a summary card, the
 * command Operation's status, a selectable RunItem grid, and the selected
 * item's detail.
 */
export function RunProgressView({ runId, recoverySlot }: RunProgressViewProps) {
  const { t } = useTranslation('common');
  const progress = useRunProgress(runId);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const selectedItem =
    progress.items.find((item) => item.id === selectedItemId) ?? null;

  // A definitive problem (e.g. the Run doesn't exist, or access was
  // revoked) before any successful fetch -- distinct from a transient
  // transport blip, which keeps polling and should not read as a dead end.
  if (!progress.run && progress.problem) {
    return (
      <div className="mt-8 text-center text-base-content/60">
        {t('generation-run-load-error')}
      </div>
    );
  }

  if (!progress.run && progress.transportError) {
    return (
      <div className="mt-8 text-center text-warning" role="alert">
        {t('generation-run-connection-issue')}
      </div>
    );
  }

  if (!progress.run) {
    return (
      <div className="flex justify-center mt-12" role="status">
        <span className="loading loading-spinner loading-lg" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold outline-none">
        <ProductName productId={progress.run.product_id} />
      </h1>

      <RunSummary run={progress.run} />

      <OperationTracker
        operation={progress.latestCommandOperation}
        transportError={progress.transportError}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <h2 className="mb-3 text-lg font-semibold">
            {t('generation-run-items-heading')}
          </h2>
          <RunItemGrid
            items={progress.items}
            selectedItemId={selectedItemId}
            onSelectItem={setSelectedItemId}
            pagination={progress.itemsPagination}
            onPageChange={progress.setItemPage}
          />
        </div>
        <div className="lg:col-span-1">
          {selectedItem ? (
            <RunItemDetail item={selectedItem} />
          ) : (
            <p className="text-sm text-base-content/60">
              {t('generation-run-item-select-hint')}
            </p>
          )}
        </div>
      </div>

      {recoverySlot}
    </div>
  );
}
