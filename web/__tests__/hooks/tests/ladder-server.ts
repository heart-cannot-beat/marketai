import type { components } from '@/lib/domain-client/generated/domain-v1';
import type { IdeasDetail } from '@/lib/ideas/ideas-view';
import {
  ad,
  check,
  checksQuote,
  ideasDetail,
} from '../../components/ideas/fixtures';
import {
  PaidServer,
  refusal,
  type PaidStart,
  type Reply,
} from '../ideas/paid-server';

type Kind = 'expressions' | 'elements';
type Mode = 'byok' | 'mock';
type Call = components['schemas']['IdeasCallSummary'];
type GenerationQuote = components['schemas']['MarketingLadderGenerationQuote'];

/** The original's pictures: a version is made from each of them. */
const BASES = ['av_1', 'av_2'];
const PRICES = { planning: 0.05, image: 0.25, check: 0.1 };
const money = (value: number) => value.toFixed(2);

const coming = (item: { state: string }) =>
  item.state === 'queued' || item.state === 'running';
const unchecked = (item: IdeasDetail['ads'][number]) =>
  !item.check || item.check.state === 'failed';

/** The ideas behind a ladder test: one claim, one way of telling it, two checked pictures. */
function opened(mode: Mode): IdeasDetail {
  const base = ideasDetail();
  const ideas = base.ideas!;
  const [angle] = ideas.angles;
  return {
    ...base,
    latest_call: { ...base.latest_call!, execution_mode: mode },
    ideas: {
      ...ideas,
      angles: [{ ...angle, expressions: [angle.expressions[0]] }],
      combinations: [ideas.combinations[0]],
    },
    ads: BASES.map((id) => ad(id, 'c1', { check: check(`qc_${id}`) })),
    pending: [],
  } as IdeasDetail;
}

/**
 * The server behind the ladder's "make the next round's pictures" (#317), on
 * top of the ideas page's. As the real one does:
 *
 * - drafting adds the ways of telling, or the versions, when it is over;
 * - the picture quote counts the pictures the ideas hold and those on their
 *   way, so only the others are missing (`ladder_generation`);
 * - the checks of what is unchecked are one start, and one that failed is
 *   unchecked again;
 * - a product has one test in progress, and a round starts from one revision.
 */
export class LadderServer extends PaidServer {
  /** What was paid for, in money. */
  cost = 0;
  /** The drafting calls as they are now: that is what a repeat is answered. */
  private readonly calls = new Map<string, Call>();
  /** What is read while the server is still at a start of this kind. */
  slow: PaidStart['operation'] | null = null;
  private before: IdeasDetail | null = null;
  /** Off: what is on its way stays there however often the ideas are read. */
  works = true;
  /** Who makes the pictures. */
  imageModel = 'image-model';
  /** The product's test in progress. */
  running: string | null = null;
  /** The revision of the test a round is started from. */
  testRevision = 6;
  private tests = 0;
  private readonly additions = new Map<
    string,
    { kind: string; count: number; element?: string }
  >();

  constructor(
    private readonly kind: Kind = 'expressions',
    private readonly mode: Mode = 'byok'
  ) {
    super(opened(mode));
  }

  /** What a read shows. */
  private get shown(): IdeasDetail {
    return this.before ?? this.detail;
  }

  /** The server is done with what it was slow at: reads show it. */
  catchUp() {
    this.slow = null;
    this.before = null;
  }

  count(operation: PaidStart['operation']): number {
    return this.spent.filter((item) => item === operation).length;
  }

  /** The combinations that were drafted, so not the original. */
  get drafted(): string[] {
    return this.detail
      .ideas!.combinations.map((item) => item.id)
      .filter((id) => id !== 'c1');
  }

  /** A picture of this combination made elsewhere, already checked. */
  addPicture(combination: string) {
    const id = `av_${this.detail.ads.length + 1}`;
    this.detail = {
      ...this.detail,
      ads: [
        ...this.detail.ads,
        ad(id, combination, { check: check(`qc_${id}`) }),
      ],
    };
  }

  /** Everything on its way is over: drafted, made, checked. */
  finish() {
    const { detail } = this;
    const call = detail.latest_call!;
    const added = this.additions.get(call.id);
    this.additions.delete(call.id);
    if (added) this.calls.set(call.id, { ...call, state: 'succeeded' });
    const ideas = detail.ideas!;
    const combinations = [...ideas.combinations];
    const expressions = [...ideas.angles[0].expressions];
    for (let n = 1; added && n <= added.count; n += 1) {
      const id = `c_${call.id}_${n}`;
      if (added.element)
        combinations.push({
          ...combinations[0],
          id,
          elements: { [added.element]: `beach ${n}` },
        } as never);
      else {
        expressions.push({ ...expressions[0], id: `e_${id}`, name: id });
        combinations.push({ ...combinations[0], id, expression_id: `e_${id}` });
      }
    }
    const done = detail.pending.filter(coming);
    this.detail = {
      ...detail,
      ...(added && {
        revision: detail.revision + 1,
        latest_call: { ...call, state: 'succeeded' },
      }),
      ideas: {
        ...ideas,
        angles: [{ ...ideas.angles[0], expressions }],
        combinations,
      },
      ads: [
        ...detail.ads.map((item) =>
          item.check?.state === 'queued'
            ? { ...item, check: { ...item.check, state: 'succeeded' } }
            : item
        ),
        ...done.map((item, index) =>
          ad(`av_${detail.ads.length + index + 1}`, item.combination_id)
        ),
      ],
      pending: detail.pending.filter((item) => !coming(item)),
    } as IdeasDetail;
  }

  /** Everything unchecked was checked elsewhere. */
  checkAll() {
    this.detail = {
      ...this.detail,
      ads: this.detail.ads.map((item) =>
        unchecked(item)
          ? { ...item, check: check(`qc_${item.asset_version_id}`) }
          : item
      ),
    } as IdeasDetail;
  }

  /** The drafting on its way came to nothing. */
  failDraft(code: string) {
    const call: Call = {
      ...this.detail.latest_call!,
      state: 'failed',
      error_code: code,
    };
    this.calls.set(call.id, call);
    this.additions.delete(call.id);
    this.detail = { ...this.detail, latest_call: call };
  }

  /** The checks on their way came to nothing: those ads are unchecked again. */
  override failChecks() {
    this.detail = {
      ...this.detail,
      ads: this.detail.ads.map((item) =>
        item.check?.state === 'queued'
          ? { ...item, check: { ...item.check, state: 'failed' } }
          : item
      ),
    } as IdeasDetail;
  }

  protected override admit(start: PaidStart): Reply {
    if (start.operation === 'test') return this.startTest(start);
    const { before, detail } = this;
    // A start is looked at against what the server holds, not what it shows.
    this.before = null;
    const quantity = this.quote().quantity;
    const reply = super.admit(start);
    this.before = before;
    if (reply.status >= 400) return reply;
    if (this.slow === start.operation) this.before ??= detail;
    if (start.operation === 'planning') {
      const call = reply.body as Call;
      const { calls } = this;
      calls.set(call.id, call);
      this.additions.set(
        call.id,
        start.body.addition as { kind: string; count: number }
      );
      this.cost += PRICES.planning;
      return {
        status: reply.status,
        get body() {
          return calls.get(call.id);
        },
      };
    } else if (start.operation === 'image') {
      // Two pictures of one way of telling may be on their way at once.
      this.detail = {
        ...this.detail,
        pending: [...detail.pending, this.detail.pending.at(-1)!],
      };
      this.cost += PRICES.image;
    } else {
      this.detail = {
        ...this.detail,
        ads: this.detail.ads.map((item, index) =>
          unchecked(detail.ads[index]) ? item : detail.ads[index]
        ),
      };
      this.cost += PRICES.check * quantity;
    }
    return reply;
  }

  private startTest(start: PaidStart): Reply {
    if (start.path.endsWith('/rounds')) {
      if (start.ifMatch !== String(this.testRevision))
        return refusal(409, 'stale_marketing_revision');
      this.testRevision += 1;
      this.spent.push('test');
      return { status: 201, body: { id: `r_${this.testRevision}` } };
    }
    if (this.running) return refusal(409, 'test_in_progress');
    this.tests += 1;
    this.running = `mt_${this.tests}`;
    this.spent.push('test');
    return { status: 201, body: { id: this.running } };
  }

  protected override quote() {
    const { ads } = this.shown;
    const open = ads.filter(unchecked);
    return checksQuote({
      execution_mode: this.mode,
      quote_hash: open
        .map((item) => `${item.asset_version_id}/${item.check?.id ?? ''}`)
        .join(),
      quantity: open.length,
      maximum_cost: money(open.length * PRICES.check),
      ...(open.length === 0 && {
        available: false,
        unavailable_reason: ads.some((item) => item.check?.state === 'queued')
          ? 'checks_in_progress'
          : 'nothing_to_check',
      }),
    });
  }

  private pictureQuote(count: number, element: string | null): GenerationQuote {
    const { ads, ideas, latest_call, pending } = this.shown;
    const elements = this.kind === 'elements';
    const busy = latest_call?.state === 'queued';
    const ways = ideas!.combinations
      .filter((item) =>
        elements
          ? element && (item.elements as Record<string, string>)?.[element]
          : true
      )
      .map(({ id, expression_id }) => {
        const has =
          ads.filter((item) => item.combination_id === id).length +
          pending.filter((item) => item.combination_id === id && coming(item))
            .length;
        return { id, expression_id, has, missing: Math.max(0, 2 - has) };
      });
    const images = count * 2 + ways.reduce((sum, way) => sum + way.missing, 0);
    const checks =
      images + ads.filter(unchecked).length + pending.filter(coming).length;
    const steps = [
      ['ways_of_telling', count > 0 ? 1 : 0, PRICES.planning],
      ['images', images, PRICES.image],
      ['checks', checks, PRICES.check],
    ] as const;
    return {
      test_id: 'mt_1',
      kind: this.kind,
      claim_id: 'a1',
      count,
      images_each: 2,
      available: !busy,
      unavailable_reason: busy ? 'planning_in_progress' : null,
      execution_mode: this.mode,
      maximum_cost: money(
        busy ? 0 : steps.reduce((sum, [, n, unit]) => sum + n * unit, 0)
      ),
      currency: 'USD',
      image_provider: this.mode === 'mock' ? 'mock' : 'openai',
      image_model: this.imageModel,
      expression_id: elements ? 'e1' : null,
      element,
      base_asset_version_ids: elements ? BASES : [],
      versions: elements
        ? ways.map(({ id, has, missing }) => ({
            combination_id: id,
            value: 'beach',
            images: has,
            missing,
            missing_from: BASES.slice(has),
          }))
        : [],
      ways_of_telling: elements
        ? []
        : ways.map(({ id, expression_id, has, missing }) => ({
            expression_id,
            combination_id: id,
            images: has,
            missing,
            in_latest_round: id === 'c1',
          })),
      steps: steps.map(([step, quantity, unit]) => ({
        step,
        quantity,
        unit_maximum: money(unit),
        maximum_cost: money(quantity * unit),
      })),
    } as unknown as GenerationQuote;
  }

  protected override async free(path: string, method: string): Promise<Reply> {
    if (path.includes('/ladder/generation-quote')) {
      const query = new URLSearchParams(path.split('?')[1]);
      return {
        status: 200,
        body: this.pictureQuote(
          Number(query.get('count')),
          query.get('element')
        ),
      };
    }
    if (/^marketing\/ideas\/[^/]+$/.test(path) && this.readFails === 0) {
      const body = this.shown;
      if (this.works && !this.before) this.finish();
      return { status: 200, body };
    }
    if (path.endsWith('/generation-drafts') && this.kind === 'elements') {
      const { id, revision } = this.detail;
      return {
        status: 201,
        body: {
          project_id: id,
          revision,
          drafts: this.drafted.flatMap((combination) =>
            BASES.map((base) => ({
              combination_id: combination,
              draft_id: `gd/${combination}/${revision}/${base}`,
            }))
          ),
        },
      };
    }
    return super.free(path, method);
  }
}
