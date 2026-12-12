/**
 * The test ladder on the real stack (ADR 0020, design §8, #326): claims,
 * then ways of telling, then elements, in Controlled Mock with the fictional
 * Acme Charge. One `test()`: the rounds build on each other.
 *
 * This part walks to round 1's result: a pasted paragraph becomes ad ideas;
 * quality check (one picture rejected only, the others passed); the check
 * before download; "take to test" with four answers; round 1's reports (the
 * start moves to the report's first day); the result, where one claim won.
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
import type { Page } from '@playwright/test';
import { expect, test } from '../golden-path/fixtures';
import { en } from '../support/copy';
import {
  LADDER_SKIP_REASON,
  PRODUCT_TEXT,
  SKIP_REASON,
  adsFirstEnabled,
  expectFitsPhone,
  expectNoInternalIds,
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
const ATTRIBUTION_1D_CLICK = '1-day click';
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
 * page the round is open on. The round's names are new each round.
 */
async function readPackageAds(page: Page): Promise<PackageAd[]> {
  await page
    .getByText(en('tests', 'run-package-names'), { exact: true })
    .click();
  const prefix = en('tests', 'take-ad-name', { name: '' });
  const lines = await page
    .locator('li')
    .filter({ hasText: en('tests', 'take-ad-name', { name: 'MA-' }) })
    .allInnerTexts();
  return lines.map((text) => {
    const line = text.split('\n').find((part) => part.includes(prefix)) ?? '';
    const name = line.slice(line.indexOf(prefix) + prefix.length).trim();
    return { name, claim: name.replace(/^MA-\S+ /, '').split(' / ')[0] };
  });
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

test('claims → ways of telling → elements: QC, round 1 and its result (Controlled Mock, Acme Charge)', async ({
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
    await shot(page, '20-qc');

    // Reject the first picture of the first claim, without redoing it.
    const rejected = cards.nth(claims[0][0]);
    await rejected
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
    await shot(page, '21-qc-reject');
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
    const sheet = page.getByTestId('check-sheet');
    await expect(
      sheet.getByRole('heading', { name: en('ideas', 'check-title') })
    ).toBeVisible({ timeout: 60_000 });
    await expect(sheet.locator('input[type="checkbox"]').first()).toBeVisible({
      timeout: 60_000,
    });
    const unticked = sheet.locator('input[type="checkbox"]:not(:checked)');
    while ((await unticked.count()) > 0) await unticked.first().check();
    const accept = sheet.getByRole('button', {
      name: en('ideas', 'check-finding-accept'),
      exact: true,
    });
    while ((await accept.count()) > 0) await accept.first().click();
    const downloads: unknown[] = [];
    page.on('download', (download) => downloads.push(download));
    await page
      .getByTestId('check-confirm-bar')
      .getByRole('button', { name: /^Confirm and download/ })
      .click();
    await expect
      .poll(() => downloads.length, { timeout: 60_000 })
      .toBe(passedCount);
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
    await expectNoInternalIds(page);
    await shot(page, '22-ladder-start');
    await expectFitsPhone(page);
  });

  await test.step('start: the checks, then the ad package', async () => {
    await page.getByTestId('take-start').click();
    const findings = page.getByTestId('test-open-findings');
    const pack = page.getByTestId('test-package');
    await expect(findings.or(pack)).toBeVisible({ timeout: 300_000 });
    if (await findings.isVisible()) {
      const reasons = findings.getByLabel(en('tests', 'take-accept-label'));
      for (let i = 0; i < (await reasons.count()); i++)
        await reasons
          .nth(i)
          .fill('Looked at both ads side by side; each shows its own claim.');
      await findings
        .getByRole('button', { name: en('tests', 'take-accept') })
        .click();
    }
    await expect(pack).toBeVisible({ timeout: 300_000 });
    await pack.getByTestId('test-open-run').click();
    await page.waitForURL(/\/tests\/[^/]+$/);
    await expect(page.getByTestId('ladder-run')).toBeVisible({
      timeout: 60_000,
    });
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
  let testUrl = '';

  await test.step('round 1 report: the first has four days, the second seven and replaces them; 1-day click, adds to cart; the start moves to the report’s first day', async () => {
    testUrl = page.url().split('?')[0];
    ads = await roundOneAds();
    // The package names each ad by its claim: that tells the groups apart.
    const claims = [...new Set(ads.map((ad) => ad.claim))].sort();
    expect(claims).toHaveLength(claimCount);
    const winningClaim = 1;
    const adsIn = (claim: number) =>
      ads.filter((ad) => ad.claim === claims[claim]).length;
    const claimOf = (ad: PackageAd) => claims.indexOf(ad.claim);
    const rows = (days: number): ReportRow[] =>
      Array.from({ length: days }, (_, day) =>
        ads.map((ad, index) => {
          const claim = claimOf(ad);
          return {
            day: isoDay(ROUND_1_FIRST_DAY + day),
            adId: String(ROUND_1_FIRST_AD_ID + index),
            adName: ad.name,
            // Every claim spends about the same (the group's amount split over
            // its ads); the daily numbers swing, so the ranges have a width.
            spend: (40 + 6 * claim + 2 * (day % 3)) / adsIn(claim),
            impressions: 1000,
            clicks: 25,
            purchases: 0,
            value: 0,
            // The winning claim costs far less per add to cart.
            adds: Math.round(
              (claim === winningClaim
                ? 36 + 2 * (day % 5)
                : 6 + 2 * (day % 3)) / adsIn(claim)
            ),
          };
        })
      ).flat();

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
    await expect(
      result
        .getByTestId('ladder-group')
        .filter({ hasText: en('tests', 'ladder-outcome-won') })
    ).toHaveCount(1);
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

  // Z.2 continues here: round 2 (ways of telling), round 3 (elements), "stop here".
});
