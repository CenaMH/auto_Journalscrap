import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DateTime } from 'luxon';
import { initializeDatabase } from '../server/database/db';
import { loadConfig } from '../server/config';
import { getMonitoringWindowInfo, TEHRAN_TZ } from '../server/monitoring/cycleManager';
import { MonitoringEngine } from '../server/monitoring/monitor';
import { HttpFetcher, HttpResponseData } from '../server/scrapers/base';
import { SourceHealthStatus, TimingClassification } from '../shared/types';

function createMockFetcher(routes: Record<string, () => HttpResponseData | Promise<HttpResponseData>>): HttpFetcher {
  return {
    async fetchText(url: string): Promise<HttpResponseData> {
      const handler = routes[url];
      if (!handler) {
        return {
          url,
          finalUrl: url,
          status: 404,
          contentType: 'text/html',
          body: '<html><title>Not Found</title></html>',
          blockedReason: null,
        };
      }
      return handler();
    },
  };
}

function buildArticleHtml(params: {
  title: string;
  doi: string;
  pubDate: string;
  abstract: string;
  pubTimeIso?: string;
}): string {
  return `
    <!doctype html>
    <html>
      <head>
        <meta name="citation_title" content="${params.title}" />
        <meta name="citation_doi" content="${params.doi}" />
        <meta name="citation_author" content="Jane Doe" />
        ${
          params.pubTimeIso
            ? `<meta property="article:published_time" content="${params.pubTimeIso}" />`
            : `<meta name="citation_online_date" content="${params.pubDate}" />`
        }
      </head>
      <body>
        <div class="article-header">
          <p>Published Online: ${params.pubTimeIso ? params.pubTimeIso : params.pubDate}</p>
        </div>
        <section class="abstract">${params.abstract}</section>
      </body>
    </html>
  `;
}

function disableAllExcept(db: ReturnType<typeof initializeDatabase>, slugs: string[]) {
  db.prepare('UPDATE sources SET enabled = 0').run();
  for (const slug of slugs) {
    db.prepare('UPDATE sources SET enabled = 1 WHERE slug = ?').run(slug);
  }
}

test('18 & 21. Initial baseline behavior vs post-baseline new article detection', async () => {
  const db = initializeDatabase(':memory:');
  disableAllExcept(db, ['bmj']);

  let phase = 1;
  const article1Url = 'https://www.bmj.com/content/395/bmj-2026-0001';
  const article2Url = 'https://www.bmj.com/content/395/bmj-2026-0002';

  const fetcher = createMockFetcher({
    'https://www.bmj.com/research/research': () => ({
      url: 'https://www.bmj.com/research/research',
      finalUrl: 'https://www.bmj.com/research/research',
      status: 200,
      contentType: 'text/html',
      body:
        phase === 1
          ? `<article><h2><a href="${article1Url}">Baseline Systematic Review of Blood Pressure Apps</a></h2></article>`
          : `<article><h2><a href="${article1Url}">Baseline Systematic Review of Blood Pressure Apps</a></h2></article>
             <article><h2><a href="${article2Url}">Newly Published Systematic Review of GLP-1 Agonists</a></h2></article>`,
    }),
    [article1Url]: () => ({
      url: article1Url,
      finalUrl: article1Url,
      status: 200,
      contentType: 'text/html',
      body: buildArticleHtml({
        title: 'Baseline Systematic Review of Blood Pressure Apps',
        doi: '10.1136/bmj-2026-0001',
        pubDate: '2026-12-01',
        abstract:
          'We searched MEDLINE, Embase, and Cochrane Library using predefined inclusion and exclusion criteria, screened studies, extracted data, assessed risk of bias, and synthesized findings.',
      }),
    }),
    [article2Url]: () => ({
      url: article2Url,
      finalUrl: article2Url,
      status: 200,
      contentType: 'text/html',
      body: buildArticleHtml({
        title: 'Newly Published Systematic Review of GLP-1 Agonists',
        doi: '10.1136/bmj-2026-0002',
        pubDate: '2026-12-01',
        abstract:
          'We searched MEDLINE, Embase, and Cochrane Library using predefined inclusion and exclusion criteria, two independent reviewers screened studies, extracted data, assessed risk of bias with RoB 2, and pooled results.',
      }),
    }),
  });

  const engine = new MonitoringEngine({
    db,
    config: loadConfig({ dbPath: ':memory:' }),
    fetcher,
    allowLocalInTests: true,
    enableSupplementaryLookup: false,
  });

  // Scan 1 at 19:01 Iran -> Baseline scan inside Dec 1 18:30 -> Dec 2 18:29 cycle
  const baselineTime = DateTime.fromISO('2026-12-01T19:01:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const s1 = await engine.runScanAllSources({ triggerType: 'BASELINE', referenceUtc: baselineTime });
  assert.equal(s1.newArticlesInScan, 1);

  const row1 = db.prepare('SELECT timing_classification FROM articles WHERE doi = ?').get('10.1136/bmj-2026-0001') as {
    timing_classification: string;
  };
  assert.equal(row1.timing_classification, TimingClassification.INITIAL_SCAN_UNVERIFIED);

  // Scan 2 at 19:06 Iran -> New article appears after baseline
  phase = 2;
  const secondTime = DateTime.fromISO('2026-12-01T19:06:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const s2 = await engine.runScanAllSources({ triggerType: 'SCHEDULED', referenceUtc: secondTime });
  assert.equal(s2.articlesDiscoveredInScan, 2);
  assert.equal(s2.newArticlesInScan, 1);

  const row2 = db.prepare('SELECT timing_classification FROM articles WHERE doi = ?').get('10.1136/bmj-2026-0002') as {
    timing_classification: string;
  };
  assert.equal(row2.timing_classification, TimingClassification.OBSERVED_IN_WINDOW);
  db.close();
});

test('19 & 20. Duplicate DOI detection and same article appearing on multiple sources', async () => {
  const db = initializeDatabase(':memory:');
  disableAllExcept(db, ['jama', 'jama_network_open']);

  const sharedDoi = '10.1001/jama.2026.55555';
  const urlA = 'https://jamanetwork.com/journals/jama/fullarticle/55555';
  const urlB = 'https://jamanetwork.com/journals/jamanetworkopen/fullarticle/55555-mirror';

  const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
    <title>Shared Evidence Synthesis on Cardiac Rehab: A Systematic Review</title>
    <link>${urlA}</link>
  </item></channel></rss>`;

  const fetcher = createMockFetcher({
    'https://jamanetwork.com/rss/site_3/onlineFirst_67.xml': () => ({
      url: 'https://jamanetwork.com/rss/site_3/onlineFirst_67.xml',
      finalUrl: 'https://jamanetwork.com/rss/site_3/onlineFirst_67.xml',
      status: 200,
      contentType: 'application/xml',
      body: rssXml,
    }),
    'https://jamanetwork.com/journals/jamanetworkopen/currentissue': () => ({
      url: 'https://jamanetwork.com/journals/jamanetworkopen/currentissue',
      finalUrl: 'https://jamanetwork.com/journals/jamanetworkopen/currentissue',
      status: 200,
      contentType: 'text/html',
      body: `<article><h3><a href="${urlB}">Shared Evidence Synthesis on Cardiac Rehab: A Systematic Review</a></h3></article>`,
    }),
    [urlA]: () => ({
      url: urlA,
      finalUrl: urlA,
      status: 200,
      contentType: 'text/html',
      body: buildArticleHtml({
        title: 'Shared Evidence Synthesis on Cardiac Rehab: A Systematic Review',
        doi: sharedDoi,
        pubDate: '2026-12-01',
        abstract:
          'We searched MEDLINE, Embase, and Cochrane Library using predefined inclusion and exclusion criteria, screened studies, extracted data, and assessed risk of bias.',
      }),
    }),
    [urlB]: () => ({
      url: urlB,
      finalUrl: urlB,
      status: 200,
      contentType: 'text/html',
      body: buildArticleHtml({
        title: 'Shared Evidence Synthesis on Cardiac Rehab: A Systematic Review',
        doi: sharedDoi,
        pubDate: '2026-12-01',
        abstract:
          'We searched MEDLINE, Embase, and Cochrane Library using predefined inclusion and exclusion criteria, screened studies, extracted data, and assessed risk of bias.',
      }),
    }),
  });

  const engine = new MonitoringEngine({
    db,
    config: loadConfig({ dbPath: ':memory:' }),
    fetcher,
    allowLocalInTests: true,
    enableSupplementaryLookup: false,
  });

  const t = DateTime.fromISO('2026-12-01T19:15:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  await engine.runScanAllSources({ triggerType: 'SCHEDULED', referenceUtc: t });

  const articleCount = (db.prepare('SELECT COUNT(*) AS c FROM articles').get() as { c: number }).c;
  const observationCount = (db.prepare('SELECT COUNT(*) AS c FROM article_observations').get() as { c: number }).c;
  const logCount = (
    db.prepare("SELECT COUNT(*) AS c FROM application_logs WHERE event_type = 'ARTICLE_DISCOVERED'").get() as { c: number }
  ).c;

  // Exactly ONE main article record and ONE discovery log entry, while BOTH source observations are preserved
  assert.equal(articleCount, 1);
  assert.equal(observationCount, 2);
  assert.equal(logCount, 1);
  db.close();
});

test('22. Manual Scan Now executes immediately and preserves both scan & full cycle counts', async () => {
  const db = initializeDatabase(':memory:');
  disableAllExcept(db, ['lancet']);

  const artUrl = 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)10001-1/fulltext';
  const fetcher = createMockFetcher({
    'https://www.thelancet.com/rssfeed/lancet_online.xml': () => ({
      url: 'https://www.thelancet.com/rssfeed/lancet_online.xml',
      finalUrl: 'https://www.thelancet.com/rssfeed/lancet_online.xml',
      status: 200,
      contentType: 'application/rss+xml',
      body: `<rss version="2.0"><channel><item><title>Global Vaccine Efficacy: A Systematic Review and Meta-Analysis</title><link>${artUrl}</link></item></channel></rss>`,
    }),
    [artUrl]: () => ({
      url: artUrl,
      finalUrl: artUrl,
      status: 200,
      contentType: 'text/html',
      body: buildArticleHtml({
        title: 'Global Vaccine Efficacy: A Systematic Review and Meta-Analysis',
        doi: '10.1016/S0140-6736(26)10001-1',
        pubDate: '2026-12-01',
        abstract:
          'We searched MEDLINE, Embase, and Cochrane Library with predefined inclusion and exclusion criteria, screened studies, extracted data, assessed risk of bias, and pooled estimates.',
      }),
    }),
  });

  const engine = new MonitoringEngine({
    db,
    config: loadConfig({ dbPath: ':memory:' }),
    fetcher,
    allowLocalInTests: true,
    enableSupplementaryLookup: false,
  });

  const t1 = DateTime.fromISO('2026-12-01T19:02:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const r1 = await engine.runScanAllSources({ triggerType: 'MANUAL_SCAN_NOW', referenceUtc: t1 });
  assert.equal(r1.triggerType, 'MANUAL_SCAN_NOW');
  assert.equal(r1.newFlaggedInScan, 1);
  assert.equal(r1.currentCycleTotalFlagged, 1);

  // Second Scan Now shows 0 new articles while still showing full cycle flagged count = 1
  const t2 = DateTime.fromISO('2026-12-01T19:03:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const r2 = await engine.runScanAllSources({ triggerType: 'MANUAL_SCAN_NOW', referenceUtc: t2 });
  assert.equal(r2.newArticlesInScan, 0);
  assert.equal(r2.currentCycleTotalFlagged, 1);
  assert.equal(r2.currentCyclePreviouslyDiscovered, 1);
  db.close();
});

test('23 & 24. Monitoring restart after shutdown and recovery after downtime marks RECOVERED_AFTER_DOWNTIME', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srm-restart-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');

  const art1Url = 'https://www.bmj.com/content/395/bmj-2026-9001';
  const art2Url = 'https://www.bmj.com/content/395/bmj-2026-9002';

  try {
    // Session 1: Initial baseline at 10:00 AM EST, then application shuts down
    const db1 = initializeDatabase(dbPath);
    disableAllExcept(db1, ['bmj']);
    const fetcher1 = createMockFetcher({
      'https://www.bmj.com/research/research': () => ({
        url: 'https://www.bmj.com/research/research',
        finalUrl: 'https://www.bmj.com/research/research',
        status: 200,
        contentType: 'text/html',
        body: `<article><h2><a href="${art1Url}">Early Morning Systematic Review</a></h2></article>`,
      }),
      [art1Url]: () => ({
        url: art1Url,
        finalUrl: art1Url,
        status: 200,
        contentType: 'text/html',
        body: buildArticleHtml({
          title: 'Early Morning Systematic Review',
          doi: '10.1136/bmj-2026-9001',
          pubDate: '2026-12-01',
          abstract: 'We searched MEDLINE and Embase with predefined eligibility criteria and risk of bias appraisal.',
        }),
      }),
    });

    const engine1 = new MonitoringEngine({
      db: db1,
      config: loadConfig({ dbPath }),
      fetcher: fetcher1,
      allowLocalInTests: true,
      enableSupplementaryLookup: false,
    });
    const tStart = DateTime.fromISO('2026-12-01T18:31:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
    await engine1.runScanAllSources({ triggerType: 'BASELINE', referenceUtc: tStart });
    db1.close();

    // Session 2: Restart 2 hours later (20:35 Iran) after downtime -> new article appears
    const db2 = initializeDatabase(dbPath);
    const fetcher2 = createMockFetcher({
      'https://www.bmj.com/research/research': () => ({
        url: 'https://www.bmj.com/research/research',
        finalUrl: 'https://www.bmj.com/research/research',
        status: 200,
        contentType: 'text/html',
        body: `<article><h2><a href="${art1Url}">Early Morning Systematic Review</a></h2></article>
               <article><h2><a href="${art2Url}">Recovered Systematic Review During Downtime</a></h2></article>`,
      }),
      [art1Url]: () => ({
        url: art1Url,
        finalUrl: art1Url,
        status: 200,
        contentType: 'text/html',
        body: buildArticleHtml({
          title: 'Early Morning Systematic Review',
          doi: '10.1136/bmj-2026-9001',
          pubDate: '2026-12-01',
          abstract: 'We searched MEDLINE and Embase with predefined eligibility criteria and risk of bias appraisal.',
        }),
      }),
      [art2Url]: () => ({
        url: art2Url,
        finalUrl: art2Url,
        status: 200,
        contentType: 'text/html',
        body: buildArticleHtml({
          title: 'Recovered Systematic Review During Downtime',
          doi: '10.1136/bmj-2026-9002',
          pubDate: '2026-12-01',
          abstract:
            'We systematically searched MEDLINE, Embase, and Cochrane Library, screened studies, extracted data, assessed risk of bias, and synthesized evidence.',
        }),
      }),
    });

    const engine2 = new MonitoringEngine({
      db: db2,
      config: loadConfig({ dbPath }),
      fetcher: fetcher2,
      allowLocalInTests: true,
      enableSupplementaryLookup: false,
    });

    const tRestart = DateTime.fromISO('2026-12-01T20:35:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
    const cycleInfo = engine2.ensureCurrentCycle(tRestart);
    assert.equal(cycleInfo.isRecoveryNeeded, true);

    await engine2.runScanAllSources({
      triggerType: 'RECOVERY',
      referenceUtc: tRestart,
      forceRecoveryFlag: true,
    });

    const recoveredRow = db2
      .prepare('SELECT timing_classification FROM articles WHERE doi = ?')
      .get('10.1136/bmj-2026-9002') as { timing_classification: string };
    assert.equal(recoveredRow.timing_classification, TimingClassification.RECOVERED_AFTER_DOWNTIME);

    const cycleRow = db2
      .prepare('SELECT downtime_json FROM monitoring_cycles WHERE cycle_key = ?')
      .get('2026-12-01') as { downtime_json: string };
    const downtimes = JSON.parse(cycleRow.downtime_json) as Array<Record<string, unknown>>;
    assert.ok(downtimes.length >= 1);

    db2.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('25 & 26. Correct 18:30 Iran default start time, exclusive 18:29 end time, 18:29-18:30 inactive gap, and configurable startTimeTehran', () => {
  // 18:28:59 Iran on Dec 2 -> still inside Dec 1 cycle (18:30 Dec 1 -> 18:29 Dec 2)
  const justBeforeEnd = DateTime.fromISO('2026-12-02T18:28:59', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const wBefore = getMonitoringWindowInfo(justBeforeEnd);
  assert.equal(wBefore.isWindowActive, true);
  assert.equal(wBefore.isInactiveGap, false);
  assert.equal(wBefore.cycleKey, '2026-12-01');
  assert.equal(wBefore.startTimeTehran, '18:30');
  assert.equal(wBefore.startTehranTimeLabel, '18:30');
  assert.equal(wBefore.endTehranTimeLabel, '18:29');

  // Exactly 18:29:00 Iran on Dec 2 -> end time is EXCLUSIVE -> 1-minute rollover gap begins
  const exactEnd = DateTime.fromISO('2026-12-02T18:29:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const wEnd = getMonitoringWindowInfo(exactEnd);
  assert.equal(wEnd.isWindowActive, false);
  assert.equal(wEnd.isInactiveGap, true);
  assert.equal(wEnd.remainingSeconds, 0);

  // 18:29:59 Iran on Dec 2 -> still in 1-minute rollover gap
  const stillGap = DateTime.fromISO('2026-12-02T18:29:59', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const wGap = getMonitoringWindowInfo(stillGap);
  assert.equal(wGap.isWindowActive, false);
  assert.equal(wGap.isInactiveGap, true);

  // Exactly 18:30:00 Iran on Dec 2 -> new cycle 2026-12-02 starts
  const exactStart = DateTime.fromISO('2026-12-02T18:30:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const wStart = getMonitoringWindowInfo(exactStart);
  assert.equal(wStart.isWindowActive, true);
  assert.equal(wStart.isInactiveGap, false);
  assert.equal(wStart.cycleKey, '2026-12-02');

  // Custom startTimeTehran = '20:00' -> 19:30 Iran on Dec 2 belongs to Dec 1 cycle
  const custom20 = getMonitoringWindowInfo(
    DateTime.fromISO('2026-12-02T19:30:00', { zone: TEHRAN_TZ }).toUTC().toJSDate(),
    '20:00'
  );
  assert.equal(custom20.isWindowActive, true);
  assert.equal(custom20.cycleKey, '2026-12-01');
  assert.equal(custom20.startTehranTimeLabel, '20:00');
  assert.equal(custom20.endTehranTimeLabel, '19:59');

  // Custom midnight startTimeTehran = '00:00' -> 00:00 -> 23:59 same Tehran date
  const custom0 = getMonitoringWindowInfo(
    DateTime.fromISO('2026-12-02T00:05:00', { zone: TEHRAN_TZ }).toUTC().toJSDate(),
    '00:00'
  );
  assert.equal(custom0.isWindowActive, true);
  assert.equal(custom0.cycleKey, '2026-12-02');
  assert.equal(custom0.startTehranTimeLabel, '00:00');
  assert.equal(custom0.endTehranTimeLabel, '23:59');
});

test('27. Consistent 23h 59m (1439 min) Asia/Tehran cycle duration across winter and summer months', () => {
  // Winter: Dec 1 18:30 IRST (15:00Z) -> Dec 2 18:29 IRST (14:59Z)
  const decInstant = DateTime.fromISO('2026-12-01T18:30:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const decWindow = getMonitoringWindowInfo(decInstant);
  assert.equal(decWindow.timezoneLabel, 'IRST');
  assert.equal(decWindow.startUtc, '2026-12-01T15:00:00.000Z');
  assert.equal(decWindow.endUtc, '2026-12-02T14:59:00.000Z');
  const decMinutes = DateTime.fromISO(decWindow.endUtc).diff(DateTime.fromISO(decWindow.startUtc), 'minutes').minutes;
  assert.equal(decMinutes, 23 * 60 + 59);

  // Summer: Jul 15 18:30 IRST (15:00Z) -> Jul 16 18:29 IRST (14:59Z)
  const julInstant = DateTime.fromISO('2026-07-15T18:30:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const julWindow = getMonitoringWindowInfo(julInstant);
  assert.equal(julWindow.timezoneLabel, 'IRST');
  assert.equal(julWindow.startUtc, '2026-07-15T15:00:00.000Z');
  assert.equal(julWindow.endUtc, '2026-07-16T14:59:00.000Z');
  const julMinutes = DateTime.fromISO(julWindow.endUtc).diff(DateTime.fromISO(julWindow.startUtc), 'minutes').minutes;
  assert.equal(julMinutes, 23 * 60 + 59);
});

test('28. Failed source handling without stopping other sources', async () => {
  const db = initializeDatabase(':memory:');
  disableAllExcept(db, ['bmj', 'lancet']);

  const lancetArtUrl = 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)88888-9/fulltext';

  const fetcher = createMockFetcher({
    // BMJ fails with Cloudflare 403
    'https://www.bmj.com/research/research': () => ({
      url: 'https://www.bmj.com/research/research',
      finalUrl: 'https://www.bmj.com/research/research',
      status: 403,
      contentType: 'text/html',
      body: '<html><head><title>Just a moment...</title></head><body>Cloudflare</body></html>',
      blockedReason: 'HTTP 403 — محافظت ضدربات Cloudflare مانع استخراج خودکار شد.',
    }),
    // Lancet succeeds cleanly
    'https://www.thelancet.com/rssfeed/lancet_online.xml': () => ({
      url: 'https://www.thelancet.com/rssfeed/lancet_online.xml',
      finalUrl: 'https://www.thelancet.com/rssfeed/lancet_online.xml',
      status: 200,
      contentType: 'application/rss+xml',
      body: `<rss version="2.0"><channel><item><title>Resilient Scan Verification: A Systematic Review</title><link>${lancetArtUrl}</link></item></channel></rss>`,
    }),
    [lancetArtUrl]: () => ({
      url: lancetArtUrl,
      finalUrl: lancetArtUrl,
      status: 200,
      contentType: 'text/html',
      body: buildArticleHtml({
        title: 'Resilient Scan Verification: A Systematic Review',
        doi: '10.1016/S0140-6736(26)88888-9',
        pubDate: '2026-12-01',
        abstract:
          'We searched MEDLINE, Embase, and Cochrane Library with predefined inclusion and exclusion criteria, screened studies, extracted data, and assessed risk of bias.',
      }),
    }),
  });

  const engine = new MonitoringEngine({
    db,
    config: loadConfig({ dbPath: ':memory:' }),
    fetcher,
    allowLocalInTests: true,
    enableSupplementaryLookup: false,
  });

  const t = DateTime.fromISO('2026-12-01T19:00:00', { zone: TEHRAN_TZ }).toUTC().toJSDate();
  const summary = await engine.runScanAllSources({ triggerType: 'MANUAL_SCAN_NOW', referenceUtc: t });

  assert.equal(summary.sourcesScanned, 2);
  assert.equal(summary.sourcesFailed, 1);
  assert.equal(summary.sourcesSucceeded, 1);
  assert.equal(summary.newFlaggedInScan, 1);

  const bmjRow = db.prepare("SELECT status, last_error FROM sources WHERE slug = 'bmj'").get() as {
    status: string;
    last_error: string | null;
  };
  const lancetRow = db.prepare("SELECT status, discovered_count FROM sources WHERE slug = 'lancet'").get() as {
    status: string;
    discovered_count: number;
  };

  assert.equal(bmjRow.status, SourceHealthStatus.TEMPORARILY_UNAVAILABLE);
  assert.ok(bmjRow.last_error && bmjRow.last_error.includes('403'));
  assert.equal(lancetRow.status, SourceHealthStatus.WORKING);
  assert.equal(lancetRow.discovered_count, 1);
  db.close();
});
