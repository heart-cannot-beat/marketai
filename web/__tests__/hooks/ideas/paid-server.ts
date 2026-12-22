import { DefaultDomainGateway } from '@/lib/domain-client/gateway';
import { CsrfTokenManager } from '@/lib/domain-client/csrf';
import { IntentTracker } from '@/lib/domain-client/intent';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import {
  ad,
  checksQuote,
  generationCapabilities,
  ideasDetail,
  imageQuote,
  plannerCapabilities,
  qcState,
  reviewAd,
  reviewState,
  uncheckedQuote,
} from '../../components/ideas/fixtures';

/** What becomes of the next paid start whose answer does not arrive. */
export interface Loss {
  /** The BFF's 502 or 504, any other status, or no answer at all. */
  answer: number | 'network';
  /** Whether the server took it all the same. */
  admitted: boolean;
  /** The page waits this long to hear that there is no answer. */
  after?: Promise<void>;
}

/** One paid start as it reached the server. */
export interface PaidStart {
  operation: 'checks' | 'planning' | 'image' | 'test';
  slug: string;
  path: string;
  /** `X-Intent-Id`: the BFF makes the `Idempotency-Key` of it. */
  intent: string;
  ifMatch: string | null;
  body: Record<string, unknown>;
}

export type Reply = { status: number; body: unknown };

export const refusal = (
  status: number,
  code: string,
  params?: Record<string, unknown>
): Reply => ({
  status,
  body: {
    type: 'about:blank',
    title: code,
    status,
    detail: '',
    instance: '',
    code,
    trace_id: 't',
    retryable: status >= 500,
    ...(params && { params }),
    field_errors: [],
  },
});

/**
 * The BFF and the server behind the ideas page, as far as paid starts go,
 * behind a real gateway: only `fetch` is not real. It answers a repeat as the
 * server does (checked against it for the Issue this spec is for):
 *
 * - the same key gets the first answer again and spends nothing;
 * - a preview makes one image, but another preview of the same draft makes
 *   another one, also while the first is still on its way;
 * - an image with its check in the number (#383) is refused once its quote is
 *   not the current one, whether or not its preview was used already;
 * - a check is refused while one is on its way or once the quote is not the
 *   current one;
 * - a claim is refused on an earlier revision and while a call runs.
 */
export class PaidServer {
  readonly starts: PaidStart[] = [];
  /** What was admitted, so what the customer pays for. */
  readonly spent: PaidStart['operation'][] = [];
  /** Taken by the next paid starts, in order; `null` leaves one alone. */
  readonly losses: Array<Loss | null> = [];
  /** Refusals the next paid starts get instead of being looked at; `null` leaves one alone. */
  readonly refusals: Array<[status: number, code: string] | null> = [];
  /** What one drafting call costs at most now, where a test sets it. */
  planningMaximum?: string;
  /** Every request, in the order they came. */
  readonly asked: string[] = [];
  /** While set, reads of the ideas wait for it. */
  slowRead: Promise<void> | null = null;
  /** So many reads of the ideas are answered 504. */
  readFails = 0;
  /** Off: a read shows the ideas as if nothing had been taken, as while the server is still at it. */
  showsRuns = true;
  csrfDown = false;
  /** What an image and one check of it cost at most now, or why none can be made (#383). */
  imageMaximum = '0.04';
  checkMaximum = '0.02';
  noCheck: string | null = null;
  /** The next image quotes are answered so instead; a status of 0 is no answer. */
  readonly quoteFails: Array<[status: number, code: string]> = [];
  detail: IdeasDetail;
  /** The ideas as they were before anything was started. */
  private readonly opened: IdeasDetail;
  private readonly answered = new Map<string, Reply>();
  /** The run each submitted preview became. */
  private readonly runs = new Map<string, string>();
  /** How the images on their way ended, once they did. */
  private ended = 'running';
  private previews = 0;
  private checksRound = 1;
  private readonly values = new Map<string, string>();
  readonly gateway: DefaultDomainGateway;

  constructor(detail: IdeasDetail = ideasDetail()) {
    this.detail = detail;
    this.opened = detail;
    const { values } = this;
    this.gateway = new DefaultDomainGateway({
      // No token is kept, as after the minute a lost answer takes.
      csrfTokenManager: new CsrfTokenManager({
        ttlMs: 0,
        fetchFn: async () => {
          if (this.csrfDown) throw new TypeError('Failed to fetch');
          return { ok: true, status: 200, json: async () => ({ token: 't' }) };
        },
      }),
      intentTracker: new IntentTracker({
        storage: {
          get length() {
            return values.size;
          },
          clear: () => values.clear(),
          getItem: (key) => values.get(key) ?? null,
          key: (index) => Array.from(values.keys())[index] ?? null,
          removeItem: (key) => void values.delete(key),
          setItem: (key, value) => void values.set(key, value),
        },
      }),
      fetchFn: ((url: string, init: RequestInit) =>
        this.answer(url, init)) as unknown as typeof fetch,
    });
  }

  /** The drafting call is over, and what it added is on the page. */
  finishDraft() {
    this.detail = {
      ...this.detail,
      latest_call: { ...this.detail.latest_call!, state: 'succeeded' },
      revision: this.detail.revision + 1,
    };
  }

  /** The images on their way came out: each is an ad now. */
  finishImages() {
    this.ended = 'succeeded';
    this.detail = {
      ...this.detail,
      ads: [
        ...this.detail.ads,
        ...this.detail.pending.map((item, index) =>
          ad(`av_new_${index}`, item.combination_id)
        ),
      ],
      pending: [],
    };
  }

  /** The images on their way did not come out. */
  failImages() {
    this.ended = 'failed';
    this.detail = {
      ...this.detail,
      pending: this.detail.pending.map((item) => ({
        ...item,
        state: 'failed',
      })),
    };
  }

  intents(operation: PaidStart['operation']): string[] {
    return this.starts
      .filter((start) => start.operation === operation)
      .map((start) => start.intent);
  }

  private async answer(url: string, init: RequestInit): Promise<Response> {
    const headers = init.headers as Record<string, string>;
    const [, slug, path] = /\/w\/([^/]+)\/(.*)$/.exec(url)!;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    this.asked.push(`${init.method ?? 'GET'} ${path}`);
    const operation = path.endsWith('/checks')
      ? 'checks'
      : path.endsWith('/planning')
        ? 'planning'
        : path === 'generation/runs' || path.endsWith('/image-runs')
          ? 'image'
          : /\/(tests|ladder|ladder\/rounds)$/.test(path)
            ? 'test'
            : null;
    const reply = operation
      ? await this.paid({
          operation,
          slug,
          path,
          intent: headers['X-Intent-Id'],
          ifMatch: headers['If-Match'] ?? null,
          body,
        })
      : await this.free(path, init.method ?? 'GET');
    return {
      status: reply.status,
      ok: reply.status < 400,
      headers: new Map() as unknown as Headers,
      json: async () => reply.body,
    } as unknown as Response;
  }

  private async paid(start: PaidStart): Promise<Reply> {
    this.starts.push(start);
    const refused = this.refusals.shift();
    if (refused) return refusal(...refused);
    const loss = this.losses.shift();
    if (loss && !loss.admitted) return this.lost(loss);
    const key = `${start.slug}:${start.operation}:${start.intent}`;
    const reply = this.answered.get(key) ?? this.admit(start);
    if (reply.status < 400) this.answered.set(key, reply);
    if (!loss) return reply;
    await loss.after;
    return this.lost(loss);
  }

  private lost(loss: Loss): Reply {
    if (loss.answer === 'network') throw new TypeError('Failed to fetch');
    return refusal(
      loss.answer,
      loss.answer === 504 ? 'gateway_timeout' : 'domain_unavailable'
    );
  }

  protected admit(start: PaidStart): Reply {
    const { detail } = this;
    const running = detail.latest_call?.state === 'queued';
    if (start.operation === 'planning') {
      if (running) return refusal(409, 'planning_in_progress');
      if (start.ifMatch !== String(detail.revision))
        return refusal(409, 'stale_marketing_revision');
      const call = {
        ...detail.latest_call!,
        id: `pc_${this.spent.length + 1}`,
        state: 'queued' as const,
      };
      this.detail = {
        ...detail,
        revision: detail.revision + 1,
        latest_call: call,
      };
      this.spent.push('planning');
      return { status: 202, body: call };
    }
    if (start.operation === 'checks') {
      const now = this.quote(start.body.asset_version_id as string);
      if (!now.available)
        return refusal(409, 'checks_unavailable', {
          reason: now.unavailable_reason,
        });
      if (start.body.quote_hash !== now.quote_hash)
        return refusal(409, 'checks_quote_changed');
      this.checksRound += 1;
      this.detail = {
        ...detail,
        ads: detail.ads.map((item) => ({
          ...item,
          check: {
            ...(item.check ?? {}),
            id: `qc_${this.checksRound}`,
            state: 'queued',
          } as never,
        })),
      };
      this.spent.push('checks');
      return { status: 202, body: this.detail };
    }
    const preview = String(start.body.preview_id);
    const quote = start.path.endsWith('/image-runs')
      ? this.imageQuote(preview)
      : null;
    if (quote && quote.quote_hash !== start.body.quote_hash)
      return refusal(409, 'image_quote_changed');
    if (this.runs.has(preview))
      return refusal(409, 'preview_already_submitted');
    const run = `gr_${this.runs.size + 1}`;
    this.runs.set(preview, run);
    this.spent.push('image');
    const combination = preview.split('/')[1];
    this.detail = {
      ...detail,
      pending: [
        ...detail.pending.filter((item) => item.combination_id !== combination),
        { combination_id: combination, state: 'queued' },
      ],
    };
    return {
      status: 202,
      body: {
        operation_id: `op_${run}`,
        generation_run_id: run,
        ...(quote ? { checked: quote.check_included } : {}),
      },
    };
  }

  /** An image and its check, as they are quoted now. */
  private imageQuote(preview: string) {
    const { checkMaximum, imageMaximum, noCheck } = this;
    const priced = noCheck
      ? uncheckedQuote(noCheck, imageMaximum)
      : imageQuote({
          image_maximum_cost: imageMaximum,
          check_maximum_cost: checkMaximum,
          maximum_cost: (Number(imageMaximum) + Number(checkMaximum)).toFixed(
            2
          ),
        });
    return {
      ...priced,
      preview_id: preview,
      quote_hash: `${preview}:${imageMaximum}:${noCheck ?? checkMaximum}`,
    };
  }

  /** A check that did not finish can be asked for again, under another quote. */
  failChecks() {
    this.detail = {
      ...this.detail,
      ads: this.detail.ads.map((item) => ({
        ...item,
        check: item.check && { ...item.check, state: 'failed' },
      })),
    };
  }

  /** Of every unchecked ad, or of the one named; here there is one price for both. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected quote(only?: string) {
    const waiting = this.detail.ads.some(
      (item) => item.check?.state === 'queued'
    );
    return checksQuote({
      quote_hash: String(this.checksRound).repeat(64),
      ...(waiting
        ? {
            available: false,
            unavailable_reason: 'checks_in_progress',
            quantity: 0,
          }
        : {}),
    });
  }

  protected async free(path: string, method: string): Promise<Reply> {
    if (path.includes('/checks/quote')) {
      const query = new URLSearchParams(path.split('?')[1]);
      const only = query.get('asset_version_id') ?? undefined;
      return { status: 200, body: this.quote(only) };
    }
    if (path.endsWith('/generation-drafts'))
      return {
        status: 201,
        body: {
          project_id: this.detail.id,
          revision: this.detail.revision,
          drafts: this.detail.ideas!.combinations.map((item) => ({
            combination_id: item.id,
            draft_id: `gd/${item.id}/${this.detail.revision}`,
          })),
        },
      };
    if (path.startsWith('generation/drafts/') && method === 'GET')
      return {
        status: 200,
        body: {
          id: decodeURIComponent(path.slice('generation/drafts/'.length)),
          revision: 1,
        },
      };
    if (path.endsWith('/previews')) {
      const draft = decodeURIComponent(path.split('/')[2]);
      this.previews += 1;
      return {
        status: 201,
        body: {
          id: `gp/${draft.split('/')[1]}/${this.previews}`,
          draft_id: draft,
          draft_revision: 1,
          preview_hash: `h${this.previews}`,
          maximum_cost: { amount: '0.04', currency: 'USD' },
        },
      };
    }
    if (path.startsWith('generation/previews/')) {
      const preview = decodeURIComponent(path.split('/')[2]);
      return {
        status: 200,
        body: { id: preview, submitted_run_id: this.runs.get(preview) ?? null },
      };
    }
    if (path.startsWith('generation/runs/'))
      return {
        status: 200,
        body: { id: path.split('/')[2], status: this.ended },
      };
    if (path === 'marketing/capabilities')
      return { status: 200, body: plannerCapabilities(this.planningMaximum) };
    if (path.startsWith('generation/capabilities'))
      return { status: 200, body: generationCapabilities() };
    if (/^marketing\/ideas\/[^/]+$/.test(path)) {
      if (this.slowRead) await this.slowRead;
      if (this.readFails > 0) {
        this.readFails -= 1;
        return refusal(504, 'gateway_timeout');
      }
      return {
        status: 200,
        body: this.showsRuns ? this.detail : this.opened,
      };
    }
    if (path.includes('/image-quotes/')) {
      const [status, code] = this.quoteFails.shift() ?? [200, ''];
      if (status === 0) throw new TypeError('Failed to fetch');
      if (status !== 200) return refusal(status, code);
      const preview = decodeURIComponent(path.split('/').pop()!);
      return { status: 200, body: this.imageQuote(preview) };
    }
    if (path.endsWith('/review'))
      return {
        status: 200,
        body: reviewState(
          this.detail.ads.map((item) => reviewAd(item.asset_version_id))
        ),
      };
    if (path.endsWith('/qc'))
      return { status: 200, body: qcState(this.detail) };
    return refusal(404, 'not_found');
  }
}
