import type { ChecksQuote, ImageQuote } from '@/hooks/ideas/useIdeasCommands';
import { oneCheckName, type PaidStarts } from '@/hooks/ideas/usePaidStarts';
import {
  problemParams,
  type TestCommandOutcome,
} from '@/hooks/tests/useTestStart';
import type { DomainGateway } from '@/lib/domain-client/gateway';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import {
  beingChecked,
  leftToCheck,
  type IdeasAd,
  type IdeasDetail,
} from '@/lib/ideas/ideas-view';
import type { GenerationQuote } from '@/lib/tests/ladder-next';
import { LadderSpend } from '@/lib/tests/ladder-spend';

type Preview = components['schemas']['GenerationPreviewDetail'];
type StartedImage = components['schemas']['IdeasImageStarted'];

/** Why a checks quote has nothing left to start. */
export const CHECKS_TAKEN = new Set(['nothing_to_check', 'checks_in_progress']);

/** The pass these steps belong to: what was clicked, and how it asks. */
export interface CheckedPass {
  /** The clicked button's quote, and the ideas as the page showed them. */
  clicked: GenerationQuote;
  before: IdeasDetail;
  slug: string;
  projectId: string;
  gateway: DomainGateway;
  paid: PaidStarts;
  /** The name of the checks of all ads, which the ideas page shares. */
  checksName: string;
  /** A read's answer, or it stops the pass. */
  answer: <T>(send: () => Promise<{ kind: string }>) => Promise<T>;
  /** A command's answer, or it stops the pass. */
  settle: <T>(outcome: TestCommandOutcome<T>) => T;
  /** What stops the pass, with this code to say why. */
  stop: (code: string) => Error;
  readIdeas: () => Promise<IdeasDetail>;
  /** Of every ad, or of the one named. */
  quoteChecks: (assetVersionId?: string) => Promise<ChecksQuote>;
  /** A start nobody answered, sent again as it was; null when there is none. */
  sendAgain: (identity: string) => Promise<{ data: unknown } | null>;
}

const newestCheck = (ad: IdeasAd) => ad.check?.id ?? null;

/**
 * The steps of a `useLadderMake` pass that differ while passing is checking
 * (design 2026-12-18 §5.8, #383): each picture is started together with its
 * automatic check, under one quote of both, and checks are then started only
 * for the ads that had none coming. Neither goes beyond the clicked quote.
 */
export function checkedPictures(pass: CheckedPass) {
  const { answer, gateway, paid, projectId, quoteChecks, settle, slug } = pass;
  const executionMode = pass.clicked.execution_mode;
  const spend = new LadderSpend(pass.clicked);

  /** The pictures this click pays for: the run that makes each, its quote. */
  const ordered: { runId: string; quote: ImageQuote }[] = [];
  const tookPicture = (quote: ImageQuote, data: unknown) => {
    spend.tookPicture(quote);
    const { generation_run_id: runId } = data as StartedImage;
    ordered.push({ runId, quote });
  };

  /**
   * Starts one picture together with its check. Neither may cost more than
   * the button said; one that nobody can check could not be passed, so it is
   * not made. A quote that changed on the way is read once more.
   */
  const startPicture = async (identity: string, preview: Preview) => {
    for (let again = false; ; again = true) {
      const now = await answer<ImageQuote>(() =>
        gateway.getMarketingIdeasImageQuote({
          workspaceSlug: slug,
          projectId,
          previewId: preview.id,
        })
      );
      if (!now.check_included)
        throw pass.stop(now.check_unavailable_reason ?? 'checks_unavailable');
      if (!spend.allowsPicture(now)) throw pass.stop('image_quote_changed');
      const outcome = await paid.start<StartedImage>(
        identity,
        (action) =>
          gateway.startMarketingIdeasImage({
            workspaceSlug: slug,
            actionInstanceId: action,
            ifMatch: preview.draft_revision,
            projectId,
            body: {
              preview_id: preview.id,
              preview_hash: preview.preview_hash,
              quote_hash: now.quote_hash,
            },
          }),
        undefined,
        now
      );
      if (
        !again &&
        outcome.kind === 'refused' &&
        outcome.problem.code === 'image_quote_changed'
      )
        continue;
      tookPicture(now, settle(outcome));
      return;
    }
  };

  const shown = new Map(pass.before.ads.map((ad) => [ad.asset_version_id, ad]));
  /** The ads made for this click, each with the quote it was ordered under. */
  let own: Map<string, ImageQuote> | null = null;
  const ownAds = async () => {
    const found = new Map<string, ImageQuote>();
    for (const { runId, quote } of ordered) {
      const page = await answer<{
        items: { bound_asset_version_id?: string | null }[];
      }>(() => gateway.listGenerationRunItems({ workspaceSlug: slug, runId }));
      for (const { bound_asset_version_id: id } of page.items)
        if (id) found.set(id, quote);
    }
    return found;
  };
  /**
   * The ads of a checks quote this click pays for: those the page showed
   * unchecked at the click, as long as nobody has checked them since, and its
   * own pictures whose ordered check could not start. Not its own ones whose
   * check failed: that one was agreed to, and paid for, once. And not what
   * others have added since.
   */
  const oursOf = async (now: ChecksQuote): Promise<IdeasAd[]> => {
    if (now.asset_version_ids.length === 0) return [];
    // Read after the quote, so it knows of every check the quote does.
    const { ads } = await pass.readIdeas();
    const named = ads.filter((ad) =>
      now.asset_version_ids.includes(ad.asset_version_id)
    );
    const neverChecked = (ad: IdeasAd) => !ad.check && !beingChecked(ad);
    if (named.some((ad) => !shown.has(ad.asset_version_id) && neverChecked(ad)))
      own ??= await ownAds();
    return named.filter((ad) => {
      const then = shown.get(ad.asset_version_id);
      return then
        ? leftToCheck(then) && newestCheck(then) === newestCheck(ad)
        : neverChecked(ad) && own?.has(ad.asset_version_id);
    });
  };
  /** The checks ordered with these ads could not start, so cost nothing. */
  const givenBack = new Set<string>();
  const giveBack = (ours: IdeasAd[]) => {
    for (const { asset_version_id: id } of ours) {
      const quote = own?.get(id);
      if (!quote || givenBack.has(id)) continue;
      givenBack.add(id);
      spend.giveBack(quote);
    }
  };

  const hold = (now: ChecksQuote) => {
    if (!spend.allowsChecks(now)) throw pass.stop('checks_quote_changed');
  };
  let changedOnce = false;
  let started = false;
  /** The server's last word on what is left: there is nothing to check. */
  let nothing = false;
  /**
   * Starts what a checks quote counts, of all of these ads or of the one
   * named. False when the quote changed on the way: it is read once more.
   */
  const startChecks = async (
    now: ChecksQuote,
    ads: IdeasAd[],
    assetVersionId?: string
  ): Promise<boolean> => {
    hold(now);
    const outcome = await paid.start<unknown>(
      assetVersionId
        ? oneCheckName(now.quote_hash, assetVersionId)
        : pass.checksName,
      (action) =>
        gateway.startMarketingIdeasChecks({
          workspaceSlug: slug,
          actionInstanceId: action,
          projectId,
          body: {
            execution_mode: executionMode,
            quote_hash: now.quote_hash,
            ...(assetVersionId ? { asset_version_id: assetVersionId } : {}),
          },
        })
    );
    if (outcome.kind === 'uncertain')
      paid.loseChecks(ads, now.quote_hash, !assetVersionId);
    if (outcome.kind === 'refused') {
      const { problem } = outcome;
      if (problem.code === 'checks_quote_changed' && !changedOnce) {
        changedOnce = true;
        return false;
      }
      const reason = problemParams<{ reason?: string }>(problem)?.reason;
      if (
        problem.code === 'checks_unavailable' &&
        CHECKS_TAKEN.has(reason ?? '')
      ) {
        nothing = reason === 'nothing_to_check';
        return true;
      }
    }
    settle(outcome);
    started = true;
    spend.tookChecks(now);
    return true;
  };
  /** Whether a quote can be started; not when it has nothing left. */
  const startable = (now: ChecksQuote): boolean => {
    if (now.available) return now.quantity > 0;
    const reason = now.unavailable_reason ?? 'checks_unavailable';
    if (CHECKS_TAKEN.has(reason)) return false;
    throw pass.stop(reason);
  };
  /** Its own check was sent before, and nobody answered. */
  const sentAlone = ({ asset_version_id: id }: IdeasAd) => {
    const lost = paid.lostChecks.get(id);
    return (
      lost !== undefined &&
      !lost.withOthers &&
      paid.get(oneCheckName(lost.hash, id)) !== undefined
    );
  };

  /** Whether all of them were started, or need not be. */
  const startOneByOne = async (ours: IdeasAd[]): Promise<boolean> => {
    const quoted: { ad: IdeasAd; one: ChecksQuote }[] = [];
    for (const ad of ours)
      quoted.push({ ad, one: await quoteChecks(ad.asset_version_id) });
    // Read after the quotes: one that was checked since is under another
    // check now, and that one was not agreed to. A change after this read
    // changes its quote, which the server then refuses.
    const { ads } = await pass.readIdeas();
    const newest = new Map(
      ads.map((ad) => [ad.asset_version_id, newestCheck(ad)])
    );
    for (const { ad, one } of quoted) {
      const { asset_version_id: id } = ad;
      if (newest.get(id) !== newestCheck(ad) || !startable(one)) continue;
      if (!(await startChecks(one, [ad], id))) return false;
    }
    return true;
  };

  /**
   * The checks no picture of this pass brought along: under one quote when it
   * counts no other ad, else one ad at a time. Says whether any was started,
   * and whether the server had nothing to check.
   */
  const checkWhatIsLeft = async () => {
    for (;;) {
      const now = await quoteChecks();
      nothing = now.unavailable_reason === 'nothing_to_check';
      const ours = await oursOf(now);
      giveBack(ours);
      if (ours.length === 0) break;
      const whole = ours.length === now.asset_version_ids.length;
      if (whole && paid.get(pass.checksName)) {
        if (!startable(now)) break;
        hold(now);
        const again = await pass.sendAgain(pass.checksName);
        started ||= again !== null;
        // Another quote than before: they were taken only now, and were the
        // checks this button counts.
        if (again && (await quoteChecks()).quote_hash !== now.quote_hash) break;
      }
      const done =
        whole && !ours.some(sentAlone)
          ? !startable(now) || (await startChecks(now, ours))
          : await startOneByOne(ours);
      if (done) break;
    }
    return { started, nothing };
  };

  return {
    allowsDrafting: (maximum: string) => spend.allowsDrafting(maximum),
    startPicture,
    /** A picture sent again was taken only now, so this click pays for it. */
    tookPicture,
    /** Whether the click pays for a picture that is on its way. */
    hasOrdered: () => ordered.length > 0,
    checkWhatIsLeft,
  };
}
