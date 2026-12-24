import type { ReactElement } from 'react';
import WorkspaceLayout from '@/components/layouts/WorkspaceLayout';
import { AssetsProvider, useAssets } from '@/components/assets/AssetsProvider';
import { BatchRail } from '@/components/assets/BatchRail';
import { GalleryZone } from '@/components/assets/GalleryZone';
import { LightboxModal } from '@/components/assets/LightboxModal';
import { ReviewMode } from '@/components/assets/ReviewMode';
import { ExportFlow } from '@/components/assets/ExportFlow';
import { ExternalCreativesToolbar } from '@/components/external-creatives';
import { useDomainPaginatedQuery } from '@/hooks/domain/useDomainPaginatedQuery';
import { getWorkspacePageProps } from '@/lib/workspace-bootstrap';
import type { NextPageWithLayout } from 'types';
import type { WorkspaceBootstrap } from '@/lib/workspace-bootstrap';
import { useTranslation } from 'next-i18next';
import { useCallback, useState } from 'react';
import { useProductDirectory } from '@/hooks/products/useProductDirectory';

interface Props {
  bootstrap: WorkspaceBootstrap;
  errorCode?: number;
  errorContext?: string;
}

function AssetsContent() {
  const { t } = useTranslation('common');
  const { urlState } = useAssets();

  const runs = useDomainPaginatedQuery('list_generation_runs', {});
  // Batches are named by product, never by `gr_` id (Issue #191).
  const { nameFor: productNameFor } = useProductDirectory();
  // Bumped after external creatives are confirmed so the gallery reloads.
  const [galleryVersion, setGalleryVersion] = useState(0);

  const handleSelectRun = useCallback(
    (runId: string | undefined) => {
      urlState.setFilter('runId', runId);
    },
    [urlState]
  );

  const runId = urlState.filters.runId;

  return (
    <>
      <div className="flex h-full min-h-0">
        <div className="hidden lg:block w-64 shrink-0 border-r border-base-300 overflow-y-auto">
          <BatchRail
            runs={runs.items as any[]}
            activeRunId={urlState.filters.runId}
            onSelectRun={handleSelectRun}
            isLoading={runs.isLoading}
            productNameFor={productNameFor}
          />
        </div>
        <div className="flex-1 min-w-0 flex flex-col">
          <h1 className="sr-only">{t('workspace-page-assets')}</h1>
          {/* External creatives (Issue #168). External images belong to no
              Run, so the All / Generated / External switch only shows while
              no Run is selected. */}
          <ExternalCreativesToolbar
            originKind={urlState.filters.originKind}
            onOriginKindChange={(originKind) =>
              urlState.setFilter('originKind', originKind)
            }
            productId={urlState.filters.productId}
            onChanged={() => setGalleryVersion((version) => version + 1)}
            showSourceSwitch={!runId}
          />
          <div className="flex-1 min-h-0">
            <GalleryZone
              key={galleryVersion}
              runs={runs.items as any[]}
              activeRunId={urlState.filters.runId}
              onSelectRun={handleSelectRun}
              productNameFor={productNameFor}
            />
          </div>
        </div>
      </div>

      {urlState.overlay && (
        <LightboxModal
          versionId={urlState.overlay}
          onClose={() => urlState.setOverlay(undefined)}
          onNavigate={(versionId) => urlState.setOverlay(versionId)}
        />
      )}

      {urlState.reviewMode && (
        <ReviewMode onExit={() => urlState.setReviewMode(false)} />
      )}

      {urlState.exportId && (
        <ExportFlow
          packageId={
            urlState.exportId === 'new' ? undefined : urlState.exportId
          }
          onClose={() => urlState.setExportId(undefined)}
        />
      )}
    </>
  );
}

const AssetsPage: NextPageWithLayout<Props> = () => {
  return (
    <AssetsProvider>
      <AssetsContent />
    </AssetsProvider>
  );
};

AssetsPage.getLayout = function getLayout(page: ReactElement) {
  const { bootstrap, errorCode, errorContext } = page.props as Props;
  return (
    <WorkspaceLayout
      bootstrap={bootstrap}
      errorCode={errorCode}
      errorContext={errorContext}
    >
      {page}
    </WorkspaceLayout>
  );
};

export const getServerSideProps = getWorkspacePageProps({
  namespaces: ['common', 'assets', 'external'],
});
export default AssetsPage;
