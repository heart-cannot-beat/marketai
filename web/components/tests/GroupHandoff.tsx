import { useId, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import classNames from 'classnames';
import { useTranslation } from 'next-i18next';
import { AdThumbnail } from '@/components/ideas/AdCard';
import { BUTTON, PRIMARY } from '@/components/ideas/PaidImageAction';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { useRunner } from '@/hooks/tests/useTestStart';
import { useDomainGateway } from '@/lib/domain-client/gateway-provider';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { ProblemDetails } from '@/lib/domain-client/result-types';
import { errorMessage } from '@/lib/i18n/domain-errors';
import { dayLabel, moneyLabel } from '@/lib/tests/take-to-test';

type Schemas = components['schemas'];
type Options = Schemas['EvidenceHandoffOptions'];
type Group = Schemas['EvidenceGroupOption'];
type Body = Schemas['ConfirmGroupHandoff'];

const FIELD =
  'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 text-sm dark:border-gray-600 dark:bg-gray-900';
/** The choice that opens the short form instead of naming an offer. */
const NEW_OFFER = 'new';

/** A region or currency code as the reader's language names it; the code itself where it has no name. */
function nameOf(lang: string, type: 'region' | 'currency', code: string) {
  try {
    return new Intl.DisplayNames([lang], { type }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * "Hand off to localization" on the test page (ads-first step 3 design
 * §5.4, §5.5, #420): one block for each group of a round that met the goal by
 * orders. The images that may go are ticked; one that may not says why. The
 * offer is chosen from those that fit or, when there is none, typed into the
 * short form by an Owner; one confirmation publishes it and hands the images
 * off. An image already handed off says so and links to localization; one
 * whose handoff no longer stands says why and can be confirmed again.
 * Everything shown is the server's read of the round.
 */
export function GroupHandoff({
  roundId,
  currency,
  stamp,
}: {
  roundId: string;
  currency: string;
  /** What the page knows of the round's result: a change reads the options again. */
  stamp: string;
}) {
  const { t } = useTranslation('tests');
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const options = useSWR<Options, ProblemDetails | Error>(
    ['group-handoff', current.workspaceId, roundId, stamp],
    async () => {
      const result = await gateway.getMarketingEvidenceHandoff({
        workspaceSlug: current.slug,
        roundId,
      });
      if (result.kind === 'ok') return result.data.data;
      throw 'problem' in result ? result.problem : new Error('unreadable');
    }
  );

  if (options.error && !options.data)
    return (
      <div className="space-y-2" data-testid="group-handoff-problem">
        <p className="text-sm" role="alert">
          {t('handoff-load-problem')}
        </p>
        <button
          type="button"
          className={BUTTON}
          onClick={() => void options.mutate()}
        >
          {t('take-retry')}
        </button>
      </div>
    );
  if (!options.data) return null;

  return (
    <>
      {options.data.groups.map((group) => (
        <GroupBlock
          key={group.id}
          roundId={roundId}
          currency={currency}
          options={options.data!}
          group={group}
          refresh={async () => {
            await options.mutate();
          }}
        />
      ))}
    </>
  );
}

function GroupBlock({
  roundId,
  currency,
  options,
  group,
  refresh,
}: {
  roundId: string;
  currency: string;
  options: Options;
  group: Group;
  refresh: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation('tests');
  const lang = i18n.language;
  const id = useId();
  const { current } = useWorkspace();
  const gateway = useDomainGateway();
  const run = useRunner();
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [choice, setChoice] = useState('');
  const [sku, setSku] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [variant, setVariant] = useState('');
  const [validTo, setValidTo] = useState('');
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [uncertainFor, setUncertainFor] = useState<string | null>(null);

  // An image is handed off while one of its handoffs stands; one whose
  // handoffs all stopped standing needs confirming again, for the reason of
  // the latest (the read lists them oldest first).
  const records = new Map<string, Options['existing']>();
  for (const record of options.existing)
    records.set(record.asset_version_id, [
      ...(records.get(record.asset_version_id) ?? []),
      record,
    ]);
  const ads = group.assets.map((asset) => {
    const own = records.get(asset.asset_version_id) ?? [];
    const standing = own.find((record) => record.current);
    const lapsed = standing ? undefined : own[own.length - 1];
    return {
      ...asset,
      standing,
      lapsed,
      selectable: options.source_accepted && asset.available && !standing,
    };
  });
  const selectable = ads.filter((ad) => ad.selectable);
  const selected = selectable
    .filter((ad) => !unticked.has(ad.asset_version_id))
    .map((ad) => ad.asset_version_id);
  const handed = ads.filter((ad) => ad.standing).length;

  const form = options.offer_form;
  const mayPublish = Boolean(form) && options.can_publish_offer;
  // A choice stands only while the round still offers it: an offer that
  // stopped fitting, or a form the reader may no longer fill, is no choice.
  const chosen =
    choice === NEW_OFFER
      ? mayPublish
      : options.offers.some((offer) => offer.id === choice);
  // One offer that fits is chosen already; with none, an Owner types the form.
  const picked = chosen
    ? choice
    : options.offers.length === 1
      ? options.offers[0].id
      : options.offers.length === 0 && mayPublish
        ? NEW_OFFER
        : '';
  const count = Number(quantity);
  const formReady =
    sku.trim().length > 0 && Number.isInteger(count) && count >= 1;
  const offerReady = picked === NEW_OFFER ? formReady : picked !== '';

  // What a confirmation would send, or nothing while it is incomplete.
  const body: Body | null =
    options.evaluation_id && selected.length > 0 && offerReady
      ? {
          evaluation_id: options.evaluation_id,
          asset_version_ids: selected,
          confirms_tested_context: true,
          ...(picked === NEW_OFFER
            ? {
                offer: {
                  sku: sku.trim(),
                  quantity: count,
                  variant_label: variant.trim() || null,
                  valid_to: validTo || null,
                },
              }
            : { offer_version_id: picked }),
        }
      : null;
  // The tick confirms exactly what is on the screen: any change to it, by
  // the reader or by the round being read again, asks for the tick again.
  const shown = JSON.stringify([
    picked,
    selected,
    picked === NEW_OFFER ? [sku, quantity, variant, validTo] : null,
  ]);
  const confirmed = confirmedFor === shown;
  const identity = body
    ? `${roundId}:${options.revision}:${JSON.stringify(body)}`
    : null;
  // A command whose answer never came is sent again as it was, under the
  // same key, so nothing is written twice. Until it is answered what it
  // sends cannot be changed: a changed short form would be a second offer.
  const uncertain = identity !== null && uncertainFor === identity;
  const locked = busy || uncertain;
  const ready = body !== null && confirmed && !busy;

  const reset = () => setProblem(null);

  async function confirm() {
    if (!ready || !body || !identity) return;
    setBusy(true);
    setProblem(null);
    const outcome = await run(identity, (action) =>
      gateway.confirmMarketingGroupHandoff({
        workspaceSlug: current.slug,
        roundId,
        expectedRevision: options.revision,
        actionInstanceId: action,
        body,
      })
    );
    if (outcome.kind === 'done') {
      setConfirmedFor(null);
      setUncertainFor(null);
      setChoice('');
      setSku('');
      setQuantity('1');
      setVariant('');
      setValidTo('');
    } else if (outcome.kind === 'refused') {
      setProblem(outcome.problem);
      setConfirmedFor(null);
      setUncertainFor(null);
    } else setUncertainFor(identity);
    // Whatever the answer, read the round again: a refusal may be about what
    // the page showed, and a command with no answer may have been written.
    await refresh();
    setBusy(false);
  }

  const reason = (code: string | null | undefined, params: unknown) =>
    errorMessage(t, {
      code,
      params: (params ?? undefined) as Record<string, unknown> | undefined,
    });

  return (
    <section
      className="min-w-0 space-y-3 rounded-lg border border-gray-300 p-3 text-sm dark:border-gray-600"
      aria-labelledby={`${id}-title`}
      data-testid="group-handoff"
    >
      <div className="space-y-1">
        <h4 id={`${id}-title`} className="break-words font-semibold">
          {t('handoff-title', { name: group.name })}
        </h4>
        {handed > 0 && (
          <p role="status" data-testid="handoff-done">
            {t('handoff-done', { count: handed })}
          </p>
        )}
      </div>

      {!options.source_accepted ? (
        <p data-testid="handoff-source-not-accepted">
          {t('handoff-source-not-accepted')}
        </p>
      ) : (
        <>
          <ul role="list" className="space-y-3">
            {ads.map((ad) => (
              <li
                key={ad.asset_version_id}
                className="flex min-w-0 items-start gap-3"
                data-testid="handoff-ad"
              >
                <input
                  id={`${id}-${ad.asset_version_id}`}
                  type="checkbox"
                  className="mt-3 size-5 shrink-0"
                  checked={selected.includes(ad.asset_version_id)}
                  disabled={!ad.selectable || locked}
                  onChange={(event) => {
                    const next = new Set(unticked);
                    if (event.target.checked) next.delete(ad.asset_version_id);
                    else next.add(ad.asset_version_id);
                    setUnticked(next);
                    reset();
                  }}
                />
                <AdThumbnail
                  versionId={ad.asset_version_id}
                  alt={ad.label}
                  size="xs"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <label
                    htmlFor={`${id}-${ad.asset_version_id}`}
                    className="block break-words font-semibold"
                  >
                    {ad.label}
                  </label>
                  <p className="break-words text-gray-600 dark:text-gray-400">
                    {[
                      ad.spend != null
                        ? t('ladder-result-spend', {
                            spend: moneyLabel(lang, ad.spend, currency),
                          })
                        : null,
                      ad.purchases != null
                        ? t('run-result-orders', {
                            count: Number(ad.purchases),
                            orders: ad.purchases,
                          })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {ad.standing && (
                    <p className="break-words">
                      {t('handoff-ad-handed')}{' '}
                      <Link
                        className="font-semibold underline"
                        href={`/w/${current.slug}/localization?source=${ad.standing.decision_id}`}
                      >
                        {t('handoff-open-localization')}
                      </Link>
                    </p>
                  )}
                  {ad.lapsed && (
                    <p className="break-words" data-testid="handoff-reconfirm">
                      {t('handoff-ad-reconfirm', {
                        reason: reason(ad.lapsed.reason, ad.lapsed.params),
                      })}
                    </p>
                  )}
                  {!ad.available && (
                    <p
                      className="break-words"
                      data-testid="handoff-unavailable"
                    >
                      {t('handoff-ad-unavailable', {
                        reason: reason(ad.reason, ad.params),
                      })}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {ads.length > 1 && (
            <p className="text-gray-600 dark:text-gray-400">
              {t('handoff-group-note')}
            </p>
          )}

          {selectable.length > 0 && (
            <>
              <div className="space-y-2">
                <h5 className="font-semibold">{t('handoff-offer-heading')}</h5>
                {options.offers.length > 0 && (
                  <fieldset className="space-y-2">
                    <legend className="sr-only">
                      {t('handoff-offer-heading')}
                    </legend>
                    {options.offers.map((offer) => (
                      <label
                        key={offer.id}
                        className="flex min-h-11 items-start gap-2"
                      >
                        <input
                          type="radio"
                          className="mt-1 size-5 shrink-0"
                          name={`${id}-offer`}
                          checked={picked === offer.id}
                          disabled={locked}
                          onChange={() => {
                            setChoice(offer.id);
                            reset();
                          }}
                        />
                        <span className="min-w-0 break-words">
                          <span className="font-semibold">{offer.label}</span>
                          <span className="block text-gray-600 dark:text-gray-400">
                            {[
                              offer.item?.sku
                                ? t('handoff-offer-item', {
                                    sku: String(offer.item.sku),
                                    quantity: Number(offer.item.quantity ?? 1),
                                  })
                                : null,
                              offer.landing_page,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </span>
                      </label>
                    ))}
                    {mayPublish && (
                      <label className="flex min-h-11 items-start gap-2">
                        <input
                          type="radio"
                          className="mt-1 size-5 shrink-0"
                          name={`${id}-offer`}
                          checked={picked === NEW_OFFER}
                          disabled={locked}
                          onChange={() => {
                            setChoice(NEW_OFFER);
                            reset();
                          }}
                        />
                        <span>{t('handoff-offer-new')}</span>
                      </label>
                    )}
                  </fieldset>
                )}
                {options.offers.length === 0 && form && !mayPublish && (
                  <p data-testid="handoff-owner-needed">
                    {t('handoff-offer-owner')}
                  </p>
                )}
                {options.offers.length === 0 && !form && (
                  <p data-testid="handoff-no-form">
                    {reason(options.offer_form_reason, null)}
                  </p>
                )}
                {form && picked === NEW_OFFER && (
                  <div className="space-y-3" data-testid="handoff-short-form">
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
                      <dt className="text-gray-600 dark:text-gray-400">
                        {t('handoff-form-product')}
                      </dt>
                      <dd className="min-w-0 break-words">{form.product}</dd>
                      <dt className="text-gray-600 dark:text-gray-400">
                        {t('handoff-form-landing')}
                      </dt>
                      <dd className="min-w-0 break-all">{form.landing_page}</dd>
                      <dt className="text-gray-600 dark:text-gray-400">
                        {t('handoff-form-market')}
                      </dt>
                      <dd className="min-w-0 break-words">
                        {[
                          nameOf(lang, 'region', form.country),
                          nameOf(lang, 'currency', form.currency),
                          form.placement,
                          form.locale,
                        ].join(' · ')}
                      </dd>
                      <dt className="text-gray-600 dark:text-gray-400">
                        {t('handoff-form-start')}
                      </dt>
                      <dd>{dayLabel(lang, form.valid_from)}</dd>
                    </dl>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="block">
                        {t('handoff-form-sku')}
                        <input
                          className={FIELD}
                          value={sku}
                          maxLength={120}
                          disabled={locked}
                          autoComplete="off"
                          onChange={(event) => {
                            setSku(event.target.value);
                            reset();
                          }}
                        />
                      </label>
                      <label className="block">
                        {t('handoff-form-quantity')}
                        <input
                          className={FIELD}
                          type="number"
                          inputMode="numeric"
                          min={1}
                          step={1}
                          value={quantity}
                          disabled={locked}
                          onChange={(event) => {
                            setQuantity(event.target.value);
                            reset();
                          }}
                        />
                      </label>
                      <label className="block">
                        {t('handoff-form-variant')}
                        <input
                          className={FIELD}
                          value={variant}
                          maxLength={200}
                          disabled={locked}
                          autoComplete="off"
                          onChange={(event) => {
                            setVariant(event.target.value);
                            reset();
                          }}
                        />
                      </label>
                      <label className="block">
                        {t('handoff-form-valid-to')}
                        <input
                          className={FIELD}
                          type="date"
                          value={validTo}
                          disabled={locked}
                          onChange={(event) => {
                            setValidTo(event.target.value);
                            reset();
                          }}
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {(options.offers.length > 0 || mayPublish) && (
                <>
                  <p className="text-gray-600 dark:text-gray-400">
                    {t('handoff-other-markets-note')}
                  </p>
                  <label className="flex min-h-11 items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1 size-5 shrink-0"
                      checked={confirmed}
                      disabled={locked}
                      onChange={(event) =>
                        setConfirmedFor(event.target.checked ? shown : null)
                      }
                    />
                    <span>{t('handoff-confirm-check')}</span>
                  </label>
                  <button
                    type="button"
                    className={classNames(PRIMARY, 'w-full sm:w-auto')}
                    disabled={!ready}
                    onClick={() => void confirm()}
                    data-testid="handoff-confirm"
                  >
                    {busy ? t('handoff-confirming') : t('handoff-confirm')}
                  </button>
                </>
              )}
            </>
          )}
        </>
      )}

      {uncertain && <p role="status">{t('run-no-answer')}</p>}
      {problem && (
        <p className="text-red-700 dark:text-red-300" role="alert">
          {errorMessage(t, problem)}
        </p>
      )}
    </section>
  );
}
