import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'next-i18next';
import classNames from 'classnames';
import env from '@/lib/env';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { useWorkspaceProducts } from '@/hooks/products/useWorkspaceProducts';
import { KeepFailed, useIdeasProject } from '@/hooks/ideas/useIdeasProject';
import {
  useClaimResults,
  type MarketingClaimResult,
} from '@/hooks/ideas/useClaimResults';
import { QcFailed, useIdeasQc } from '@/hooks/ideas/useIdeasQc';
import { usePassIsCheck } from '@/hooks/ideas/usePassIsCheck';
import { useAdDownload } from '@/hooks/ideas/useAdDownload';
import { KEEP_PROBLEM_COPY, qcProblemCopy } from '@/lib/ideas/qc-problem';
import { useFirstBatch } from '@/hooks/ideas/useFirstBatch';
import {
  useIdeasCommands,
  type IdeasCommands,
} from '@/hooks/ideas/useIdeasCommands';
import {
  useImageSettings,
  type UseImageSettings,
} from '@/hooks/ideas/useImageSettings';
import { usePaidImage } from '@/hooks/ideas/usePaidImage';
import { errorMessage } from '@/lib/i18n/domain-errors';
import { adsMade, costLabel, costsMore } from '@/lib/ideas/first-batch-view';
import { firstBatchHref, newProductHref } from '@/lib/workspace-navigator';
import {
  checkLeadsOn,
  checkView,
  firstBatchChecking,
  ideasView,
  openFindings,
  placeOf,
  type ClaimGroup,
  type IdeaSlot,
  type IdeasAd,
} from '@/lib/ideas/ideas-view';
import type { QcMark } from '@/lib/ideas/qc';
import { renewRestores } from '@/lib/ideas/photos';
import type { LeftOut } from '@/lib/ideas/review';
import {
  productViewHref,
  takeToTestHref,
  type WorkspaceProduct,
} from '@/lib/products/workspace-products';
import { AdCard } from './AdCard';
import { QcBar } from './QcBar';
import { ADD_PHOTO_ANCHOR } from './AddPhoto';
import { PRODUCT_PHOTOS_ANCHOR } from './PhotoParts';
import { ChecksButton } from './ChecksButton';
import { CheckSheet } from './CheckSheet';
import { ClaimMenu, type ClaimPanel } from './ClaimMenu';
import { EditAd } from './EditAd';
import { QcReject } from './QcReject';
import { AddClaim, AddTelling, additionFailure } from './IdeasAdditions';
import {
  answersOf,
  GuidingQuestions,
  ImageSettingsPanel,
} from './IdeasSettings';
import { PaidImageAction, BUTTON } from './PaidImageAction';
import { PRODUCT_PANEL_ID, ProductPanel } from './ProductPanel';
import { UploadOwnImage } from './UploadOwnImage';

const UNCHECKED: QcMark = { state: 'unchecked', reasons: [], note: '' };

/** Why a pass did not go through, or trying the batch's images again. */
interface QcProblem {
  text: string;
  /** The server's code for it, when it gave one. */
  code?: string;
  /** The ad whose pass it was. */
  adId?: string;
}

type Screen =
  | { kind: 'ideas' }
  | { kind: 'check' }
  | { kind: 'edit'; assetVersionId: string }
  | {
      kind: 'reject';
      assetVersionId: string;
      from: 'ideas' | 'check' | 'edit';
    };

/**
 * A product's ad ideas (ADR 0018, design §5.3, #196, #201): the ads grouped
 * by claim, each a draft that can be kept or edited; more claims and ways of
 * telling, and the user's own images; the facts the AI read, the image
 * settings and optional guiding questions beside them; and a bottom bar with
 * how many are kept, which leads to the check before downloading.
 *
 * Each claim's "More" changes or deletes it in the user's own words (#224).
 * Product photos are checked in the check before downloading and on the
 * product profile (#229).
 *
 * The bottom bar also takes the kept ads to a test (step 2, ADR 0019, #256).
 *
 * While passing is checking there is no check before downloading (design
 * 2026-12-18 §5.4, #383): a pass is all it asked for, and the bar downloads.
 *
 * Left for later on purpose: the image model's own instructions (no server
 * path yet).
 */
export function IdeasPage({
  product,
  startWithCheck = false,
}: {
  product: WorkspaceProduct;
  /**
   * Open on the check before downloading ("take to test" sends the user here,
   * #256); on the ideas while passing is checking, for there is none (#383).
   */
  startWithCheck?: boolean;
}) {
  const projectId = product.ideas?.projectId;
  if (!projectId) return <NoIdeas />;
  return (
    <IdeasProject
      product={product}
      projectId={projectId}
      startWithCheck={startWithCheck}
    />
  );
}

/**
 * A product the new opening did not make has no ad ideas, and nothing here
 * can make them for it: ads start from a link on the start page. So this says
 * that, and that starting there makes a new product (#425); it used to be a
 * sentence with no way on.
 */
function NoIdeas() {
  const { t } = useTranslation('ideas');
  const { current } = useWorkspace();
  return (
    <div
      className="max-w-prose space-y-3 rounded-xl border border-gray-200 p-5 dark:border-gray-700"
      data-testid="ideas-none"
    >
      <h2 className="text-base font-semibold">{t('ideas-none')}</h2>
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {t('ideas-none-text')}
      </p>
      <GuardedLink
        href={newProductHref(current.slug)}
        className="btn btn-primary btn-sm min-h-11"
      >
        {t('ideas-none-start')}
      </GuardedLink>
    </div>
  );
}

function IdeasProject({
  product,
  projectId,
  startWithCheck,
}: {
  product: WorkspaceProduct;
  projectId: string;
  startWithCheck: boolean;
}) {
  const { t, i18n } = useTranslation('ideas');
  const { current } = useWorkspace();
  const products = useWorkspaceProducts();
  const { detail, failed, isLoading, refresh, setKept } = useIdeasProject(
    projectId,
    env.passIsCheckEnabled
  );
  // The quality check replaces keeping while the test ladder is on; the hook
  // asks for nothing while it is off.
  const ladder = env.testLadderEnabled;
  const [keepProblem, setKeepProblem] = useState<string | null>(null);
  const qc = useIdeasQc(projectId, detail, ladder);
  const { claims: claimResults } = useClaimResults(projectId, ladder);
  const [qcProblem, setQcProblem] = useState<QcProblem | null>(null);
  // The page's one problem line: the quality check's while the ladder is on.
  const setPageProblem = (text: string | null) =>
    ladder ? setQcProblem(text ? { text } : null) : setKeepProblem(text);
  // The picture whose Reject button gets the focus back after the reject screen.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const commands = useIdeasCommands(
    projectId,
    detail,
    env.passIsCheckEnabled && failed
  );
  const image = useImageSettings(projectId, detail);
  const view = useMemo(() => (detail ? ideasView(detail) : null), [detail]);
  const [busyAd, setBusyAd] = useState<string | null>(null);
  // A failed ad's card asks for the image settings (#377): each ask opens them.
  const [settingsAsked, setSettingsAsked] = useState(0);
  const changeSettings = () => setSettingsAsked((asked) => asked + 1);
  const [screen, setScreen] = useState<Screen>({
    kind: startWithCheck && !env.passIsCheckEnabled ? 'check' : 'ideas',
  });
  const [uploading, setUploading] = useState(false);
  const [telling, setTelling] = useState<string | null>(null);
  // One claim's "More" is open at a time (#224).
  const [claimPanel, setClaimPanel] = useState<{
    angleId: string;
    panel: ClaimPanel;
  } | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  const profileHref = productViewHref(
    current.slug,
    product.productId,
    'profile'
  );
  // Where a product photo whose check ran out is renewed (#233).
  const renewHref = `${profileHref}#${PRODUCT_PHOTOS_ANCHOR}`;

  // A new screen starts at its top, as a new page would.
  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function')
      try {
        window.scrollTo({ top: 0 });
      } catch {
        /* jsdom and old browsers */
      }
  }, [screen.kind]);

  // Back from the reject screen to the grid: the picture it came from is in
  // view and its Reject button has the focus, not the top of the page.
  useEffect(() => {
    if (screen.kind !== 'ideas' || !returnTo) return;
    setReturnTo(null);
    focusOnCard(returnTo, ['qcReject']);
  }, [screen.kind, returnTo]);

  // The first batch's failed images are tried again together, confirming
  // what continuing costs (#193). Only then is the batch itself read.
  const firstBatch = detail?.first_batch ?? null;
  const { batch, resume } = useFirstBatch(
    firstBatch?.needs_attention && firstBatch.reason === 'step_failed'
      ? firstBatch.id
      : null
  );
  const retryOffer =
    batch?.state === 'needs_attention' &&
    batch.attention?.reason === 'step_failed' &&
    batch.attention.step === 'images' &&
    (batch.attention.combination_ids ?? []).length > 0
      ? batch.resume
      : null;
  const [retrying, setRetrying] = useState(false);
  async function retryImages() {
    if (!retryOffer || retrying) return;
    setRetrying(true);
    setPageProblem(null);
    try {
      const outcome = await resume({ quoteHash: retryOffer.quote_hash });
      if (outcome.kind === 'resumed') {
        await refresh();
        void products.refresh();
      } else
        setPageProblem(
          outcome.uncertain
            ? t('ideas-keep-uncertain')
            : errorMessage(t, outcome.problem)
        );
    } finally {
      setRetrying(false);
    }
  }
  const batchStopped =
    firstBatch?.state === 'needs_attention' || firstBatch?.state === 'failed';
  // Why a failed image of the first batch cannot be tried again yet (#204):
  // the batch is still making or checking its other images, or it stopped
  // for another reason that is sorted out on its reading page first.
  const retryHint =
    firstBatch?.state === 'needs_attention'
      ? t('ideas-ad-retry-after-stop')
      : firstBatch &&
          firstBatch.state !== 'done' &&
          firstBatch.state !== 'failed'
        ? t('ideas-ad-retry-after-batch')
        : undefined;
  // Images outside the first batch are made here; while the batch is still
  // on its way (or stopped), its own steps make them.
  const batchEnded =
    !firstBatch || firstBatch.state === 'done' || firstBatch.state === 'failed';
  // Passing is checking (#382): what each card shows and does; null while off.
  const passes = usePassIsCheck({
    projectId,
    detail,
    ideasFailed: failed,
    qc,
    commands,
    photoHref: renewHref,
  });
  // The bar's download (#383). It belongs to the page: files go on being
  // saved while another of its screens is open, and the bar still says so.
  const download = useAdDownload(
    commands,
    passes && { readNow: passes.readNow, lists: passes.bar.lists }
  );
  // "The latest version is shown" is not true while it could not be read.
  const markProblem =
    passes?.unread && qcProblem?.code === 'ad_changed' ? null : qcProblem;
  // Done, or (S9) every ad made and being checked: nothing to point back to.
  const notice = firstBatch && !adsMade(firstBatch) && (
    <FirstBatchNotice
      href={firstBatchHref(current.slug, firstBatch.id)}
      stopped={batchStopped}
      retriesTogether={retryOffer !== null}
    />
  );

  if (isLoading)
    return (
      <div className="flex items-center gap-3 py-8" role="status">
        <span className="loading loading-spinner" aria-hidden="true" />
        <span className="text-sm">{t('ideas-loading')}</span>
      </div>
    );

  // While passing is checking, every mark reads the ideas again: one such
  // reading that fails leaves the ads and what is typed where they are, and
  // `passes.unread` says so (#382). Without ideas there is nothing to leave.
  const keptOnScreen = !!passes && !!detail?.ideas;
  if (!detail || !view || (failed && !keptOnScreen))
    return (
      <div className="space-y-3">
        <p className="text-sm">{t('ideas-problem')}</p>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void refresh()}
        >
          {t('ideas-retry')}
        </button>
      </div>
    );

  if (!detail.ideas)
    return (
      <div className="space-y-6">
        {notice}
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          {/* A stopped first batch is not preparing anything: the notice says what waits. */}
          {batchStopped ? (
            <div />
          ) : (
            <p
              className="text-sm text-gray-600 dark:text-gray-400"
              role="status"
            >
              {t('ideas-preparing')}
            </p>
          )}
          <ProductPanel
            understanding={detail.understanding}
            passed={ladder}
            passIsCheck={!!passes}
          />
        </div>
      </div>
    );

  async function toggleKept(item: IdeasAd) {
    setBusyAd(item.asset_version_id);
    setKeepProblem(null);
    try {
      await setKept(item.asset_version_id, !item.kept);
      void products.refresh();
    } catch (error) {
      setKeepProblem(
        error instanceof KeepFailed && error.problem
          ? KEEP_PROBLEM_COPY[error.problem.code]
            ? t(KEEP_PROBLEM_COPY[error.problem.code])
            : errorMessage(t, error.problem)
          : error instanceof KeepFailed && error.uncertain
            ? t('ideas-keep-uncertain')
            : t('ideas-keep-failed')
      );
    } finally {
      setBusyAd(null);
    }
  }

  async function passAd(item: IdeasAd) {
    setBusyAd(item.asset_version_id);
    setQcProblem(null);
    download.forget();
    try {
      if (passes) await passes.pass(item.asset_version_id);
      else
        await qc.record(item.asset_version_id, {
          decision: 'passed',
          reasons: [],
          note: '',
        });
    } catch (error) {
      setQcProblem({
        text: qcProblemCopy(t, error),
        code: error instanceof QcFailed ? error.problem?.code : undefined,
        adId: item.asset_version_id,
      });
    } finally {
      setBusyAd(null);
    }
  }

  const openEdit = (assetVersionId: string) => {
    setQcProblem(null);
    setScreen({ kind: 'edit', assetVersionId });
  };

  /** Where a passed ad that stays behind is settled; its photo is on another page. */
  const goToLeftOut = ({ id, goTo }: LeftOut) =>
    goTo === 'edit' ? openEdit(id) : focusOnCard(id, ['qcCheck', 'qcPass']);

  const nameOf = (assetVersionId: string) => {
    const item = detail.ads.find(
      (other) => other.asset_version_id === assetVersionId
    );
    return (item && placeOf(detail, item).headline) ?? t('ideas-ad-image');
  };

  const rejectAd = (
    item: IdeasAd,
    from: 'ideas' | 'check' | 'edit' = 'ideas'
  ) => {
    setQcProblem(null);
    setScreen({ kind: 'reject', assetVersionId: item.asset_version_id, from });
  };

  // The marks are being read, or could not be: no one can be passed or
  // rejected on a guess.
  const qcWaiting = ladder && (qc.isLoading || qc.failed);
  const answers = answersOf(detail.ideas.guiding_questions ?? [], picked, own);

  if (screen.kind === 'check')
    return (
      <CheckSheet
        projectId={projectId}
        detail={detail}
        commands={commands}
        settings={image.settings}
        profileHref={profileHref}
        onClose={() => setScreen({ kind: 'ideas' })}
        onEdit={(item) => openEdit(item.asset_version_id)}
        onDrop={(item) => (item.kept ? toggleKept(item) : undefined)}
        keepProblem={keepProblem}
        passedIds={ladder ? qc.passed : undefined}
        onReject={ladder ? (item) => rejectAd(item, 'check') : undefined}
      />
    );

  if (screen.kind === 'reject')
    return (
      <QcReject
        projectId={projectId}
        detail={detail}
        assetVersionId={screen.assetVersionId}
        commands={commands}
        image={image}
        record={
          passes
            ? (assetVersionId, body) => {
                download.forget();
                return passes.reject(assetVersionId, body);
              }
            : qc.record
        }
        busy={passes?.marking(screen.assetVersionId)}
        readAgain={failed ? passes?.unread?.readAgain : undefined}
        from={screen.from}
        onClose={() => {
          if (screen.from === 'ideas') setReturnTo(screen.assetVersionId);
          setScreen(
            screen.from === 'edit'
              ? { kind: 'edit', assetVersionId: screen.assetVersionId }
              : { kind: screen.from }
          );
        }}
      />
    );

  if (screen.kind === 'edit') {
    const editing = detail.ads.find(
      (item) => item.asset_version_id === screen.assetVersionId
    );
    const angle = detail.ideas.angles.find((a) => a.id === editing?.angle_id);
    // Beside the buttons of the ad it is about (#382): on a phone the bottom
    // of this page is far below them.
    const beside =
      passes && editing && markProblem?.adId === editing.asset_version_id
        ? markProblem.text
        : null;
    const below = ladder ? !beside && markProblem?.text : keepProblem;
    return (
      <div className="space-y-5">
        <EditAd
          projectId={projectId}
          detail={detail}
          assetVersionId={screen.assetVersionId}
          commands={commands}
          image={image}
          renewHref={renewHref}
          profileHref={profileHref}
          onClose={() => setScreen({ kind: 'ideas' })}
          onSwitch={openEdit}
          onToggleKept={(item) => void toggleKept(item)}
          qc={
            ladder
              ? {
                  markOf:
                    passes?.markOf ?? ((id) => qc.states.get(id) ?? UNCHECKED),
                  disabled: qcWaiting,
                  pass: editing && passes?.of(editing),
                  readNow: passes?.readNow,
                  problem: beside,
                  onPass: (item) => void passAd(item),
                  onReject: (item) => rejectAd(item, 'edit'),
                }
              : undefined
          }
          onAnotherTelling={(angleId) =>
            setTelling(telling === angleId ? null : angleId)
          }
          onEditClaim={(angleId) => {
            setClaimPanel({ angleId, panel: 'edit' });
            setScreen({ kind: 'ideas' });
          }}
        />
        {angle && telling === angle.id && (
          <div className="mx-auto max-w-5xl">
            <AddTelling
              angle={angle}
              open
              onOpenChange={(open) => setTelling(open ? angle.id : null)}
              detail={detail}
              commands={commands}
              answers={answers}
            />
          </div>
        )}
        {below && (
          <p className="text-sm text-red-700" role="alert">
            {below}
          </p>
        )}
      </div>
    );
  }

  const card = (slot: IdeaSlot) => {
    const pass = slot.kind === 'ad' ? passes?.of(slot.ad) : undefined;
    return (
      <AdCard
        key={slot.key}
        slot={slot}
        busy={
          pass?.busy ??
          (slot.kind === 'ad' && busyAd === slot.ad.asset_version_id)
        }
        onToggleKept={(item) => void toggleKept(item)}
        qc={
          ladder && slot.kind === 'ad'
            ? {
                mark:
                  pass?.mark ??
                  qc.states.get(slot.ad.asset_version_id) ??
                  UNCHECKED,
                disabled: qcWaiting,
                pass,
                onPass: (item) => void passAd(item),
                onReject: (item) => rejectAd(item),
              }
            : undefined
        }
        onEdit={(item) => openEdit(item.asset_version_id)}
        check={
          slot.kind === 'ad' && !passes ? checkView(slot.ad, detail) : undefined
        }
        language={detail.ad_language}
        renewHref={
          slot.kind === 'ad' &&
          (pass ? pass.renew : renewRestores(detail, slot.ad))
            ? renewHref
            : undefined
        }
        findings={slot.kind === 'ad' ? openFindings(slot.ad) : undefined}
        reconcileHref={
          slot.kind === 'uncertain' && slot.runId
            ? `/w/${current.slug}/generate/runs/${encodeURIComponent(slot.runId)}`
            : undefined
        }
        onChangeSettings={changeSettings}
        onRetry={retryOffer ? () => void retryImages() : undefined}
        retrying={retrying}
        retryHint={retryHint}
        retryLabel={
          retryOffer && costsMore(retryOffer.additional_cost)
            ? t('ideas-ad-retry-cost', {
                cost: costLabel(i18n.language, retryOffer.additional_cost),
              })
            : undefined
        }
        makeAction={
          batchEnded &&
          (slot.kind === 'failed' || slot.kind === 'not_made') &&
          slot.combinationId && (
            <MakeAd
              combinationId={slot.combinationId}
              failed={slot.kind === 'failed'}
              commands={commands}
              image={image}
              revision={detail.revision}
              // The card already offers it when it knows the reason.
              onChangeSettings={
                slot.kind === 'failed' && slot.reason
                  ? undefined
                  : changeSettings
              }
            />
          )
        }
      />
    );
  };

  // What "Check N ads" counts: a rejected image, or one to make again, asks
  // for no check (#401).
  const markOf =
    passes?.markOf ?? ((id: string) => qc.states.get(id) ?? UNCHECKED);
  const unchecked = detail.ads.some(
    (item) =>
      checkView(item, detail) === 'unchecked' &&
      checkLeadsOn(item, markOf(item.asset_version_id).state === 'rejected')
  );
  const call = detail.latest_call;
  const addingNow =
    call?.addition && (call.state === 'queued' || call.state === 'running');
  const additionFailed = call?.addition && call.state === 'failed';

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-xl font-bold sm:text-2xl">
          {t('ideas-title', {
            count: view.adCount,
            claims: view.claims.length,
          })}
        </h2>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t(
            passes
              ? 'review-notice'
              : ladder
                ? 'ideas-intro-passed'
                : 'ideas-intro'
          )}
        </p>
        {view.makingCount > 0 && (
          <p className="text-sm text-gray-600 dark:text-gray-400" role="status">
            {t('ideas-making', { count: view.makingCount })}
          </p>
        )}
        {firstBatchChecking(detail) && (
          <p className="text-sm text-gray-600 dark:text-gray-400" role="status">
            {t('ideas-batch-checking')}
          </p>
        )}
        {addingNow && (
          <p className="text-sm text-gray-600 dark:text-gray-400" role="status">
            {t(`ideas-adding-${call!.addition!.kind}`)}
          </p>
        )}
        {additionFailed && (
          <p className="text-sm text-red-700 dark:text-red-300" role="alert">
            {additionFailure(t, call?.error_code)}
          </p>
        )}
      </div>

      {notice}

      <div className="flex flex-wrap items-start gap-3">
        <AddClaim detail={detail} commands={commands} answers={answers} />
        <button
          type="button"
          className={BUTTON}
          aria-expanded={uploading}
          onClick={() => setUploading((open) => !open)}
        >
          {t('upload-open')}
        </button>
      </div>
      {uploading && (
        <UploadOwnImage
          detail={detail}
          commands={commands}
          passed={ladder}
          passIsCheck={!!passes}
          onClose={() => setUploading(false)}
        />
      )}

      {unchecked && batchEnded && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm dark:border-gray-700 dark:bg-gray-900">
          <p className="min-w-0 flex-1 basis-60">
            {t(passes ? 'review-unchecked-hint' : 'ideas-unchecked-hint')}
          </p>
          <ChecksButton
            projectId={projectId}
            detail={detail}
            commands={commands}
          />
        </div>
      )}

      <a
        href={`#${PRODUCT_PANEL_ID}`}
        className={classNames(
          'flex min-h-11 items-center rounded-lg border px-3 text-sm lg:hidden',
          passes
            ? 'border-gray-200 bg-gray-50 font-medium underline dark:border-gray-700 dark:bg-gray-900'
            : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200'
        )}
      >
        {t(passes ? 'ideas-panel-jump-pass' : 'ideas-panel-jump')}
      </a>

      {view.withoutPhotoCount > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm dark:border-gray-700 dark:bg-gray-900">
          <p className="min-w-0 flex-1 basis-60">{t('ideas-no-photo-hint')}</p>
          <GuardedLink
            href={`${profileHref}#${ADD_PHOTO_ANCHOR}`}
            className="btn btn-sm min-h-11"
          >
            {t('ideas-no-photo-action')}
          </GuardedLink>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-5">
          {view.claims.map((group) => {
            const angle = detail.ideas!.angles.find((a) => a.id === group.key);
            return (
              <ClaimSection
                key={group.key}
                group={group}
                card={card}
                rounds={latestTestRounds(
                  claimResults.find((c) => c.angle_id === group.key)?.rounds
                )}
                more={
                  angle && (
                    <>
                      <AddTelling
                        angle={angle}
                        explain={false}
                        open={telling === angle.id}
                        onOpenChange={(open) =>
                          setTelling(open ? angle.id : null)
                        }
                        detail={detail}
                        commands={commands}
                        answers={answers}
                      />
                      {/* While the first batch still makes ads it holds the
                          claims as they were confirmed (#224). */}
                      {batchEnded && (
                        <ClaimMenu
                          angle={angle}
                          number={group.number}
                          detail={detail}
                          commands={commands}
                          passed={ladder}
                          passIsCheck={!!passes}
                          panel={
                            claimPanel?.angleId === angle.id
                              ? claimPanel.panel
                              : null
                          }
                          onPanelChange={(panel) =>
                            setClaimPanel(
                              panel ? { angleId: angle.id, panel } : null
                            )
                          }
                        />
                      )}
                    </>
                  )
                }
              />
            );
          })}
          {view.earlier.length > 0 && (
            <EarlierSection slots={view.earlier} card={card} passed={ladder} />
          )}
        </div>
        <div className="min-w-0 space-y-4">
          <ProductPanel
            understanding={detail.understanding}
            passed={ladder}
            passIsCheck={!!passes}
          />
          <ImageSettingsPanel image={image} openRequest={settingsAsked} />
          <GuidingQuestions
            questions={detail.ideas.guiding_questions ?? []}
            picked={picked}
            own={own}
            onPick={(id, values) => setPicked({ ...picked, [id]: values })}
            onOwn={(id, text) => setOwn({ ...own, [id]: text })}
          />
        </div>
      </div>
      {/* Last on the page, so it stays at the bottom of the screen past the
          facts too, where a phone shows them (design §5.8). */}
      {ladder ? (
        <QcBar
          counts={passes?.bar.counts ?? qc.counts}
          problem={markProblem?.text ?? null}
          unread={passes?.unread}
          loading={qc.isLoading || !!passes?.bar.reading}
          failed={qc.failed}
          onRetry={() => void qc.refresh()}
          onDownload={() => {
            setQcProblem(null);
            if (passes) void download.download(passes.bar.ready);
            else setScreen({ kind: 'check' });
          }}
          testHref={takeToTestHref(current.slug, product.productId)}
          leaving={
            passes
              ? {
                  ...passes.bar,
                  download,
                  nameOf,
                  photoHref: renewHref,
                  onGoTo: goToLeftOut,
                }
              : undefined
          }
        />
      ) : (
        <KeptBar
          keptCount={view.keptCount}
          problem={keepProblem}
          onCheck={() => setScreen({ kind: 'check' })}
          testHref={takeToTestHref(current.slug, product.productId)}
        />
      )}
    </div>
  );
}

/**
 * Brings an ad's card into view, with the focus on the first of these buttons
 * that is there and can be pressed. A card that is gone leaves the page as it is.
 */
function focusOnCard(
  assetVersionId: string,
  buttons: readonly ('qcReject' | 'qcCheck' | 'qcPass')[]
) {
  const found = buttons.flatMap((name) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(
      (element) => element.dataset[name] === assetVersionId
    )
  );
  const button = found.find((element) => !element.disabled) ?? found[0];
  if (!button) return;
  if (typeof button.scrollIntoView === 'function')
    button.scrollIntoView({ block: 'center' });
  button.focus();
}

/**
 * Makes one ad's image (#200, #201): one never made (a new claim or way of
 * telling), or one that failed outside the first batch -- the same
 * generation draft previewed and submitted again. Two clicks: the first asks
 * what it costs at most, the second carries that maximum and starts it.
 */
function MakeAd({
  combinationId,
  failed,
  commands,
  image,
  revision,
  onChangeSettings,
}: {
  combinationId: string;
  failed: boolean;
  commands: IdeasCommands;
  image: UseImageSettings;
  revision: number;
  /** Opens the image settings, offered when the chosen supplier refuses this picture's text (#377). */
  onChangeSettings?: () => void;
}) {
  const settings = image.settings;
  const { t } = useTranslation('ideas');
  const paid = usePaidImage(commands);
  const refusedText =
    paid.phase.kind === 'problem' &&
    paid.phase.problem?.code === 'prompt_handle_not_supported';
  return (
    <>
      <PaidImageAction
        paid={paid}
        startLabel={failed ? t('make-retry') : t('make-start')}
        confirmLabel={(cost) =>
          failed
            ? t('make-retry-confirm', { cost })
            : t('make-confirm', { cost })
        }
        disabled={!settings}
        onStart={() =>
          settings &&
          void paid.quote(() =>
            commands.draftFor(
              combinationId,
              image.candidates(revision, combinationId),
              image.prepared
            )
          )
        }
      />
      {refusedText && onChangeSettings && (
        // The refusal says "pick another supplier": this is where.
        <button
          type="button"
          className="btn btn-sm min-h-11"
          onClick={onChangeSettings}
        >
          {t('settings-change')}
        </button>
      )}
    </>
  );
}

/**
 * The product's first batch is still on its way, or stopped and waits for
 * the user (#195): a line and a link to its progress page, where every stop
 * says what to do.
 */
function FirstBatchNotice({
  href,
  stopped,
  retriesTogether,
}: {
  href: string;
  stopped: boolean;
  retriesTogether: boolean;
}) {
  const { t } = useTranslation('ideas');
  return (
    <div
      className={
        stopped
          ? 'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200'
          : 'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm dark:border-gray-700 dark:bg-gray-900'
      }
      data-testid="ideas-first-batch"
    >
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <p>{stopped ? t('ideas-batch-stopped') : t('ideas-batch-running')}</p>
        {retriesTogether && <p>{t('ideas-batch-retry-together')}</p>}
      </div>
      <GuardedLink href={href} className="btn btn-sm min-h-11">
        {stopped ? t('ideas-batch-sort-out') : t('ideas-batch-progress')}
      </GuardedLink>
    </div>
  );
}

const SECTION =
  'space-y-4 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900 sm:p-5';
const AD_GRID = 'grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4';

/** The rounds of the newest test that had the claim, newest first (the server's order). */
function latestTestRounds(rounds: MarketingClaimResult['rounds'] = []) {
  return rounds.filter((r) => r.test_id === rounds[0].test_id);
}

function ClaimSection({
  group,
  card,
  more,
  rounds = [],
}: {
  group: ClaimGroup;
  card: (slot: IdeaSlot) => JSX.Element;
  more?: ReactNode;
  /** The ladder rounds this claim reached (test ladder, switch on). */
  rounds?: MarketingClaimResult['rounds'];
}) {
  const { t } = useTranslation('ideas');
  const id = useId();
  return (
    <section aria-labelledby={`${id}-n ${id}-t`} className={SECTION}>
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <p
            id={`${id}-n`}
            className="w-fit rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-semibold text-gray-700 dark:bg-gray-800 dark:text-gray-300"
          >
            {t('ideas-claim-label', { number: group.number })}
          </p>
          {rounds.map((r) => (
            <span
              key={r.round_id}
              data-testid="ideas-claim-round"
              className={classNames(
                'w-fit rounded-full px-2.5 py-0.5 text-xs font-semibold',
                r.outcome === 'won'
                  ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200'
                  : 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300'
              )}
            >
              {t(`ideas-claim-round-${r.outcome ?? 'pending'}`, {
                ordinal: r.ordinal,
              })}
            </span>
          ))}
        </div>
        <h3 id={`${id}-t`} className="text-lg font-bold leading-snug">
          {group.proposition}
        </h3>
        {group.competitors && (
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {t(`ideas-competitors-${group.competitors}`)}
          </p>
        )}
        <details className="text-sm">
          <summary className="min-h-11 cursor-pointer py-2 text-gray-700 dark:text-gray-300 sm:min-h-0">
            {t('ideas-claim-why')}
          </summary>
          <p className="text-gray-600 dark:text-gray-400">{group.rationale}</p>
        </details>
      </div>
      <div className={AD_GRID}>{group.slots.map(card)}</div>
      {more}
    </section>
  );
}

function EarlierSection({
  slots,
  card,
  passed,
}: {
  slots: IdeaSlot[];
  card: (slot: IdeaSlot) => JSX.Element;
  passed?: boolean;
}) {
  const { t } = useTranslation('ideas');
  const title = useId();
  return (
    <section aria-labelledby={title} className={SECTION}>
      <div className="space-y-1">
        <h3 id={title} className="text-lg font-bold">
          {t('ideas-earlier-title')}
        </h3>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t(
            passed
              ? 'ideas-earlier-description-passed'
              : 'ideas-earlier-description'
          )}
        </p>
      </div>
      <div className={AD_GRID}>{slots.map(card)}</div>
    </section>
  );
}

/**
 * "N kept" stays at the bottom of the screen (design §5.8). Its buttons take
 * the kept ads to a test (ADR 0019, #256) or lead to the check before
 * downloading only the images (#201). With nothing kept neither can be used
 * (design §5.3).
 */
function KeptBar({
  keptCount,
  problem,
  onCheck,
  testHref,
}: {
  keptCount: number;
  problem: string | null;
  onCheck: () => void;
  testHref: string;
}) {
  const { t } = useTranslation('ideas');
  return (
    <div
      className="sticky bottom-0 z-10 -mx-4 space-y-2 border-t border-gray-800 bg-gray-900 px-4 py-3 text-white sm:mx-0 sm:rounded-xl sm:border sm:px-5"
      data-testid="ideas-kept-bar"
    >
      {problem && (
        <p className="text-sm text-red-200" role="alert">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-base font-semibold">
            {t('ideas-kept-count', { count: keptCount })}
          </p>
          <p className="text-sm text-gray-300">
            {keptCount === 0 ? t('ideas-kept-none-hint') : t('ideas-kept-hint')}
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-3 sm:w-auto">
          <button
            type="button"
            className="min-h-12 flex-1 rounded-lg border border-gray-500 px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
            disabled={keptCount === 0}
            onClick={onCheck}
          >
            {t('ideas-download-images')}
          </button>
          {keptCount > 0 ? (
            <GuardedLink
              href={testHref}
              className="flex min-h-12 flex-1 items-center justify-center rounded-lg bg-white px-5 text-sm font-semibold text-gray-900 sm:flex-none"
              data-testid="ideas-take-to-test"
            >
              {t('ideas-take-to-test')}
            </GuardedLink>
          ) : (
            <button
              type="button"
              className="min-h-12 flex-1 rounded-lg bg-white px-5 text-sm font-semibold text-gray-900 disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
              disabled
            >
              {t('ideas-take-to-test')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
