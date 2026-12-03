import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { AddressInfo } from 'node:net';
import { AccessChannelStatus, SourceHealthStatus } from '../shared/types';
import { loadConfig } from '../server/config';
import { initializeDatabase } from '../server/database/db';
import { MonitoringEngine } from '../server/monitoring/monitor';
import { PersistentMonitoringScheduler } from '../server/monitoring/scheduler';
import { createApiRouter } from '../server/api/routes';
import { HttpFetchOptions, HttpFetcher, HttpResponseData } from '../server/scrapers/base';
import { runSourceHealthChecks } from '../server/scrapers/sourceHealthChecker';

class MockHealthFetcher implements HttpFetcher {
  public requestedUrls: Array<{ url: string; options: HttpFetchOptions }> = [];
  private readonly handler: (url: string, options: HttpFetchOptions) => HttpResponseData;

  constructor(handler: (url: string, options: HttpFetchOptions) => HttpResponseData) {
    this.handler = handler;
  }

  async fetchText(url: string, options: HttpFetchOptions): Promise<HttpResponseData> {
    this.requestedUrls.push({ url, options });
    return this.handler(url, options);
  }
}

test('standard health check detects PARTIAL access (APIs open, RSS/HTML Cloudflare-blocked) for Cochrane', async () => {
  const config = loadConfig({ dbPath: ':memory:', autoStartScheduler: false });
  const db = initializeDatabase(':memory:');
  const engine = new MonitoringEngine({ db, config, allowLocalInTests: true });

  const cochrane = engine.listSources().find((s) => s.slug === 'cochrane')!;
  const fetcher = new MockHealthFetcher((url) => {
    if (url.includes('eutils.ncbi.nlm.nih.gov')) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ esearchresult: { idlist: ['12345', '67890'] } }),
      };
    }
    if (url.includes('api.crossref.org')) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ message: { items: [{ DOI: '10.1002/14651858.CD000001' }] } }),
      };
    }
    if (url.includes('ebi.ac.uk/europepmc')) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ resultList: { result: [{ id: '1' }] } }),
      };
    }
    if (url.includes('api.openalex.org')) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ results: [{ id: 'W1' }] }),
      };
    }
    if (url.includes('cochranelibrary.com')) {
      return {
        url,
        finalUrl: url,
        status: 403,
        contentType: 'text/html',
        body: '<html><title>Just a moment...</title></html>',
        isCloudflareBlock: true,
        blockedReason: 'Cloudflare challenge',
      };
    }
    return { url, finalUrl: url, status: 404, contentType: 'text/plain', body: 'Not found' };
  });

  const report = await runSourceHealthChecks({
    sources: [cochrane],
    mode: 'standard',
    onlyEnabled: true,
    pollIntervalMinutes: 5,
    timeoutMs: 15000,
    retries: 2,
    maxConcurrency: 2,
    fetcher,
    allowLocalInTests: true,
    db,
  });

  assert.equal(report.results.length, 1);
  const res = report.results[0];
  assert.equal(res.overallStatus, 'PARTIAL');
  assert.equal(res.recommendedChannel, 'API');
  assert.equal(report.summary.partialSources, 1);
  assert.equal(report.summary.apiOpenCount, 1);
  assert.equal(report.summary.rssOpenCount, 0);
  assert.equal(report.summary.directHtmlOpenCount, 0);

  const rssProbe = res.channels.find((c) => c.category === 'RSS');
  assert.equal(rssProbe?.status, AccessChannelStatus.BLOCKED);
  const htmlProbe = res.channels.find((c) => c.category === 'DIRECT_HTML');
  assert.equal(htmlProbe?.status, AccessChannelStatus.BLOCKED);

  // Check DB statuses updated cleanly
  const updatedCochrane = engine.listSources().find((s) => s.slug === 'cochrane')!;
  assert.equal(updatedCochrane.primaryApiStatus, AccessChannelStatus.WORKING);
  assert.equal(updatedCochrane.rssStatus, AccessChannelStatus.BLOCKED);
  assert.equal(updatedCochrane.directAccessStatus, AccessChannelStatus.BLOCKED);
  assert.ok(updatedCochrane.lastApiCheck);
  assert.ok(updatedCochrane.lastRssCheck);

  db.close();
});

test('api_only, rss_only, direct_publisher, and strict_fresh condition modes probe their exact channels & constraints', async () => {
  const config = loadConfig({ dbPath: ':memory:', autoStartScheduler: false });
  const db = initializeDatabase(':memory:');
  const engine = new MonitoringEngine({ db, config, allowLocalInTests: true });
  const jama = engine.listSources().find((s) => s.slug === 'jama')!;

  // Insert one stored article + observation so direct_publisher probes both listing & sample article page
  db.prepare(`
    INSERT INTO articles (
      title, normalized_title_key, journal, doi, canonical_url, original_publisher_url,
      date_verification_status, first_observed_at, last_observed_at,
      is_flagged, systematic_review_status, timing_classification, metadata_hash, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'NOT_AVAILABLE_ON_ARTICLE_PAGE', '2026-12-03T10:00:00Z', '2026-12-03T10:00:00Z', 1, 'SYSTEMATIC_REVIEW_CONFIRMED', 'OBSERVED_IN_WINDOW', 'hash1', '2026-12-03T10:00:00Z', '2026-12-03T10:00:00Z')
  `).run(
    'JAMA Sample SR',
    'jama sample sr',
    jama.journalName,
    '10.1001/jama.test.1',
    'https://jamanetwork.com/journals/jama/fullarticle/123',
    'https://jamanetwork.com/journals/jama/fullarticle/123'
  );
  const artRow = db.prepare('SELECT id FROM articles LIMIT 1').get() as { id: number };
  db.prepare(`
    INSERT INTO article_observations (article_id, source_id, observed_at, individual_article_url)
    VALUES (?, ?, '2026-12-03T10:00:00Z', 'https://jamanetwork.com/journals/jama/fullarticle/123')
  `).run(artRow.id, jama.id);

  const fetcher = new MockHealthFetcher((url) => {
    if (url.includes('/rss/')) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'application/xml',
        body: '<rss version="2.0"><channel><item><title>Test JAMA Article Title Long</title><link>https://jamanetwork.com/1</link></item></channel></rss>',
      };
    }
    if (url.includes('eutils.ncbi.nlm.nih.gov')) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ esearchresult: { idlist: ['1'] } }),
      };
    }
    if (url.includes('api.crossref.org')) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ message: { items: [{ DOI: '10.1001/jama.1' }] } }),
      };
    }
    if (url.includes('ebi.ac.uk') || url.includes('openalex.org')) {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ resultList: { result: [{}] }, results: [{}] }),
      };
    }
    return {
      url,
      finalUrl: url,
      status: 200,
      contentType: 'text/html',
      body: '<html><body><article>Open</article></body></html>',
    };
  });

  // 1. api_only
  const apiReport = await runSourceHealthChecks({
    sources: [jama],
    mode: 'api_only',
    pollIntervalMinutes: 5,
    timeoutMs: 15000,
    retries: 2,
    maxConcurrency: 2,
    fetcher,
    allowLocalInTests: true,
    db,
  });
  assert.equal(apiReport.results[0].overallStatus, 'OPEN');
  assert.ok(apiReport.results[0].channels.every((c) => c.category === 'API'));

  // 2. rss_only
  const rssReport = await runSourceHealthChecks({
    sources: [jama],
    mode: 'rss_only',
    pollIntervalMinutes: 5,
    timeoutMs: 15000,
    retries: 2,
    maxConcurrency: 2,
    fetcher,
    allowLocalInTests: true,
    db,
  });
  assert.equal(rssReport.results[0].overallStatus, 'OPEN');
  assert.ok(rssReport.results[0].channels.every((c) => c.category === 'RSS'));
  assert.equal(rssReport.results[0].channels.length, 2); // JAMA has 2 RSS feeds

  // 3. direct_publisher
  const directReport = await runSourceHealthChecks({
    sources: [jama],
    mode: 'direct_publisher',
    pollIntervalMinutes: 5,
    timeoutMs: 15000,
    retries: 2,
    maxConcurrency: 2,
    fetcher,
    allowLocalInTests: true,
    db,
  });
  assert.equal(directReport.results[0].overallStatus, 'OPEN');
  assert.ok(directReport.results[0].channels.every((c) => c.category === 'DIRECT_HTML'));

  // 4. strict_fresh enforces <= 5500ms timeout and 0 retries
  const strictReport = await runSourceHealthChecks({
    sources: [jama],
    mode: 'strict_fresh',
    pollIntervalMinutes: 5,
    timeoutMs: 15000,
    retries: 3,
    maxConcurrency: 2,
    fetcher,
    allowLocalInTests: true,
    db,
  });
  assert.equal(strictReport.timeoutMsUsed, 5500);
  assert.equal(strictReport.retriesUsed, 0);
  assert.equal(strictReport.results[0].overallStatus, 'OPEN');

  db.close();
});

test('POST /api/sources/health-check validates inputs and returns health report for specific or all sources', async () => {
  const config = loadConfig({ dbPath: ':memory:', autoStartScheduler: false });
  const db = initializeDatabase(':memory:');
  const fetcher = new MockHealthFetcher((url) => ({
    url,
    finalUrl: url,
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      esearchresult: { idlist: ['1'] },
      message: { items: [{ DOI: '10.1001/test' }] },
      resultList: { result: [{}] },
      results: [{}],
    }),
  }));

  const engine = new MonitoringEngine({ db, config, fetcher, allowLocalInTests: true });
  const scheduler = new PersistentMonitoringScheduler(engine, config);

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, config, engine, scheduler }));

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}/api`;

    // Invalid mode -> 400
    const badModeRes = await fetch(`${baseUrl}/sources/health-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'invalid_mode' }),
    });
    assert.equal(badModeRes.status, 400);

    // Non-existent sourceId -> 404
    const notFoundRes = await fetch(`${baseUrl}/sources/health-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'api_only', sourceId: 999999 }),
    });
    assert.equal(notFoundRes.status, 404);

    // Valid single source check -> 200
    const firstSource = engine.listSources()[0];
    assert.equal(firstSource.status, SourceHealthStatus.WORKING);
    const okRes = await fetch(`${baseUrl}/sources/health-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'api_only', sourceId: firstSource.id }),
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      report: { conditionMode: string; results: Array<{ sourceId: number; overallStatus: string }> };
    };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.report.conditionMode, 'api_only');
    assert.equal(okJson.report.results.length, 1);
    assert.equal(okJson.report.results[0].sourceId, firstSource.id);
    assert.equal(okJson.report.results[0].overallStatus, 'OPEN');
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
