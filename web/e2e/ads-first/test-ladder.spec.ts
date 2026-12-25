/**
 * The test ladder on the real stack (ADR 0020, design §8, #326): claims,
 * then ways of telling, then elements, in Controlled Mock with the fictional
 * Acme Charge. One `test()`: the rounds build on each other.
 *
 * A pasted paragraph becomes ad ideas; quality check (one picture rejected
 * only, the others passed); the check before download; "take to test" with
 * four answers; round 1's reports (the start moves to the report's first day)
 * and result, where one claim won. Round 2 compares four ways of telling the
 * winning claim (two newly made, the cap raised), round 3 compares versions
 * of the winning way's headline by orders: exactly one version meets the goal.
 * The product's Results view (step 3 design 2026-12-23 §8, #422) says the same
 * with the test page's own numbers, marks it as example data, and offers
 * nothing to hand off to localization: example data never is.
 * "Stop here" ends the test and the page lists that one group. In Controlled
 * Mock the test ends `user_stopped` (`asset_only` is for BYOK rounds only).
 *
 * It needs the web built with NEXT_PUBLIC_MARKETAI_ADS_FIRST=true and
 * NEXT_PUBLIC_MARKETAI_TEST_LADDER=true (`docker-compose.ads-first.yml`,
 * `make test-ladder-e2e`); it skips itself otherwise. With the ladder switch
 * off the page has Keep, not QC, and this spec fails rather than skips.
 */
import { randomUUID } from 'crypto';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import type { Locator, Page } from '@playwright/test';
import { expect, readJson, test } from '../golden-path/fixtures';
import { en } from '../support/copy';
import {
  LADDER_SKIP_REASON,
  PRODUCT_TEXT,
  SKIP_REASON,
  adsFirstEnabled,
  expectFitsPhone,
  expectNoInternalIds as expectNoJourneyIds,
  provisionAdsFirst,
  shot,
  signUpOwner,
  testLadderEnabled,
  useControlledMock,
  type AdsFirstWorkspace,
} from './journey';

const RUN_SUFFIX = `tl-${randomUUID().slice(0, 8)}`;
const TARGET_COST = 30;
const LANDING_PAGE = 'https://acmecharge.example/home';
const AD_ACCOUNT = 'act_1234';
/** Round 1's days: seven, long past the day its result can be read. */
const ROUND_1_FIRST_DAY = -40;
const ROUND_DAYS = 7;
/** Each round has its own Meta ad ids: an id met in another round on overlapping days is refused. */
const ROUND_1_FIRST_AD_ID = 3001;
/** Round 2 and round 3 follow, seven days each, on later days. */
const ROUND_2_FIRST_DAY = -33;
const ROUND_2_FIRST_AD_ID = 4001;
const ROUND_3_FIRST_DAY = -26;
const ROUND_3_FIRST_AD_ID = 5001;
const ATTRIBUTION_1D_CLICK = '1-day click';
const ATTRIBUTION_7D_CLICK_1D_VIEW = '7-day click or 1-day view';
/** Budgets far above the cap, so each round needs the cap raised. */
const ROUND_2_BUDGET = 5000;
const ROUND_3_BUDGET = 7000;
/** Round 3: a day's spend is twice the ad's base times this swing; the base sets the cost per order. */
const DAY_SWING = [0.92, 1.05, 0.97, 1.08, 0.95, 1.03, 1.0];
const ORDERS_PER_GROUP_DAY = 4;
const IMPRESSIONS_PER_GROUP_DAY = 2000;
const CLICKS_PER_GROUP_DAY = 50;
/** The most new pictures one round passes; a stuck page fails with a message instead of looping. */
const MAX_STEPS = 40;
const NOT_QC =
  'The ideas page has no Pass / Reject: the web was built without NEXT_PUBLIC_MARKETAI_TEST_LADDER (it shows Keep). Build it with the switch on (make test-ladder-e2e).';

let provisioned: AdsFirstWorkspace;

// The ad account's time zone defaults to the browser's: UTC keeps the report's
// days, the planned days and the assertions on one calendar, all from `today`.
test.use({ timezoneId: 'UTC' });

test.beforeAll(async () => {
  test.skip(!adsFirstEnabled(), SKIP_REASON);
  test.skip(!testLadderEnabled(), LADDER_SKIP_REASON);
  provisioned = await provisionAdsFirst(RUN_SUFFIX);
});

test.afterAll(async () => {
  await provisioned?.prisma?.$disconnect();
  await provisioned?.domainDb?.$disconnect();
});

/**
 * The journey's guard for the ids the earlier blocks write (`prod_…`), and
 * the ladder's own: every record made by `new_id()` is `<prefix>_<32 hex>`
 * (`mround_…`, `mqc_…`), which the journey's pattern does not know.
 */
const LADDER_ID = /\b[a-z]{1,8}_[0-9a-f]{32}\b/;
async function expectNoInternalIds(page: Page) {
  await expectNoJourneyIds(page);
  await expect(page.locator('main')).not.toContainText(LADDER_ID);
}

/**
 * The round's quote says "Runs X to Y; the result is due around Z": Z is
 * `days` after X (a 7-day round: the last day is X + 6, then the attribution
 * wait plus one day; 2 + 1 for 1-day click, 8 + 1 for 7-day click, so 9 and 15).
 */
async function expectResultDueAfter(start: Locator, days: number) {
  const text = await start
    .getByText(/^Runs .+ to .+; the result is due around .+\.$/)
    .innerText();
  const match = /^Runs (.+) to (.+); the result is due around (.+)\.$/.exec(
    text.trim()
  );
  expect(match, `the dates line reads "${text}"`).not.toBeNull();
  const at = (value: string) => Date.parse(`${value} UTC`);
  const [first, last, due] = [match![1], match![2], match![3]].map(at);
  expect(Number.isNaN(first + last + due), `dates parse in "${text}"`).toBe(
    false
  );
  expect((last - first) / 86_400_000).toBe(ROUND_DAYS - 1);
  expect((due - first) / 86_400_000).toBe(days);
}

const today = new Date();

/** A calendar day `offset` days from today (UTC), as Meta's report writes it. */
function isoDay(offset: number): string {
  const day = new Date(today);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

/** A calendar day as the test pages write it in English. */
function dayText(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

/**
 * An ad as the package lists it: its Meta name, "MA-<key> <claim> / <way of
 * telling> #n", and the claim read from it.
 */
interface PackageAd {
  name: string;
  claim: string;
  /** What the name says after the claim, without the "#n". */
  way: string;
  /** The headline the package lists for this ad. */
  headline: string;
}

interface ReportRow {
  day: string;
  adId: string;
  adName: string;
  spend: number;
  impressions: number;
  clicks: number;
  purchases: number;
  value: number;
  /** Left out of the file when undefined (a round judged by orders). */
  adds?: number;
}

/** Meta's daily report. `adds` set to anything adds the adds-to-cart column. */
function reportCsv(rows: ReportRow[], attribution: string): string {
  const quoted = (text: string) => `"${text.replace(/"/g, '""')}"`;
  const withAdds = rows.some((row) => row.adds !== undefined);
  const head =
    'Day,Ad ID,Ad name,Amount spent (USD),Impressions,Link clicks,Purchases,Purchases conversion value' +
    (withAdds ? ',Adds to cart' : '') +
    ',Attribution setting';
  return `${[
    head,
    ...rows.map((row) =>
      [
        row.day,
        row.adId,
        quoted(row.adName),
        row.spend.toFixed(2),
        row.impressions,
        row.clicks,
        row.purchases,
        row.value.toFixed(2),
        ...(withAdds ? [row.adds ?? 0] : []),
        attribution,
      ].join(',')
    ),
  ].join('\n')}\n`;
}

/**
 * The ads a round's package lists ("Ad names in the package"), on the test
 * page the round is open on. The round's names are new each round. The fold
 * is opened only when it is closed, so a second call reads it too.
 */
async function readPackageAds(page: Page): Promise<PackageAd[]> {
  const summary = en('tests', 'run-package-names');
  const fold = page
    .locator('details')
    .filter({ has: page.getByText(summary, { exact: true }) });
  await expect(fold).toHaveCount(1);
  if (!(await fold.evaluate((el) => (el as HTMLDetailsElement).open)))
    await fold.getByText(summary, { exact: true }).click();
  await expect(fold).toHaveAttribute('open', '');
  const prefix = en('tests', 'take-ad-name', { name: '' });
  const lines = await fold
    .locator('li')
    .filter({ hasText: en('tests', 'take-ad-name', { name: 'MA-' }) })
    .allInnerTexts();
  return lines.map((text) => {
    const parts = text.split('\n').map((part) => part.trim());
    const line = parts.find((part) => part.includes(prefix)) ?? '';
    const name = line.slice(line.indexOf(prefix) + prefix.length).trim();
    const [claim, ...rest] = name.replace(/^MA-\S+ /, '').split(' / ');
    return {
      name,
      claim,
      way: rest.join(' / ').replace(/ #\d+$/, ''),
      headline: parts[0],
    };
  });
}

/** `total` shared out whole over `parts`, the part at `index` getting its share. */
function share(total: number, parts: number, index: number): number {
  return Math.floor(total / parts) + (index < total % parts ? 1 : 0);
}

/**
 * Seven days of a round judged by cost per add to cart: every group spends
 * about the same (its amount split over its ads) and the daily numbers swing,
 * so the ranges have a width. The winning group costs far less per add.
 */
function addsRows(
  ads: PackageAd[],
  groupOf: (ad: PackageAd) => number,
  winningGroup: number,
  firstDay: number,
  firstAdId: number,
  days: number = ROUND_DAYS
): ReportRow[] {
  const adsIn = (group: number) =>
    ads.filter((ad) => groupOf(ad) === group).length;
  return Array.from({ length: days }, (_, day) =>
    ads.map((ad, index) => {
      const group = groupOf(ad);
      return {
        day: isoDay(firstDay + day),
        adId: String(firstAdId + index),
        adName: ad.name,
        spend: (40 + 6 * group + 2 * (day % 3)) / adsIn(group),
        impressions: 1000,
        clicks: 25,
        purchases: 0,
        value: 0,
        adds: Math.round(
          (group === winningGroup ? 36 + 2 * (day % 5) : 6 + 2 * (day % 3)) /
            adsIn(group)
        ),
      };
    })
  ).flat();
}

/**
 * Seven days of a round judged by orders: each group has 4 orders, 2000
 * impressions and 50 clicks a day, split over its ads, and spends twice its
 * base times the day's swing. `bases` is the base per group.
 */
function ordersRows(
  ads: PackageAd[],
  groupOf: (ad: PackageAd) => number,
  bases: number[],
  firstDay: number,
  firstAdId: number
): ReportRow[] {
  const seen: number[] = bases.map(() => 0);
  const adsIn = (group: number) =>
    ads.filter((ad) => groupOf(ad) === group).length;
  const place = ads.map((ad) => seen[groupOf(ad)]++);
  return DAY_SWING.flatMap((swing, day) =>
    ads.map((ad, index) => {
      const group = groupOf(ad);
      const parts = adsIn(group);
      const orders = share(ORDERS_PER_GROUP_DAY, parts, place[index]);
      return {
        day: isoDay(firstDay + day),
        adId: String(firstAdId + index),
        adName: ad.name,
        spend: (2 * bases[group] * swing) / parts,
        impressions: share(IMPRESSIONS_PER_GROUP_DAY, parts, place[index]),
        clicks: share(CLICKS_PER_GROUP_DAY, parts, place[index]),
        purchases: orders,
        value: orders * 60,
      };
    })
  );
}

/**
 * Sends a full report on the open test page and confirms the matches the
 * short keys prefill. `moveStartTo` is the day the round's start moves to
 * (the report's first day), asked about on the first report only. `matches`
 * is how many matches the page suggests (a first report).
 */
async function sendReport(
  page: Page,
  file: string,
  { matches, moveStartTo }: { matches?: number; moveStartTo?: string }
) {
  await page.getByLabel(en('tests', 'run-report-file')).setInputFiles(file);
  await page.getByLabel(en('tests', 'run-report-account')).fill(AD_ACCOUNT);
  await page.getByTestId('report-upload-button').click();
  const bind = page.getByTestId('binding-confirm');
  await expect(bind).toBeVisible({ timeout: 60_000 });
  const confirmMatches = bind.getByTestId('binding-confirm-button');
  // A first report's matches are suggested from the short key in each ad's
  // name; a later report of the same ads finds them matched already.
  if (matches !== undefined) {
    await expect(bind.getByTestId('binding-row')).toHaveCount(matches);
    for (const row of await bind.getByTestId('binding-row').all())
      await expect(row).toContainText(en('tests', 'run-bind-suggested-ma_key'));
    await expect(confirmMatches).toHaveText(
      en('tests', 'run-bind-confirm', { count: matches })
    );
  }
  await expectNoInternalIds(page);
  await confirmMatches.click();
  if (moveStartTo) {
    const question = page.getByTestId('start-date-question');
    await expect(question).toContainText(
      en('tests', 'run-start-question', { day: dayText(moveStartTo) }),
      { timeout: 30_000 }
    );
    await question
      .getByRole('button', {
        name: en('tests', 'run-start-question-move', {
          day: dayText(moveStartTo),
        }),
      })
      .click();
  }
  const confirmReport = page.getByTestId('report-confirm-button');
  await expect(confirmReport).toBeVisible({ timeout: 30_000 });
  await confirmReport.click();
  await expect(page.getByTestId('report-counted')).toBeVisible({
    timeout: 30_000,
  });
}

/** "See the result": no reload, the page reads the round again after the command. */
async function viewResult(page: Page) {
  await page.getByTestId('see-result').first().click();
  const result = page.getByTestId('ladder-round-result').first();
  await expect(result.getByTestId('ladder-group').first()).toBeVisible({
    timeout: 60_000,
  });
  return result;
}

/**
 * Rejects one picture on the ideas page without redoing it: one reason, and
 * the page says Controlled Mock cannot redo; waits for its POST …/qc.
 */
async function rejectOnly(
  page: Page,
  card: Locator,
  { shotName }: { shotName?: string } = {}
) {
  await card
    .getByRole('button', { name: en('ideas', 'qc-reject'), exact: true })
    .click();
  const reject = page.getByTestId('qc-reject');
  await expect(reject).toBeVisible({ timeout: 60_000 });
  await reject
    .getByLabel(en('ideas', 'qc-reason-unusable'), { exact: true })
    .check();
  // Controlled Mock has no image model: redo is not offered, and the page says so.
  await expect(
    reject.getByText(en('ideas', 'qc-reject-cant-redo-settings'))
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    reject.getByRole('button', { name: en('ideas', 'qc-reject-redo') })
  ).toHaveCount(0);
  await expectNoInternalIds(page);
  if (shotName) await shot(page, shotName);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/ads\/[^/]+\/qc/.test(response.url()),
    { timeout: 60_000 }
  );
  await reject
    .getByRole('button', { name: en('ideas', 'qc-reject-only') })
    .click();
  expect((await saved).ok()).toBe(true);
  await expect(reject).toHaveCount(0, { timeout: 60_000 });
}

/**
 * Ticks every box on the check sheet and accepts every finding. Each click
 * must close one, so it stops (with a message) if more clicks than there
 * were at the start do not empty the list.
 */
async function tickAndAccept(page: Page) {
  const sheet = page.getByTestId('check-sheet');
  await expect(sheet.locator('input[type="checkbox"]').first()).toBeVisible({
    timeout: 60_000,
  });
  const unticked = sheet.locator('input[type="checkbox"]:not(:checked)');
  const boxes = await unticked.count();
  for (let step = 0; (await unticked.count()) > 0; step++) {
    if (step > boxes)
      throw new Error(
        `The check sheet still has unticked boxes after ${step} ticks (${boxes} at the start).`
      );
    await unticked.first().check();
  }
  const accept = sheet.getByRole('button', {
    name: en('ideas', 'check-finding-accept'),
    exact: true,
  });
  const findings = await accept.count();
  for (let step = 0; (await accept.count()) > 0; step++) {
    if (step > findings)
      throw new Error(
        `The check sheet still has open findings after ${step} accepts (${findings} at the start).`
      );
    await accept.first().click();
  }
}

/**
 * The check before download, on the open check sheet: ticks and accepts
 * everything, confirms, and waits for one download per picture it counts.
 * Returns how many pictures it downloaded.
 */
async function confirmCheckSheet(page: Page): Promise<number> {
  await expect(
    page
      .getByTestId('check-sheet')
      .getByRole('heading', { name: en('ideas', 'check-title') })
  ).toBeVisible({ timeout: 60_000 });
  await tickAndAccept(page);
  const confirm = page
    .getByTestId('check-confirm-bar')
    .getByRole('button', { name: /^Confirm and download/ });
  await expect(confirm).toBeEnabled({ timeout: 30_000 });
  const downloads: unknown[] = [];
  const onDownload = (download: unknown) => downloads.push(download);
  page.on('download', onDownload);
  await confirm.click();
  // The sheet says how many images it downloaded; the browser got files
  // for them (it may fold two identical files into one).
  const done = page.getByRole('heading', { name: /^Downloaded \d+ images?$/ });
  await expect(done).toBeVisible({ timeout: 60_000 });
  const count = Number(/\d+/.exec(await done.innerText())?.[0] ?? 1);
  await expect
    .poll(() => downloads.length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  expect(downloads.length).toBeLessThanOrEqual(count);
  page.off('download', onDownload);
  return count;
}

/** After "start": the checks (their findings accepted with a reason), then the package; opens the round's page. */
async function openRoundPage(page: Page) {
  const findings = page.getByTestId('test-open-findings');
  const pack = page.getByTestId('test-package');
  await expect(findings.or(pack)).toBeVisible({ timeout: 300_000 });
  if (await findings.isVisible()) {
    const reasons = findings.getByLabel(en('tests', 'take-accept-label'));
    for (let i = 0; i < (await reasons.count()); i++)
      await reasons
        .nth(i)
        .fill('Looked at the ads side by side; each shows its own way.');
    await findings
      .getByRole('button', { name: en('tests', 'take-accept') })
      .click();
  }
  await expect(pack).toBeVisible({ timeout: 300_000 });
  await pack.getByTestId('test-open-run').click();
  await page.waitForURL(/\/tests\/[^/]+$/);
  await expect(page.getByTestId('ladder-run')).toBeVisible({ timeout: 60_000 });
}

/**
 * Makes the next round's new ads in Controlled Mock with one click on the
 * paid button, then the missing pictures (the mock reuses a picture for an
 * identical prompt) or the checks, until the card says the new ads are made.
 */
async function makeNewAds(page: Page, button: RegExp) {
  const make = page.getByTestId('ladder-make');
  const first = make.getByRole('button', { name: button });
  await expect(first).toBeEnabled({ timeout: 60_000 });
  await first.click();
  const done = make.getByText(en('tests', 'ladder-make-done'));
  const left = make.getByRole('button', {
    name: /^Make the \d+ missing ads?|^Check the new ads/,
  });
  const alert = make.getByRole('alert');
  for (let pass = 0; pass < 6; pass++) {
    await expect(done.or(left).or(alert).first()).toBeVisible({
      timeout: 900_000,
    });
    if (await alert.count())
      throw new Error(
        `Making the new ads failed: ${await alert.first().innerText()}`
      );
    if (await done.isVisible()) return;
    await expect(left).toBeEnabled({ timeout: 60_000 });
    await left.click();
  }
  throw new Error('The new ads were still not all made after six passes.');
}

/**
 * On the ideas page: waits for the checks, then passes every new picture
 * (not the one rejected earlier), each waiting for its POST …/qc. Returns
 * how many it passed.
 */
async function passNewAds(page: Page, ideasUrl: string): Promise<number> {
  await page.goto(ideasUrl);
  await expect(page.getByTestId('ad-card').first()).toBeVisible({
    timeout: 120_000,
  });
  await expect(page.getByText(en('ideas', 'ideas-ad-checking'))).toHaveCount(
    0,
    { timeout: 300_000 }
  );
  const open = page
    .getByTestId('ad-card')
    .filter({
      hasNot: page.getByRole('button', {
        name: en('ideas', 'qc-rejected'),
        exact: true,
      }),
    })
    .getByRole('button', { name: en('ideas', 'qc-pass'), exact: true })
    .and(page.locator('button:not([aria-disabled])'));
  let passed = 0;
  for (; (await open.count()) > 0; passed++) {
    if (passed >= MAX_STEPS)
      throw new Error(
        `New pictures are still waiting to pass after ${MAX_STEPS} passes.`
      );
    const before = await open.count();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/ads\/[^/]+\/qc/.test(response.url()),
      { timeout: 60_000 }
    );
    await open.first().click();
    expect((await saved).ok()).toBe(true);
    await expect
      .poll(() => open.count(), { timeout: 30_000 })
      .toBeLessThan(before);
  }
  expect(
    passed,
    'the new ads made on the test page are on the ideas page'
  ).toBeGreaterThan(0);
  await expectNoInternalIds(page);
  return passed;
}

/**
 * Starts a later round from its step card (`query` is the address's
 * `next` and `element`): enters a budget above the cap, does the check
 * before download if the quote asks for it, raises the cap, and clicks
 * "Start round N". Returns once the round has started.
 */
async function startLaterRound(
  page: Page,
  address: string,
  ordinal: number,
  budget: number,
  {
    quoteShot,
    capShot,
    onQuote,
  }: {
    quoteShot: string;
    capShot: string;
    onQuote: (start: Locator) => Promise<void>;
  }
) {
  await page.goto(address);
  const start = page.getByTestId('ladder-round-start');
  await expect(start).toBeVisible({ timeout: 60_000 });
  const fillBudget = async () => {
    await start
      .getByLabel(en('tests', 'ladder-round-start-budget'))
      .fill(String(budget));
  };
  await fillBudget();
  const check = start.getByRole('link', { name: en('tests', 'take-go-check') });
  const cap = page.getByTestId('ladder-cap');
  const go = start
    .getByRole('button', { name: new RegExp(`^Start round ${ordinal}`) })
    .and(page.locator('button:enabled'));
  let raised = false;
  let checked = false;
  for (let step = 0; step < 6; step++) {
    await expect(
      (raised ? check.or(go) : check.or(cap).or(go)).first()
    ).toBeVisible({ timeout: 60_000 });
    if (await go.isVisible()) break;
    if (await check.isVisible()) {
      // The new pictures that passed need the check before download first.
      expect(checked, 'the check before download is asked for once').toBe(
        false
      );
      checked = true;
      await check.click();
      await confirmCheckSheet(page);
      await page.goto(address);
      await expect(start).toBeVisible({ timeout: 60_000 });
      await fillBudget();
      continue;
    }
    // Not enough money under the cap: raise it, as the card is prefilled.
    await expect(
      cap.getByLabel(en('tests', 'ladder-cap-budget'))
    ).not.toHaveValue('');
    await expectNoInternalIds(page);
    await shot(page, capShot, cap);
    await cap
      .getByRole('button', { name: en('tests', 'ladder-cap-raise') })
      .click();
    await expect(cap.getByText(/^The cap is now /)).toBeVisible({
      timeout: 60_000,
    });
    raised = true;
  }
  expect(raised, `round ${ordinal}'s budget was more than the cap`).toBe(true);
  await expect(go).toBeVisible({ timeout: 60_000 });
  await onQuote(start);
  await expectNoInternalIds(page);
  await shot(page, quoteShot, start);
  await go.click();
  await page.waitForURL(/\/take-to-test/, { timeout: 60_000 });
}

test('claims → ways of telling → elements, then stop here (Controlled Mock, Acme Charge)', async ({
  page,
}) => {
  test.setTimeout(30 * 60_000);
  const slug = provisioned.result.workspaceSlug;
  const files = mkdtempSync(path.join(tmpdir(), 'test-ladder-'));

  await test.step('the Owner signs up, enrolls MFA and the Workspace activates', async () => {
    await signUpOwner(page, provisioned, RUN_SUFFIX);
  });

  let ideasUrl = '';

  await test.step('a pasted paragraph becomes ad ideas, in Controlled Mock; the page has Pass / Reject, not Keep', async () => {
    await useControlledMock(page);
    await page.goto(`/w/${slug}/start`);
    await page.getByLabel(en('ideas', 'start-paste-label')).fill(PRODUCT_TEXT);
    const start = page.getByRole('button', {
      name: en('ideas', 'start-button', { cost: '$0.00' }),
    });
    await expect(start).toBeEnabled({ timeout: 30_000 });
    await start.click();
    const stop = page.getByTestId('reading-stop');
    await expect(stop).toHaveAttribute('data-reason', 'several_models', {
      timeout: 180_000,
    });
    await stop.getByRole('radio').first().check();
    await stop
      .getByRole('button', { name: en('ideas', 'stop-several_models-action') })
      .click();
    await page.waitForURL(new RegExp(`/w/${slug}/p/[^/]+/ideas$`), {
      timeout: 600_000,
    });
    ideasUrl = page.url();
    await expect(page.getByText(en('ideas', 'ideas-ad-checking'))).toHaveCount(
      0,
      { timeout: 300_000 }
    );
    const pass = page.getByRole('button', {
      name: en('ideas', 'qc-pass'),
      exact: true,
    });
    const keep = page.getByRole('button', {
      name: en('ideas', 'ideas-ad-keep'),
      exact: true,
    });
    await expect(pass.or(keep).first()).toBeVisible({ timeout: 120_000 });
    // A fail, not a skip: the web build must have the ladder switch on.
    if ((await pass.count()) === 0 || (await keep.count()) > 0)
      throw new Error(NOT_QC);
    await expectNoInternalIds(page);
  });

  /** The ad cards of each claim, in page order (a card's nearest section is its claim). */
  const claimCards = (): Promise<number[][]> =>
    page.getByTestId('ad-card').evaluateAll((cards) => {
      const sections: Element[] = [];
      const claims: number[][] = [];
      cards.forEach((card, index) => {
        const section = card.closest('section');
        if (!section) return;
        let at = sections.indexOf(section);
        if (at < 0) at = sections.push(section) - 1;
        (claims[at] ??= []).push(index);
      });
      return claims;
    });
  let claimCount = 0;
  let passedCount = 0;

  await test.step('QC: one picture is rejected only, with a reason; every claim gets two passes, each waiting for its POST …/qc', async () => {
    const cards = page.getByTestId('ad-card');
    const claims = await claimCards();
    claimCount = claims.length;
    expect(
      claimCount,
      'the ideas page has at least two claims'
    ).toBeGreaterThan(1);
    // Wait for the reviews to load (no loading text, a Pass button and a
    // loaded picture on the first card) so the shot shows the cards.
    const bar = page.getByTestId('ideas-qc-bar');
    await expect(bar).not.toContainText(en('ideas', 'qc-bar-loading'), {
      timeout: 60_000,
    });
    const firstCard = cards.first();
    await expect(
      firstCard.getByRole('button', {
        name: en('ideas', 'qc-pass'),
        exact: true,
      })
    ).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(
        () =>
          firstCard
            .locator('img')
            .first()
            .evaluate((img) => (img as HTMLImageElement).naturalWidth),
        { timeout: 60_000 }
      )
      .toBeGreaterThan(0);
    // The first claim, scrolled to: its pictures drawn, Pass / Reject under them.
    const firstClaim = firstCard.locator('xpath=ancestor::section[1]');
    await expect(
      firstClaim.getByText(en('ideas', 'ideas-ad-image-loading'))
    ).toHaveCount(0, { timeout: 60_000 });
    await shot(page, '20-qc', firstClaim);

    // Reject the first picture of the first claim, without redoing it.
    const rejected = cards.nth(claims[0][0]);
    await rejectOnly(page, rejected, { shotName: '21-qc-reject' });

    // The card says "Rejected" and the reason.
    await expect(cards.nth(claims[0][0])).toContainText(
      en('ideas', 'qc-rejected')
    );
    await expect(cards.nth(claims[0][0])).toContainText(
      en('ideas', 'qc-reason-unusable')
    );

    for (const [claim, indexes] of claims.entries()) {
      // The first claim lost a picture: it keeps what is left (at least one).
      const mine = indexes.filter((index) => index !== claims[0][0]);
      const wanted = claim === 0 ? 1 : 2;
      expect(
        mine.length,
        `claim ${claim + 1} has ${wanted} pictures that can be passed`
      ).toBeGreaterThanOrEqual(wanted);
      for (const index of mine.slice(0, claim === 0 ? mine.length : 2)) {
        const card = cards.nth(index);
        const done = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            /\/ads\/[^/]+\/qc/.test(response.url()),
          { timeout: 60_000 }
        );
        await card
          .getByRole('button', { name: en('ideas', 'qc-pass'), exact: true })
          .click();
        expect((await done).ok()).toBe(true);
        await expect(
          card.getByRole('button', { name: en('ideas', 'qc-passed') })
        ).toBeVisible({ timeout: 30_000 });
        passedCount++;
      }
    }
    await page.reload();
    await expect(
      page.getByRole('button', { name: en('ideas', 'qc-passed'), exact: true })
    ).toHaveCount(passedCount, { timeout: 60_000 });
    await expectNoInternalIds(page);
    await expectFitsPhone(page);
  });

  await test.step('the check before download covers the passed pictures', async () => {
    await page.goto(`${ideasUrl}?check=1`);
    expect(await confirmCheckSheet(page)).toBe(passedCount);
  });

  await test.step('take to test, round 1: four answers; the quote is about claims, one group each', async () => {
    await page.goto(ideasUrl);
    await page
      .getByTestId('ideas-qc-bar')
      .getByTestId('ideas-take-to-test')
      .click();
    await page.waitForURL(/\/take-to-test$/);
    await expect(page.getByTestId('ladder-claims-note')).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByTestId('ladder-claims-note')).toHaveText(
      en('tests', 'ladder-claims-note')
    );
    // Each claim is one group, with the ads that passed.
    await expect(page.getByTestId('ladder-group')).toHaveCount(claimCount);
    // 1. the target cost per order; 2. the store records adds to cart;
    // 3. this round's budget; 4. seven days.
    await page
      .getByLabel(en('tests', 'take-target-label'))
      .fill(String(TARGET_COST));
    await expect(
      page
        .getByTestId('ladder-adds-question')
        .getByRole('radio', { name: en('tests', 'ladder-adds-yes') })
    ).toBeChecked();
    await page
      .getByLabel(en('tests', 'ladder-budget-label'))
      .fill(String((claimCount * 20 * TARGET_COST) / 4));
    await expect(
      page.getByRole('button', {
        name: en('tests', 'take-days-option', { count: ROUND_DAYS }),
        exact: true,
      })
    ).toHaveAttribute('aria-pressed', 'true');
    const landing = page.getByLabel(en('tests', 'take-landing-label'));
    await expect(landing).toBeVisible({ timeout: 60_000 });
    await landing.fill(LANDING_PAGE);
    const quote = page.getByTestId('test-quote');
    await expect(quote.getByText(en('tests', 'take-quote-stale'))).toHaveCount(
      0,
      { timeout: 60_000 }
    );
    await expect(page.getByTestId('take-start')).toBeEnabled({
      timeout: 60_000,
    });
    // Seven days, then two days' wait: the result is due on the tenth day.
    await expect(quote).toContainText(
      /Runs 7 days, .+ to .+, then waits 2 days for Meta/
    );
    await expectNoInternalIds(page);
    await shot(page, '22-ladder-start');
    await expectFitsPhone(page);
  });

  await test.step('start: the checks, then the ad package', async () => {
    await page.getByTestId('take-start').click();
    await openRoundPage(page);
    await expect(page.getByTestId('ladder-attribution')).toContainText(
      en('tests', 'ladder-window-1d_click')
    );
    await expectNoInternalIds(page);
  });

  const roundOneAds = async () => {
    const ads = await readPackageAds(page);
    expect(ads).toHaveLength(passedCount);
    for (const ad of ads) expect(ad.name).toMatch(/^MA-[0-9a-f]{12} /);
    return ads;
  };
  let ads: PackageAd[] = [];
  let wonClaim = '';
  let testUrl = '';

  await test.step('round 1 report: the first has four days, the second seven and replaces them; 1-day click, adds to cart; the start moves to the report’s first day', async () => {
    testUrl = page.url().split('?')[0];
    ads = await roundOneAds();
    // The package names each ad by its claim: that tells the groups apart.
    const claims = [...new Set(ads.map((ad) => ad.claim))].sort();
    expect(claims).toHaveLength(claimCount);
    const winningClaim = 1;
    wonClaim = claims[winningClaim];
    const rows = (days: number): ReportRow[] =>
      addsRows(
        ads,
        (ad) => claims.indexOf(ad.claim),
        winningClaim,
        ROUND_1_FIRST_DAY,
        ROUND_1_FIRST_AD_ID,
        days
      );

    const firstDay = isoDay(ROUND_1_FIRST_DAY);
    const first = path.join(files, 'acme-charge-round-1-first.csv');
    writeFileSync(first, reportCsv(rows(4), ATTRIBUTION_1D_CLICK));
    await sendReport(page, first, {
      matches: ads.length,
      moveStartTo: firstDay,
    });
    await shot(page, '23a-round-1-report', page.getByTestId('report-counted'));

    await page
      .getByRole('button', { name: en('tests', 'run-report-another') })
      .click();
    const second = path.join(files, 'acme-charge-round-1-second.csv');
    writeFileSync(second, reportCsv(rows(ROUND_DAYS), ATTRIBUTION_1D_CLICK));
    await sendReport(page, second, {});
    // The four days both reports hold, for every ad.
    await expect(page.getByTestId('report-counted')).toContainText(
      en('tests', 'run-report-replaces', { count: 4 * ads.length })
    );
    await expect(page.getByTestId('test-numbers')).toBeVisible({
      timeout: 60_000,
    });
    await expectNoInternalIds(page);
  });

  await test.step('round 1’s result: one claim won; no goal wording on an add-to-cart round; the next step offers ways of telling', async () => {
    const result = await viewResult(page);
    await expect(result.getByTestId('ladder-group')).toHaveCount(claimCount);
    const won = result
      .getByTestId('ladder-group')
      .filter({ hasText: en('tests', 'ladder-outcome-won') });
    await expect(won).toHaveCount(1);
    // The group that won is the claim whose ads the report made cheapest.
    await expect(won).toContainText(wonClaim);
    // Cost per add to cart, not per order: the "meets the goal" wording is for round 3.
    await expect(result).not.toContainText(/Meets|goal/i);
    const steps = page.getByTestId('ladder-next-steps');
    await expect(steps).toContainText(
      en('tests', 'ladder-step-open-expressions')
    );
    await expect(
      steps.getByRole('button', {
        name: en('tests', 'ladder-step-open-expressions'),
      })
    ).toBeVisible();
    await expectNoInternalIds(page);
    await shot(page, '23-round-1-result', result);
    await expectFitsPhone(page);
    expect(page.url().split('?')[0]).toBe(testUrl);
  });

  const nextSteps = () => page.getByTestId('ladder-next-steps');

  await test.step('round 2: two more ways of telling the winning claim are thought of and made; the new ads pass review', async () => {
    await nextSteps()
      .getByRole('button', {
        name: en('tests', 'ladder-step-open-expressions'),
      })
      .click();
    await expect(page).toHaveURL(/next=expressions/);
    const make = page.getByTestId('ladder-make');
    await expect(make).toBeVisible({ timeout: 60_000 });
    const think = /^Think of 2 more ways of telling .+ · at most \$0\.00$/;
    await expect(make.getByRole('button', { name: think })).toBeEnabled({
      timeout: 60_000,
    });
    await expectNoInternalIds(page);
    await shot(page, '24-make-ways', make);
    await expectFitsPhone(page);
    await makeNewAds(page, think);
    await expectNoInternalIds(page);
    // The new ads are reviewed on the ideas page: all of them pass.
    expect(await passNewAds(page, ideasUrl)).toBeGreaterThan(0);
  });

  await test.step('round 2: the quote lists four ways of telling; the check before download, the cap raised, round 2 started', async () => {
    await startLaterRound(
      page,
      `${testUrl}?next=expressions`,
      2,
      ROUND_2_BUDGET,
      {
        quoteShot: '25-round-2-quote',
        capShot: '26-cap',
        onQuote: async (start) => {
          await expect(start).toContainText(
            en('tests', 'ladder-groups-expressions', { count: 4 })
          );
          await expect(start).toContainText(
            en('tests', 'ladder-metric-cost_per_add_to_cart')
          );
          await expect(start).toContainText(
            en('tests', 'ladder-window-1d_click')
          );
          // Result on the tenth day counted from the start: 9 days after it.
          await expectResultDueAfter(start, 9);
        },
      }
    );
    await openRoundPage(page);
    await expect(page.getByTestId('ladder-attribution')).toContainText(
      en('tests', 'ladder-window-1d_click')
    );
    await expect(page.getByTestId('ladder-progress')).toBeVisible();
    await expectNoInternalIds(page);
  });

  let ads2: PackageAd[] = [];
  let winningWay = '';

  await test.step('round 2 report: 1-day click, adds to cart, this round’s own ads; one way of telling won', async () => {
    expect(page.url().split('?')[0]).toBe(testUrl);
    ads2 = await readPackageAds(page);
    for (const ad of ads2) expect(ad.name).toMatch(/^MA-[0-9a-f]{12} /);
    expect(
      new Set(ads2.map((ad) => ad.name)).size,
      'round 2 has its own ad names'
    ).toBe(ads2.length);
    expect(
      ads2.every((ad) => !ads.some((first) => first.name === ad.name)),
      'no round 1 ad name comes back'
    ).toBe(true);
    // Round 2 compares ways of telling the one winning claim.
    expect(new Set(ads2.map((ad) => ad.claim)).size).toBe(1);
    const ways = [...new Set(ads2.map((ad) => ad.way))].sort();
    expect(ways).toHaveLength(4);
    // A way of telling with two pictures wins, so round 3 makes a version's
    // picture from each of two originals. Controlled Mock draws a way's two
    // pictures, and those versions, from one prompt each; every picture is
    // still its own (#341), so checking them together pairs all of them.
    const doubled = ways.filter(
      (way) => ads2.filter((ad) => ad.way === way).length === 2
    );
    expect(doubled.length, 'a way of telling has two pictures').toBeGreaterThan(
      0
    );
    winningWay = doubled[0];
    test.info().annotations.push({
      type: 'round-2-ads-per-way',
      description: JSON.stringify(
        ways.map((way) => [way, ads2.filter((ad) => ad.way === way).length])
      ),
    });
    const file = path.join(files, 'acme-charge-round-2.csv');
    writeFileSync(
      file,
      reportCsv(
        addsRows(
          ads2,
          (ad) => ways.indexOf(ad.way),
          ways.indexOf(winningWay),
          ROUND_2_FIRST_DAY,
          ROUND_2_FIRST_AD_ID
        ),
        ATTRIBUTION_1D_CLICK
      )
    );
    await sendReport(page, file, {
      matches: ads2.length,
      moveStartTo: isoDay(ROUND_2_FIRST_DAY),
    });
    await expect(page.getByTestId('test-numbers')).toBeVisible({
      timeout: 60_000,
    });
    await expectNoInternalIds(page);
    const result = await viewResult(page);
    await expect(result.getByTestId('ladder-group')).toHaveCount(4);
    await expect(
      result
        .getByTestId('ladder-group')
        .filter({ hasText: en('tests', 'ladder-outcome-won') })
    ).toHaveCount(1);
    await expect(result).not.toContainText(/Meets|goal/i);
    await expect(
      nextSteps().getByRole('button', {
        name: en('tests', 'ladder-step-open-elements'),
      })
    ).toBeVisible();
    await expectNoInternalIds(page);
  });

  await test.step('round 3: two versions with a new headline are made and pass review', async () => {
    await nextSteps()
      .getByRole('button', { name: en('tests', 'ladder-step-open-elements') })
      .click();
    await expect(page).toHaveURL(/next=elements/);
    const make = page.getByTestId('ladder-make');
    await expect(make).toBeVisible({ timeout: 60_000 });
    // The choice is the address's `element`, so the radio changes once the
    // address does: click it, then wait for both.
    const headline = make.getByRole('radio', {
      name: en('tests', 'ladder-element-headline'),
    });
    await headline.click();
    await expect(page).toHaveURL(/element=headline/);
    await expect(headline).toBeChecked();
    const versions = /^Make 2 versions with a new headline · at most \$0\.00$/;
    await expect(make.getByRole('button', { name: versions })).toBeEnabled({
      timeout: 60_000,
    });
    await expectNoInternalIds(page);
    await makeNewAds(page, versions);
    expect(await passNewAds(page, ideasUrl)).toBeGreaterThan(0);
  });

  await test.step('round 3: the quote is judged by orders, 7-day click or 1-day view; the cap raised again, round 3 started', async () => {
    await startLaterRound(
      page,
      `${testUrl}?next=elements&element=headline`,
      3,
      ROUND_3_BUDGET,
      {
        quoteShot: '27-round-3-quote',
        capShot: '26b-cap-again',
        onQuote: async (start) => {
          await expect(start).toContainText(en('tests', 'ladder-metric-cpa'));
          await expect(start).toContainText(
            en('tests', 'ladder-window-7d_click_1d_view')
          );
          await expect(start).toContainText(
            en('tests', 'ladder-groups-elements', { count: 3 })
          );
          // Result on the sixteenth day counted from the start: 15 days after it.
          await expectResultDueAfter(start, 15);
          await expectFitsPhone(page);
        },
      }
    );
    await openRoundPage(page);
    await expect(page.getByTestId('ladder-attribution')).toContainText(
      en('tests', 'ladder-window-7d_click_1d_view')
    );
    await expectNoInternalIds(page);
  });

  let winnerLabel = '';
  let cheapestHeadline = '';
  let dearerHeadline = '';

  await test.step('round 3 report: 7-day click or 1-day view; the original and two versions of the headline; only one version meets the goal by orders', async () => {
    expect(page.url().split('?')[0]).toBe(testUrl);
    const ads3 = await readPackageAds(page);
    expect(ads3.length).toBeGreaterThan(2);
    for (const ad of ads3) expect(ad.name).toMatch(/^MA-[0-9a-f]{12} /);
    // The package carries each ad's headline: the original's, or a version's
    // new one (design §8 #7). The groups are told apart by it.
    const headlines = [...new Set(ads3.map((ad) => ad.headline))].sort(
      (a, b) => a.length - b.length || a.localeCompare(b)
    );
    test.info().annotations.push({
      type: 'round-3-ads',
      description: JSON.stringify(
        ads3.map((ad) => ({ way: ad.way, headline: ad.headline }))
      ),
    });
    expect(
      headlines,
      'the package lists the original headline and the two versions’ new ones'
    ).toHaveLength(3);
    const [original, ...versionHeadlines] = headlines;
    // The bases below: [70, 40, 64] by headline, so the second is the cheapest.
    // Controlled Mock names a version "<original> <n>" in the package and
    // "Version <n> of the headline" in the result's group label.
    const versionNumber = (headline: string) =>
      headline.slice(headlines[0].length).trim();
    cheapestHeadline = `Version ${versionNumber(headlines[1])} of the headline`;
    dearerHeadline = `Version ${versionNumber(headlines[2])} of the headline`;
    expect(cheapestHeadline).not.toBe(dearerHeadline);
    for (const headline of versionHeadlines) {
      expect(headline).not.toBe(original);
      expect(headline.startsWith(original)).toBe(true);
    }
    expect(
      new Set(ads3.map((ad) => ad.way)),
      'the versions are of the way that won round 2'
    ).toEqual(new Set([winningWay]));
    // Each version has a picture made from each of the original's two (#341).
    for (const headline of headlines)
      expect(
        ads3.filter((ad) => ad.headline === headline),
        `two pictures of "${headline}"`
      ).toHaveLength(2);
    // Original: about $35 an order (misses); the first version about $20
    // (meets the goal of $30); the second about $32 (misses).
    const file = path.join(files, 'acme-charge-round-3.csv');
    writeFileSync(
      file,
      reportCsv(
        ordersRows(
          ads3,
          (ad) => headlines.indexOf(ad.headline),
          [70, 40, 64],
          ROUND_3_FIRST_DAY,
          ROUND_3_FIRST_AD_ID
        ),
        ATTRIBUTION_7D_CLICK_1D_VIEW
      )
    );
    await sendReport(page, file, {
      matches: ads3.length,
      moveStartTo: isoDay(ROUND_3_FIRST_DAY),
    });
    await expect(page.getByTestId('test-numbers')).toBeVisible({
      timeout: 60_000,
    });
    await expectNoInternalIds(page);
  });

  await test.step('round 3’s result: exactly one version meets the goal by orders', async () => {
    const result = await viewResult(page);
    const groups = result.getByTestId('ladder-group');
    await expect(groups).toHaveCount(3);
    const meets = groups.filter({
      hasText: en('tests', 'run-result-status-meets_goal'),
    });
    await expect(meets).toHaveCount(1);
    await expect(result).toContainText('met the goal by orders');
    winnerLabel = (await meets.locator('p').first().innerText()).trim();
    // The cheapest version (base 40) is the one that met the goal, not the other.
    expect(winnerLabel).toContain(cheapestHeadline);
    expect(winnerLabel).not.toContain(dearerHeadline);
    test.info().annotations.push({
      type: 'round-3-groups',
      description: JSON.stringify(await groups.allInnerTexts()),
    });
    await expectNoInternalIds(page);
    await shot(page, '28-round-3-result', result);
  });

  await test.step('the Results view: the same sentence and numbers; example data is marked and nothing can be handed off to localization', async () => {
    // The test page has nothing to hand off: the group met the goal on example data.
    await expect(page.getByTestId('ladder-mock')).toBeVisible();
    await expect(page.getByTestId('group-handoff')).toHaveCount(0);
    const onTestPage = await page
      .getByTestId('ladder-round-result')
      .first()
      .getByTestId('ladder-group')
      .filter({ hasText: en('tests', 'run-result-status-meets_goal') })
      .innerText();

    await page.getByTestId('product-view-results').click();
    const results = page.getByTestId('product-conclusion');
    await expect(
      results.getByRole('heading', { name: en('tests', 'conclusion-title') })
    ).toBeVisible({ timeout: 60_000 });
    // The sentence on top names the version that met the goal, and says it is example data.
    const summary = results.getByTestId('conclusion-summary');
    await expect(summary).toHaveAttribute('data-kind', 'passed_by_orders');
    await expect(summary.getByTestId('conclusion-sentence')).toContainText(
      winnerLabel
    );
    await expect(summary.getByTestId('conclusion-sentence')).toContainText(
      'met the goal by orders'
    );
    await expect(summary.getByTestId('conclusion-mock')).toHaveText(
      en('tests', 'ladder-mock-note')
    );
    // Round by round, newest first: three rounds, each read, and the group
    // that met the goal carries the numbers the test page shows for it.
    const rounds = results.getByTestId('conclusion-round');
    await expect(rounds).toHaveCount(3);
    for (const index of [0, 1, 2])
      await expect(rounds.nth(index)).toHaveAttribute('data-status', 'read');
    await expect(
      rounds.nth(0).getByTestId('conclusion-round-sentence')
    ).toContainText(winnerLabel);
    const passed = rounds
      .nth(0)
      .getByTestId('ladder-group')
      .filter({
        hasText: en('tests', 'run-result-status-meets_goal'),
      });
    await expect(passed).toHaveCount(1);
    const lines = await passed.locator('p').allInnerTexts();
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) expect(onTestPage).toContain(line.trim());
    // What can follow: nothing is handed off on example data, no link to
    // localization, and scaling is "not yet".
    const next = results.getByTestId('conclusion-after-pass');
    await expect(next.getByTestId('conclusion-handoff-mock')).toHaveText(
      en('tests', 'conclusion-handoff-mock')
    );
    await expect(next.getByTestId('conclusion-handoff')).toHaveCount(0);
    await expect(next.getByRole('link')).toHaveCount(0);
    await expect(next.getByTestId('conclusion-scale')).toContainText(
      en('tests', 'conclusion-scale-not-yet')
    );
    // What the product's tests compared: every claim of round 1 and every
    // way of telling of round 2.
    await expect(results.getByTestId('conclusion-finding')).toHaveCount(
      claimCount + 4
    );
    // The page holds links only: nothing on it starts or pays for anything.
    await expect(results.getByRole('button')).toHaveCount(0);
    await expectNoInternalIds(page);
    await shot(page, '36-results');
    await shot(page, '37-results-next', next);
    await expectFitsPhone(page);

    // Localization offers no source from this test.
    const sources = await readJson<{ eligible_sources: unknown[] }>(
      await page.request.get(`/api/domain/v1/w/${slug}/localization/workspace`)
    );
    expect(sources.eligible_sources).toEqual([]);

    await results.getByTestId('conclusion-open-test').click();
    await expect(page).toHaveURL(testUrl);
    await expect(page.getByTestId('ladder-end')).toBeVisible({
      timeout: 60_000,
    });
  });

  await test.step('stop here: the test ends; the page lists the one combination that met the goal by orders', async () => {
    await page
      .getByTestId('ladder-end')
      .getByRole('button', { name: en('tests', 'ladder-next-end') })
      .click();
    await expect(
      page.getByText(en('tests', 'ladder-end-explain'))
    ).toBeVisible();
    await page
      .getByRole('button', { name: en('tests', 'ladder-end-confirm') })
      .click();
    await expect(
      page.getByRole('heading', { name: en('tests', 'ladder-progress-ended') })
    ).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('ladder-end')).toHaveCount(0);
    // In Controlled Mock the test ends "stopped by you": `asset_only` is for
    // BYOK rounds. The section is read from the groups' goals, whatever the reason.
    const standing = page.getByTestId('ladder-standing');
    await expect(
      standing.getByRole('heading', {
        name: en('tests', 'ladder-standing-passed'),
      })
    ).toBeVisible();
    await expect(standing.getByRole('listitem')).toHaveCount(1);
    await expect(standing.getByRole('listitem')).toContainText(winnerLabel);
    await expect(
      standing.getByText(en('tests', 'ladder-standing-not-ready'))
    ).toBeVisible();
    await expect(page.getByTestId('ladder-mock')).toHaveText(
      en('tests', 'ladder-mock-note')
    );
    await expectNoInternalIds(page);
    await shot(page, '29-ended');
    await expectFitsPhone(page);
  });

  await test.step('the ad ideas page: the claims carry the rounds they were in', async () => {
    await page.goto(ideasUrl);
    const chips = page.getByTestId('ideas-claim-round');
    await expect(chips.first()).toBeVisible({ timeout: 60_000 });
    // Each claim carries the claims round it was in (the ways and elements
    // rounds are not claims): one label per claim, and the winner says so.
    await expect(chips).toHaveCount(claimCount);
    await expect(
      chips.filter({
        hasText: en('ideas', 'ideas-claim-round-won', { ordinal: 1 }),
      })
    ).toHaveCount(1);
    await expect(chips.filter({ hasText: /^Round 1 · / })).toHaveCount(
      claimCount
    );
    await expectNoInternalIds(page);
  });
});
