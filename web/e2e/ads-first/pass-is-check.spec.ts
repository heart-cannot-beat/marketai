/**
 * Passing is checking on the real stack (design 2026-12-18 §5 and §8, #384),
 * in Controlled Mock with the fictional Acme Charge. One `test()`: each step
 * goes on from the one before.
 *
 * The first batch comes out; two ads of two claims are passed with one click
 * each and a third is rejected; the facts the passed ads use are checked by
 * that alone; the bar downloads exactly the two passed ads with no check
 * before it; the rejected ad is made again, and its new image is checked by
 * itself while no page is open; it is passed; "take to test" starts round 1
 * with exactly the three passed ads.
 *
 * What the pages send is written down from the start, and the commands on the
 * ideas are compared whole after every step: that is how "no other
 * confirmation" and "the page never started a check" are proved.
 *
 * It needs the web built with NEXT_PUBLIC_MARKETAI_ADS_FIRST=true,
 * NEXT_PUBLIC_MARKETAI_TEST_LADDER=true and
 * NEXT_PUBLIC_MARKETAI_PASS_IS_CHECK=true (`docker-compose.ads-first.yml`,
 * `make pass-is-check-e2e`); it skips itself unless `E2E_ADS_FIRST`,
 * `E2E_TEST_LADDER` and `E2E_PASS_IS_CHECK` are all `true`. Against a web
 * built without the last switch it fails with `NOT_PASS_IS_CHECK`, it does
 * not skip.
 */
import { randomUUID } from 'crypto';
import type {
  BrowserContext,
  Download,
  Locator,
  Page,
  Response,
} from '@playwright/test';
import type { components } from '@/lib/domain-client/generated/domain-v1';
import { expect, readJson, test } from '../golden-path/fixtures';
import { en } from '../support/copy';
import {
  LADDER_SKIP_REASON,
  PASS_IS_CHECK_SKIP_REASON,
  PRODUCT_TEXT,
  SKIP_REASON,
  adsFirstEnabled,
  expectFitsPhone,
  expectNoInternalIds as expectNoJourneyIds,
  offerControlledMockRedo,
  passIsCheckEnabled,
  provisionAdsFirst,
  shot,
  signUpOwner,
  testLadderEnabled,
  useControlledMock,
  type AdsFirstWorkspace,
} from './journey';

type Schemas = components['schemas'];

const RUN_SUFFIX = `pc-${randomUUID().slice(0, 8)}`;
const TARGET_COST = 30;
const ROUND_DAYS = 7;
const LANDING_PAGE = 'https://acmecharge.example/home';
/** A second fact of the pasted text, which no ad of Controlled Mock uses. */
const UNUSED_FACT = {
  statement: 'The case is weatherproof to IP55.',
  source_quote: 'an IP55 weatherproof case for outdoor driveways',
};
const NOT_PASS_IS_CHECK =
  'The ideas page does not say that passing an ad checks it: the web was built without NEXT_PUBLIC_MARKETAI_PASS_IS_CHECK. Build it with the switch on (make pass-is-check-e2e).';

let provisioned: AdsFirstWorkspace;

// The ad account's time zone defaults to the browser's (as test-ladder.spec.ts).
test.use({ timezoneId: 'UTC' });

test.beforeAll(async () => {
  test.skip(!adsFirstEnabled(), SKIP_REASON);
  test.skip(!testLadderEnabled(), LADDER_SKIP_REASON);
  test.skip(!passIsCheckEnabled(), PASS_IS_CHECK_SKIP_REASON);
  provisioned = await provisionAdsFirst(RUN_SUFFIX);
});

test.afterAll(async () => {
  await provisioned?.prisma?.$disconnect();
  await provisioned?.domainDb?.$disconnect();
});

/**
 * The journey's guard, and every record made by `new_id()`, `<prefix>_<32
 * hex>`. test-ladder.spec.ts keeps its own copy: it is not touched (#384).
 */
const RECORD_ID = /\b[a-z]{1,8}_[0-9a-f]{32}\b/;
async function expectNoInternalIds(page: Page) {
  await expectNoJourneyIds(page);
  await expect(page.locator('main')).not.toContainText(RECORD_ID);
}

/** A request a page sent about the ideas or a test: its path after `/marketing/`. */
interface Sent {
  method: string;
  path: string;
}

/** Writes down what every page of the browser sends; the test's own reads are not among it. */
function recordRequests(context: BrowserContext): Sent[] {
  const sent: Sent[] = [];
  context.on('request', (request) => {
    const path = /\/marketing\/(.+)$/.exec(new URL(request.url()).pathname);
    if (path) sent.push({ method: request.method(), path: path[1] });
  });
  return sent;
}

/** The answer to a page's POST whose path ends so; a refusal fails with the server's words. */
async function answerTo(
  page: Page,
  ending: string,
  act: () => Promise<void>
): Promise<Response> {
  const answered = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith(ending),
    { timeout: 60_000 }
  );
  await act();
  const answer = await answered;
  if (!answer.ok())
    throw new Error(
      `POST …${ending} was refused (${answer.status()}): ${await answer.text()}`
    );
  return answer;
}

const sorted = (ids: Iterable<string>) => [...ids].sort();

/** An ad's card, by the id its Reject button carries. */
const cardOf = (page: Page, id: string): Locator =>
  page
    .getByTestId('ad-card')
    .filter({ has: page.locator(`[data-qc-reject="${id}"]`) });

/** The claim an ad's card stands under. */
const claimOf = (card: Locator): Locator =>
  card.locator('xpath=ancestor::section[1]');

/** A button with exactly this name. */
const button = (at: Page | Locator, name: string): Locator =>
  at.getByRole('button', { name, exact: true });

/** The card's Pass button, once the ad can be passed: a held one stays enabled with `aria-disabled`. */
const passOf = (card: Locator): Locator =>
  button(card, en('ideas', 'qc-pass')).and(
    card.page().locator('button:enabled:not([aria-disabled])')
  );

/** The words a card gives under its picture after `label`. */
const wordsAfter = (card: Locator, label: string): Locator =>
  card
    .locator('p')
    .filter({ has: card.page().getByText(label, { exact: true }) })
    .locator('span[lang]');

/** Every picture in `at` is there and drawn. */
async function expectPicturesDrawn(at: Locator) {
  await expect(at.getByText(en('ideas', 'ideas-ad-image-loading'))).toHaveCount(
    0,
    { timeout: 60_000 }
  );
  await expect
    .poll(
      () =>
        at
          .locator('img')
          .evaluateAll(
            (images) =>
              images.length > 0 &&
              images.every((image) => (image as HTMLImageElement).naturalWidth)
          ),
      { message: 'every picture is drawn', timeout: 60_000 }
    )
    .toBe(true);
  // A picture that failed to load has no `img` for the poll above to see; it
  // says so instead, and only once its load is over.
  await expect(
    at.getByText(en('ideas', 'ideas-ad-image-unavailable'))
  ).toHaveCount(0);
}

/** The ideas page with its reviews read. */
async function openIdeas(page: Page, ideasUrl: string) {
  await page.goto(ideasUrl);
  await expect(page.getByTestId('ad-card').first()).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByTestId('ideas-qc-bar')).not.toContainText(
    en('ideas', 'qc-bar-loading'),
    { timeout: 60_000 }
  );
}

/**
 * One click on Pass, saved by `POST …/pass`. Nothing more is asked: the card
 * says "Passed" and, with no product photo to confirm, "Ready to export".
 */
async function passAd(page: Page, id: string) {
  const card = cardOf(page, id);
  await answerTo(page, `/ads/${id}/pass`, () => passOf(card).click());
  await expect(button(card, en('ideas', 'qc-passed'))).toBeVisible({
    timeout: 30_000,
  });
  await expect(card, 'the pass alone lets the ad leave').toContainText(
    en('ideas', 'ideas-ad-status-exportable'),
    { timeout: 30_000 }
  );
}

/** These ads, and no others, say "Passed" and "Rejected". */
async function expectMarks(
  page: Page,
  { passed, rejected }: { passed: string[]; rejected: string[] }
) {
  for (const [name, ids] of [
    [en('ideas', 'qc-passed'), passed],
    [en('ideas', 'qc-rejected'), rejected],
  ] as const) {
    await expect(button(page, name)).toHaveCount(ids.length, {
      timeout: 60_000,
    });
    for (const id of ids)
      await expect(button(cardOf(page, id), name)).toBeVisible();
  }
}

/** After the start: the look-together checks (each finding accepted with a reason), then the package; opens the round's page. */
async function openRoundPage(page: Page) {
  const findings = page.getByTestId('test-open-findings');
  const pack = page.getByTestId('test-package');
  await expect(
    findings.or(pack),
    'the started test shows its look-together checks or its ad package'
  ).toBeVisible({ timeout: 300_000 });
  if (await findings.isVisible()) {
    const reasons = findings.getByLabel(en('tests', 'take-accept-label'));
    for (const reason of await reasons.all())
      await reason.fill(
        'Looked at the ads side by side; each shows its own way.'
      );
    await button(findings, en('tests', 'take-accept')).click();
  }
  await expect(pack, 'the ad package of round 1 is ready').toBeVisible({
    timeout: 300_000,
  });
  await pack.getByTestId('test-open-run').click();
  await page.waitForURL(/\/tests\/[^/]+$/);
  await expect(page.getByTestId('ladder-run')).toBeVisible({ timeout: 60_000 });
}

/**
 * Nothing of the flow this replaces: no Keep, no check before download, and
 * no way into one.
 */
async function expectNoOtherCheck(page: Page) {
  await expect(page.getByTestId('check-sheet')).toHaveCount(0);
  await expect(button(page, en('ideas', 'ideas-ad-keep'))).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(
    /check (once )?before download/i
  );
}

test('pass two, reject one → download the two → redo it, checked by itself → pass → round 1 (Controlled Mock, Acme Charge)', async ({
  page: firstPage,
  context,
}) => {
  test.setTimeout(20 * 60_000);
  let page = firstPage;
  const slug = provisioned.result.workspaceSlug;
  const sent = recordRequests(context);
  let projectId = '';

  /** The server's own answer, read as the signed-in Owner; no page asks for it. */
  const read = async <T>(path: string): Promise<T> =>
    readJson<T>(
      await context.request.get(`/api/domain/v1/w/${slug}/marketing/${path}`)
    );
  const readReview = () =>
    read<Schemas['IdeasReview']>(`ideas/${projectId}/review`);

  // Every command on these ideas, in order. A check a page starts would be
  // `checks`, a check before download or a confirmed fact `verification`.
  const expected: string[] = [];
  const expectCommands = (...since: string[]) => {
    expected.push(...since);
    const ideas = `ideas/${projectId}/`;
    expect(
      sent
        .filter(
          ({ method, path }) => method !== 'GET' && path.startsWith(ideas)
        )
        .map(({ path }) => path.slice(ideas.length)),
      'the pages sent these commands on the ideas and no others: no check was started and nothing else was confirmed'
    ).toEqual(expected);
  };

  await test.step('the Owner signs up, enrolls MFA and the Workspace activates', async () => {
    await signUpOwner(page, provisioned, RUN_SUFFIX);
  });

  let ideasUrl = '';

  await test.step('a pasted paragraph becomes the first batch, in Controlled Mock; the page says that passing checks', async () => {
    await useControlledMock(page);
    await page.goto(`/w/${slug}/start`);
    await page.getByLabel(en('ideas', 'start-paste-label')).fill(PRODUCT_TEXT);
    const start = page.getByRole('button', {
      name: en('ideas', 'start-button', { cost: '$0.00' }),
    });
    await expect(start).toBeEnabled({ timeout: 30_000 });
    await expectNoInternalIds(page);
    await start.click();
    const stop = page.getByTestId('reading-stop');
    await expect(
      stop,
      'the reading stops once to choose the model'
    ).toHaveAttribute('data-reason', 'several_models', { timeout: 180_000 });
    await expectNoInternalIds(page);
    await stop.getByRole('radio').first().check();
    await stop
      .getByRole('button', { name: en('ideas', 'stop-several_models-action') })
      .click();
    await page.waitForURL(new RegExp(`/w/${slug}/p/[^/]+/ideas$`), {
      timeout: 600_000,
    });
    ideasUrl = page.url();
    // A fail, not a skip: the web build must have the switch on. Without it
    // the same line of the page tells to review, or to keep.
    const notice = page.getByText(en('ideas', 'review-notice'), {
      exact: true,
    });
    await expect(
      notice
        .or(page.getByText(en('ideas', 'ideas-intro-passed'), { exact: true }))
        .or(page.getByText(en('ideas', 'ideas-intro'), { exact: true })),
      'the ideas page says what to do with the ads'
    ).toBeVisible({ timeout: 120_000 });
    if ((await notice.count()) === 0) throw new Error(NOT_PASS_IS_CHECK);
    await expect
      .poll(
        () => {
          const path = sent
            .map((request) => /^ideas\/([^/]+)\/review$/.exec(request.path))
            .find(Boolean);
          projectId = path?.[1] ?? '';
          return projectId;
        },
        { message: 'the ideas page reads the review of its ads' }
      )
      .not.toBe('');
  });

  /** The ads of each claim, in page order. */
  let claims: string[][] = [];

  await test.step('every ad can be passed once its check is in: its picture, headline and body are on the card, and nothing of the old check', async () => {
    const sections = page
      .locator('section')
      .filter({ has: page.getByTestId('ad-card') });
    const { ads } = await readReview();
    await expect(page.getByTestId('ad-card')).toHaveCount(ads.length);
    for (const ad of ads) {
      const card = cardOf(page, ad.asset_version_id);
      await expect(
        passOf(card),
        'the first batch checked this ad, so it can be passed'
      ).toBeVisible({ timeout: 300_000 });
      await expectPicturesDrawn(card);
      expect(ad.headline).not.toBe('');
      expect(ad.body_copy).not.toBe('');
      await expect(
        wordsAfter(card, en('ideas', 'ideas-ad-headline'))
      ).toHaveText(ad.headline);
      await expect(wordsAfter(card, en('ideas', 'review-body'))).toHaveText(
        ad.body_copy
      );
    }
    claims = await Promise.all(
      (await sections.all()).map((section) =>
        section
          .locator('[data-qc-reject]')
          .evaluateAll((buttons) =>
            buttons.map((item) => item.getAttribute('data-qc-reject') ?? '')
          )
      )
    );
    expect(claims.length, 'the first batch has three claims').toBe(3);
    await expectNoOtherCheck(page);
    await expectNoInternalIds(page);
    await expectFitsPhone(page);
    expectCommands();
  });

  const profileUrl = ideasUrl.replace(/\/ideas$/, '/profile');
  const facts = () => page.getByTestId('profile-fact');
  const statementsOf = (at: Locator) =>
    at.evaluateAll((items) =>
      items.map((item) => item.querySelector('p')?.textContent ?? '')
    );
  const checkedByPass = () =>
    facts().filter({
      has: page.getByText(en('ideas', 'profile-fact-checked-by-pass'), {
        exact: true,
      }),
    });

  await test.step('the product profile: no fact is checked yet; the Owner adds one no ad uses', async () => {
    await page.goto(profileUrl);
    await expect(facts().first()).toBeVisible({ timeout: 60_000 });
    // Controlled Mock reads one fact and every ad uses it: without another
    // one nothing would show that a pass checks only what its ad uses.
    const add = page.getByTestId('profile-facts');
    await button(add, en('ideas', 'profile-fact-add')).click();
    await add
      .getByLabel(en('ideas', 'profile-form-statement'))
      .fill(UNUSED_FACT.statement);
    await add
      .getByLabel(en('ideas', 'profile-form-quote'))
      .fill(UNUSED_FACT.source_quote);
    await button(add, en('ideas', 'profile-form-save')).click();
    await expect(
      facts().filter({ hasText: UNUSED_FACT.statement }),
      'the added fact is on the profile'
    ).toBeVisible({ timeout: 60_000 });
    await expect(checkedByPass()).toHaveCount(0);
    await expectNoInternalIds(page);
    expectCommands('understanding');
  });

  let passed: string[] = [];
  let rejected = '';

  await test.step('two ads of two claims pass with one click each, a third is rejected with a reason; the marks stay after a reload', async () => {
    await openIdeas(page, ideasUrl);
    const [first, second, third] = claims.map(([id]) => id);
    await passAd(page, first);
    await expectPicturesDrawn(page.locator('main'));
    await shot(
      page,
      '31-pass-card',
      page.getByRole('heading', { level: 2 }).first(),
      1270
    );
    await passAd(page, second);
    passed = [first, second];

    // Reject only: this Workspace has no key, so no image can be made again
    // here (the redo further down needs `offerControlledMockRedo`).
    await button(cardOf(page, third), en('ideas', 'qc-reject')).click();
    const reject = page.getByTestId('qc-reject');
    await reject
      .getByLabel(en('ideas', 'qc-reason-unusable'), { exact: true })
      .check();
    await expect(
      reject.getByText(en('ideas', 'qc-reject-cant-redo-settings'))
    ).toBeVisible({ timeout: 60_000 });
    await expectNoInternalIds(page);
    await answerTo(page, `/ads/${third}/qc`, () =>
      button(reject, en('ideas', 'qc-reject-only')).click()
    );
    await expect(reject).toHaveCount(0, { timeout: 60_000 });
    rejected = third;

    await expectMarks(page, { passed, rejected: [rejected] });
    await page.reload();
    await expectMarks(page, { passed, rejected: [rejected] });
    await expectNoOtherCheck(page);
    await expectNoInternalIds(page);
    await expectFitsPhone(page);
    expectCommands(
      `ads/${first}/pass`,
      `ads/${second}/pass`,
      `ads/${third}/qc`
    );
  });

  await test.step('the facts the passed ads use are checked by that alone; the one no ad uses is not', async () => {
    const used = (await readReview()).ads
      .filter((ad) => passed.includes(ad.asset_version_id))
      .flatMap((ad) => ad.facts.map((fact) => fact.statement));
    expect(used.length, 'the passed ads use facts').toBeGreaterThan(0);
    await page.goto(profileUrl);
    await expect(checkedByPass().first()).toBeVisible({ timeout: 60_000 });
    const all = await statementsOf(facts());
    expect(all).toContain(UNUSED_FACT.statement);
    expect(
      sorted(await statementsOf(checkedByPass())),
      'the profile says of the facts the passed ads use, and of no other, that a pass checked them'
    ).toEqual(sorted(new Set(used)));
    expect(used).not.toContain(UNUSED_FACT.statement);
    // Nobody is asked to check a fact here either (the audience still is).
    await expect(
      button(
        page.getByTestId('profile-facts'),
        en('ideas', 'profile-fact-check')
      )
    ).toHaveCount(0);
    await expectNoInternalIds(page);
    await shot(
      page,
      '35-profile-checked',
      page.getByTestId('profile-facts'),
      1064
    );
    expectCommands();
  });

  await test.step('"Download images" in the bar, once: no other page, and exactly the two passed ads', async () => {
    await openIdeas(page, ideasUrl);
    const bar = page.getByTestId('ideas-qc-bar');
    const download = button(bar, en('ideas', 'ideas-download-images'));
    await expect(download).toBeEnabled({ timeout: 60_000 });
    await expectPicturesDrawn(page.locator('main'));
    await shot(page, '32-pass-bar', claimOf(cardOf(page, passed[1])));
    const files: Download[] = [];
    const opened: Page[] = [];
    page.on('download', (file) => files.push(file));
    context.on('page', (other) => opened.push(other));

    // With the ideas in the path: each picture's own request ends the same way.
    const answer = await answerTo(
      page,
      `/ideas/${projectId}/download-intent`,
      () => download.click()
    );
    await expect(page.getByTestId('check-sheet')).toHaveCount(0);
    // By their ids, not by their pictures: two ads may be the same bytes in
    // Controlled Mock.
    const asked = answer.request().postDataJSON() as Schemas['DownloadIdeas'];
    expect(sorted(asked.asset_version_ids)).toEqual(sorted(passed));
    const { downloads } = (await answer.json()) as Schemas['IdeasDownload'];
    expect(sorted(downloads.map((item) => item.asset_version_id))).toEqual(
      sorted(passed)
    );
    await expect(bar).toContainText(
      en('ideas', 'check-done-title', { count: passed.length }),
      { timeout: 60_000 }
    );
    await expect
      .poll(() => files.length, {
        message: 'the browser got one file for each passed ad',
        timeout: 60_000,
      })
      .toBe(passed.length);
    for (const file of files) expect(await file.failure()).toBeNull();
    expect(sorted(files.map((file) => file.suggestedFilename()))).toEqual(
      sorted(downloads.map((item) => item.filename))
    );

    await expect(page).toHaveURL(ideasUrl);
    expect(opened, 'the download opens no other page').toHaveLength(0);
    await expectNoOtherCheck(page);
    await expectNoInternalIds(page);
    await expectFitsPhone(page);
    expectCommands('download-intent');
  });

  let made = '';

  await test.step('the rejected ad is made again with one paid start, its check included; with the page closed the new image is made and checked', async () => {
    const known = (await readReview()).ads.map((ad) => ad.asset_version_id);
    const undoOffer = await offerControlledMockRedo(page);
    await openIdeas(page, ideasUrl);
    await button(cardOf(page, rejected), en('ideas', 'qc-rejected')).click();
    const reject = page.getByTestId('qc-reject');
    await reject
      .getByLabel(en('ideas', 'qc-reason-unusable'), { exact: true })
      .check();
    const redo = button(reject, en('ideas', 'qc-reject-redo'));
    await expect(
      redo,
      'the reject page offers to make the ad again with the example supplier'
    ).toBeEnabled({ timeout: 60_000 });
    const quoted = page.waitForResponse(
      (response) => /\/image-quotes\/[^/]+$/.test(response.url()),
      { timeout: 60_000 }
    );
    await redo.click();
    const quote = (await (await quoted).json()) as Schemas['IdeasImageQuote'];
    expect(quote.check_included, 'the quote includes the check').toBe(true);
    expect(quote.quantity).toBe(1);
    expect(Number(quote.maximum_cost)).toBe(0);
    // One maximum for the image and its check, on the button that starts it.
    const confirm = button(
      reject,
      en('ideas', 'qc-reject-redo-confirm', {
        cost: en('ideas', 'paid-cost-with-check', { cost: '$0.00' }),
      })
    );
    await expect(confirm).toBeEnabled({ timeout: 60_000 });
    await expect(
      reject.getByText(en('ideas', 'paid-note-with-check'), { exact: true })
    ).toBeVisible();
    await expectPicturesDrawn(reject);
    await expectNoInternalIds(page);
    await expectFitsPhone(page);
    await shot(
      page,
      '33-redo-with-check',
      reject.getByRole('heading', { level: 1 }),
      1240
    );

    const answer = await answerTo(page, '/image-runs', () => confirm.click());
    const start = answer.request().postDataJSON() as Schemas['StartIdeasImage'];
    expect(start.quote_hash, 'the start confirms the number shown').toBe(
      quote.quote_hash
    );
    const started = (await answer.json()) as Schemas['IdeasImageStarted'];
    expect(started.checked, 'the check is ordered with the image').toBe(true);

    // Nobody looks: the server makes the image and checks it by itself.
    await undoOffer();
    await page.close();
    const fresh = async () =>
      (await readReview()).ads.filter(
        (ad) => !known.includes(ad.asset_version_id)
      );
    await expect
      .poll(
        async () => {
          // A thrown error would end the wait: one failed read is only a
          // value that does not match, and the next read decides.
          try {
            return (await fresh()).map((ad) => ad.blocked_by ?? 'can pass');
          } catch (error) {
            return String(error);
          }
        },
        {
          message:
            'with no page open, one new image is made and its check comes in',
          intervals: [1000, 3000],
          timeout: 300_000,
        }
      )
      .toEqual(['can pass']);
    const [ad] = await fresh();
    expect(ad.check_id, 'the new image has a check').toBeTruthy();
    made = ad.asset_version_id;
    expectCommands('feedback-drafts', `ads/${rejected}/qc`, 'image-runs');
  });

  await test.step('back on the page the new image is checked and passes; the rejected one stays rejected', async () => {
    page = await context.newPage();
    await openIdeas(page, ideasUrl);
    const card = cardOf(page, made);
    await expect(
      passOf(card),
      'the new image was checked by itself, so it can be passed'
    ).toBeVisible({ timeout: 300_000 });
    await expectMarks(page, { passed, rejected: [rejected] });
    await expect(cardOf(page, rejected)).toBeVisible();
    await expectPicturesDrawn(card);
    await expectPicturesDrawn(page.locator('main'));
    await expectNoInternalIds(page);
    await shot(page, '34-new-picture', claimOf(card));

    await passAd(page, made);
    passed = [...passed, made];
    await page.reload();
    await expectMarks(page, { passed, rejected: [rejected] });
    await expectNoOtherCheck(page);
    await expectNoInternalIds(page);
    await expectFitsPhone(page);
    expectCommands(`ads/${made}/pass`);
  });

  await test.step('take to test: round 1 starts with exactly the three passed ads, and no check on the way', async () => {
    const visited: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visited.push(frame.url());
    });
    await page
      .getByTestId('ideas-qc-bar')
      .getByTestId('ideas-take-to-test')
      .click();
    await page.waitForURL(/\/take-to-test$/);
    await expect(
      page.getByRole('heading', {
        name: en('tests', 'ladder-title', { count: passed.length }),
      })
    ).toBeVisible({ timeout: 60_000 });
    // Each claim is one group; every one has an ad that passed.
    await expect(page.getByTestId('ladder-group')).toHaveCount(claims.length);
    await page
      .getByLabel(en('tests', 'take-target-label'))
      .fill(String(TARGET_COST));
    await page
      .getByLabel(en('tests', 'ladder-budget-label'))
      .fill(String((claims.length * 20 * TARGET_COST) / 4));
    await expect(
      button(page, en('tests', 'take-days-option', { count: ROUND_DAYS }))
    ).toHaveAttribute('aria-pressed', 'true');
    const landing = page.getByLabel(en('tests', 'take-landing-label'));
    await expect(landing).toBeVisible({ timeout: 60_000 });
    await landing.fill(LANDING_PAGE);
    await expect(
      page.getByTestId('test-quote').getByText(en('tests', 'take-quote-stale'))
    ).toHaveCount(0, { timeout: 60_000 });
    const start = page.getByTestId('take-start');
    await expect(
      start,
      'every passed ad may leave, so the test can start'
    ).toBeEnabled({ timeout: 60_000 });
    await expect(page.getByTestId('ladder-left-out')).toHaveCount(0);
    await expectNoOtherCheck(page);
    await expectNoInternalIds(page);
    await expectFitsPhone(page);

    const answer = await answerTo(page, '/ladder', () => start.click());
    const created = (await answer.json()) as Schemas['MarketingTestDetail'];
    await openRoundPage(page);
    expect(page.url()).toContain(`/tests/${created.id}`);
    await expect(page.getByTestId('ladder-attribution')).toContainText(
      en('tests', 'ladder-window-1d_click')
    );
    await expectNoInternalIds(page);

    await expect(
      page.getByRole('heading', {
        name: en('tests', 'take-download-title', { count: passed.length }),
      })
    ).toBeVisible();
    // Which ads they are, by the round's own record.
    const { rounds } = await read<Schemas['MarketingTestDetail']>(
      `tests/${created.id}`
    );
    expect(rounds, 'the test has its first round and no other').toHaveLength(1);
    const { data: round } = await read<Schemas['ResourceEnvelope']>(
      `rounds/${rounds[0].id}`
    );
    expect(
      sorted(round.assets.map((asset) => asset.asset_version_id)),
      'round 1 compares exactly the passed ads'
    ).toEqual(sorted(passed));
    expect(
      sorted(
        (round.handoff?.entries ?? []).map((entry) => entry.asset_version_id)
      ),
      'its ad package holds exactly the passed ads'
    ).toEqual(sorted(passed));
    expect(
      visited.filter((url) => /[?&]check=/.test(url)),
      'no page of the old check was opened on the way'
    ).toEqual([]);
    expectCommands('ladder');
    // Whole, tests and rounds too: a round's own checks start at `ai-qc`.
    expect(
      sent.filter(
        ({ method, path }) =>
          method !== 'GET' && /(^|\/)(checks|ai-qc)(\/|$)/.test(path)
      ),
      'from the paste to round 1 no page ever started a check'
    ).toEqual([]);
    // A resume can start checks too, when a batch stopped at its checks step.
    expect(
      sent
        .filter(
          ({ method, path }) =>
            method !== 'GET' && /^first-batch(\/|$)/.test(path)
        )
        .map(({ path }) => path),
      'the pages sent the first batch its start and the one resume that chooses the model, and nothing else'
    ).toEqual([
      'first-batch',
      expect.stringMatching(/^first-batch\/[^/]+\/resume$/),
    ]);
  });
});
