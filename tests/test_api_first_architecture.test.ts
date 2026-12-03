import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeDatabase } from '../server/database/db';
import { loadConfig } from '../server/config';
import { MonitoringEngine } from '../server/monitoring/monitor';
import {
  HttpFetchOptions,
  HttpFetcher,
  HttpResponseData,
} from '../server/scrapers/base';
import {
  computeRollingLookbackDate,
  fetchCrossrefIncremental,
  loadApiCheckpoint,
} from '../server/scrapers/apiConnectors';
import { JOURNAL_STRATEGIES } from '../server/scrapers/journalStrategies';
import {
  computeVerificationState,
  detectMetadataConflicts,
} from '../server/services/verification';
import {
  AccessChannelStatus,
  DateVerificationStatus,
  EffectiveMonitoringStatus,
  ReviewCategory,
  SystematicReviewStatus,
  VerificationState,
} from '../shared/types';

type MockHandler = (url: string, options: HttpFetchOptions) => Partial<HttpResponseData>;

class DynamicMockFetcher implements HttpFetcher {
  public requestedUrls: string[] = [];
  constructor(
    private routes: Array<{
      match: RegExp | string;
      response: Partial<HttpResponseData> | MockHandler;
    }>
  ) {}

  setRoutes(
    routes: Array<{
      match: RegExp | string;
      response: Partial<HttpResponseData> | MockHandler;
    }>
  ) {
    this.routes = routes;
  }

  async fetchText(url: string, options: HttpFetchOptions): Promise<HttpResponseData> {
    this.requestedUrls.push(url);
    for (const r of this.routes) {
      const ok = typeof r.match === 'string' ? url.includes(r.match) : r.match.test(url);
      if (ok) {
        const res = typeof r.response === 'function' ? r.response(url, options) : r.response;
        return {
          url,
          finalUrl: res.finalUrl || url,
          status: res.status ?? 200,
          contentType: res.contentType ?? 'application/json',
          body: res.body ?? '',
          blockedReason: res.blockedReason ?? null,
          isCloudflareBlock: res.isCloudflareBlock ?? false,
          etag: res.etag ?? null,
          lastModified: res.lastModified ?? null,
          retryAfterSeconds: res.retryAfterSeconds ?? null,
        };
      }
    }
    return {
      url,
      finalUrl: url,
      status: 403,
      contentType: 'text/html',
      body: '<html><head><title>Just a moment...</title></head><body>challenges.cloudflare.com</body></html>',
      blockedReason: 'HTTP 403 — Cloudflare anti-bot protection blocked direct page access.',
      isCloudflareBlock: true,
    };
  }
}

const CF_403: Partial<HttpResponseData> = {
  status: 403,
  contentType: 'text/html',
  body: '<html><head><title>Just a moment...</title></head><body>challenges.cloudflare.com</body></html>',
  blockedReason: 'HTTP 403 — Cloudflare anti-bot protection blocked direct page access.',
  isCloudflareBlock: true,
};

const EMPTY_PUBMED_SEARCH = JSON.stringify({ esearchresult: { idlist: [] } });
const EMPTY_CROSSREF = JSON.stringify({ message: { items: [], 'next-cursor': null } });
const EMPTY_EPMC = JSON.stringify({ resultList: { result: [] } });

function makeEngine(
  db: ReturnType<typeof initializeDatabase>,
  fetcher: HttpFetcher,
  maxArticlesPerScan?: number
) {
  return new MonitoringEngine({
    db,
    config: loadConfig({
      dbPath: ':memory:',
      geminiApiKey: null,
      springerNatureApiKey: null,
      defaultApiLookbackDays: 7,
    }),
    fetcher,
    allowLocalInTests: true,
    enableSupplementaryLookup: false,
    maxArticlesPerScan,
  });
}

test('1, 2, 3 & 14. API-first immediate display, later RSS cross-verification merge, and strict timestamp separation', async () => {
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'jama' THEN 1 ELSE 0 END").run();

  const crossrefPayload = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1001/jama.2026.77001',
          URL: 'https://jamanetwork.com/journals/jama/fullarticle/2850001',
          title: ['GLP-1 receptor agonists for heart failure: a systematic review and meta-analysis'],
          'container-title': ['JAMA'],
          ISSN: ['0098-7484'],
          type: 'journal-article',
          abstract:
            '<jats:p>We searched MEDLINE, Embase, and Cochrane CENTRAL according to PRISMA guidelines and pooled outcomes using random-effects meta-analysis with RoB 2.</jats:p>',
          author: [{ given: 'Maya', family: 'Chen' }],
          'published-online': { 'date-parts': [[2026, 12, 1]] },
          indexed: { 'date-time': '2026-12-01T14:20:00Z' },
        },
      ],
    },
  });

  const jamaRssPayload = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <title>JAMA Online First</title>
        <item>
          <title>GLP-1 receptor agonists for heart failure: a systematic review and meta-analysis</title>
          <link>https://jamanetwork.com/journals/jama/fullarticle/2850001</link>
          <prism:doi>10.1001/jama.2026.77001</prism:doi>
          <pubDate>Tue, 01 Dec 2026 15:00:00 GMT</pubDate>
          <description>Short RSS blurb.</description>
        </item>
      </channel>
    </rss>`;

  // Scan 1: API discovers article while RSS is empty -> MUST save & display immediately as API_DISCOVERED
  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: crossrefPayload } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'jamanetwork.com/rss/', response: { status: 200, contentType: 'text/xml', body: '<rss><channel></channel></rss>' } },
    { match: 'jamanetwork.com/journals/jama/fullarticle/', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  const scan1 = await engine.runScanAllSources({
    triggerType: 'MANUAL_SCAN_NOW',
    referenceUtc: new Date('2026-12-01T15:05:00Z'),
  });

  assert.equal(scan1.newArticlesInScan, 1);
  assert.equal(scan1.newFlaggedInScan, 1);

  const afterScan1 = db.prepare('SELECT * FROM articles WHERE doi = ?').get('10.1001/jama.2026.77001') as Record<string, unknown>;
  assert.ok(afterScan1, 'Article discovered by API must be saved immediately without waiting for RSS');
  assert.equal(afterScan1.verification_state, VerificationState.API_DISCOVERED);
  assert.equal(afterScan1.api_provider, 'Crossref API');
  assert.equal(new Date(String(afterScan1.api_indexed_at)).toISOString(), '2026-12-01T14:20:00.000Z');
  assert.equal(afterScan1.rss_entry_timestamp, null);
  assert.equal(afterScan1.publisher_pub_date, null, 'Must never substitute API date as publisher-verified date when page is blocked');
  assert.equal(afterScan1.date_verification_status, DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE);
  assert.equal(afterScan1.is_flagged, 1);

  // Scan 2: RSS later publishes the same article -> MUST merge into 1 record and upgrade to API_AND_RSS_MATCHED
  fetcher.setRoutes([
    { match: 'api.crossref.org', response: { status: 200, body: crossrefPayload } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'jamanetwork.com/rss/', response: { status: 200, contentType: 'text/xml', body: jamaRssPayload } },
    { match: 'jamanetwork.com/journals/jama/fullarticle/', response: CF_403 },
  ]);

  const scan2 = await engine.runScanAllSources({
    triggerType: 'SCHEDULED',
    referenceUtc: new Date('2026-12-01T15:10:00Z'),
  });

  assert.equal(scan2.newArticlesInScan, 0, 'RSS confirmation of existing API article must NOT create a duplicate');
  const totalCount = (db.prepare('SELECT COUNT(*) AS c FROM articles').get() as { c: number }).c;
  assert.equal(totalCount, 1);

  const afterScan2 = db.prepare('SELECT * FROM articles WHERE doi = ?').get('10.1001/jama.2026.77001') as Record<string, unknown>;
  assert.equal(afterScan2.verification_state, VerificationState.API_AND_RSS_MATCHED);
  assert.equal(new Date(String(afterScan2.api_indexed_at)).toISOString(), '2026-12-01T14:20:00.000Z', 'API indexed timestamp preserved separately');
  assert.equal(new Date(String(afterScan2.rss_entry_timestamp)).toISOString(), '2026-12-01T15:00:00.000Z', 'RSS entry timestamp preserved separately');
  assert.equal(afterScan2.first_observed_at, afterScan1.first_observed_at, 'Original first_observed_at never overwritten');
  assert.ok(String(afterScan2.rss_feed_url || '').includes('jamanetwork.com/rss/'));

  const sourcesRows = db
    .prepare('SELECT provider_name, source_type FROM article_sources WHERE article_id = ? ORDER BY id ASC')
    .all(Number(afterScan2.id)) as Array<{ provider_name: string; source_type: string }>;
  assert.ok(sourcesRows.some((s) => s.source_type === 'API' && s.provider_name === 'Crossref API'));
  assert.ok(sourcesRows.some((s) => s.source_type === 'RSS'));

  const jamaSource = engine.listSources().find((s) => s.slug === 'jama')!;
  assert.equal(jamaSource.primaryApiStatus, AccessChannelStatus.WORKING);
  assert.equal(jamaSource.rssStatus, AccessChannelStatus.WORKING);
  assert.equal(jamaSource.matchedCount, 1);
  assert.equal(jamaSource.apiDiscoveredCount, 1);
  assert.equal(jamaSource.rssDiscoveredCount, 1);
});

test('4, 11 & 15. RSS recovers articles missed by failing APIs as RSS_ONLY and runs full classification pipeline', async () => {
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'lancet' THEN 1 ELSE 0 END").run();

  const lancetRss = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <title>The Lancet Online First</title>
        <item>
          <title>Digital therapeutics for chronic pain: a scoping review</title>
          <link>https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)00991-X/fulltext</link>
          <prism:doi>10.1016/S0140-6736(26)00991-X</prism:doi>
          <pubDate>Tue, 01 Dec 2026 16:00:00 GMT</pubDate>
          <description>We conducted a comprehensive scoping review of 62 trials across MEDLINE, Embase, and PsycINFO.</description>
        </item>
      </channel>
    </rss>`;

  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 503, body: 'Service Unavailable' } },
    { match: 'esearch.fcgi', response: { status: 503, body: 'Service Unavailable' } },
    { match: 'europepmc', response: { status: 503, body: 'Service Unavailable' } },
    { match: 'thelancet.com/rssfeed/lancet_online.xml', response: { status: 200, contentType: 'text/xml', body: lancetRss } },
    { match: 'thelancet.com/journals/lancet/article/', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  const scan = await engine.runScanAllSources({
    triggerType: 'MANUAL_SCAN_NOW',
    referenceUtc: new Date('2026-12-01T16:10:00Z'),
  });

  assert.equal(scan.newArticlesInScan, 1);
  assert.equal(scan.newFlaggedInScan, 1);

  const row = db.prepare('SELECT * FROM articles LIMIT 1').get() as Record<string, unknown>;
  assert.equal(row.verification_state, VerificationState.RSS_ONLY);
  assert.equal(row.is_flagged, 1);
  assert.ok(String(row.detected_categories_json).includes(ReviewCategory.SCOPING_REVIEW));

  const lancet = engine.listSources().find((s) => s.slug === 'lancet')!;
  assert.equal(lancet.enabled, true);
  assert.equal(lancet.rssStatus, AccessChannelStatus.WORKING);
  assert.equal(lancet.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_RSS);
});

test('5 & 12. Multiple APIs discovering same DOI merge into MULTIPLE_API_SOURCES_MATCHED even when RSS returns 403', async () => {
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'bmj' THEN 1 ELSE 0 END").run();

  const pubmedSearch = JSON.stringify({ esearchresult: { idlist: ['43200101'] } });
  const pubmedXml = `<?xml version="1.0"?>
    <PubmedArticleSet>
      <PubmedArticle>
        <MedlineCitation>
          <PMID>43200101</PMID>
          <Article>
            <Journal><ISSN>1756-1833</ISSN><Title>BMJ</Title></Journal>
            <ArticleTitle>Exercise interventions for hypertension: a network meta-analysis</ArticleTitle>
            <Abstract><AbstractText>We searched MEDLINE, Embase, and Cochrane CENTRAL using PRISMA-NMA and assessed risk of bias with RoB 2.</AbstractText></Abstract>
            <AuthorList><Author><ForeName>Liam</ForeName><LastName>Walker</LastName></Author></AuthorList>
            <ArticleDate DateType="Electronic"><Year>2026</Year><Month>12</Month><Day>01</Day></ArticleDate>
          </Article>
        </MedlineCitation>
        <PubmedData>
          <ArticleIdList>
            <ArticleId IdType="doi">10.1136/bmj-2026-089999</ArticleId>
          </ArticleIdList>
        </PubmedData>
      </PubmedArticle>
    </PubmedArticleSet>`;

  const crossrefJson = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1136/bmj-2026-089999',
          URL: 'https://www.bmj.com/content/390/bmj-2026-089999',
          title: ['Exercise interventions for hypertension: a network meta-analysis'],
          'container-title': ['BMJ'],
          ISSN: ['1756-1833'],
          type: 'journal-article',
          indexed: { 'date-time': '2026-12-01T12:00:00Z' },
          'published-online': { 'date-parts': [[2026, 12, 1]] },
        },
      ],
    },
  });

  const fetcher = new DynamicMockFetcher([
    { match: 'esearch.fcgi', response: { status: 200, body: pubmedSearch } },
    { match: 'efetch.fcgi', response: { status: 200, contentType: 'text/xml', body: pubmedXml } },
    { match: 'api.crossref.org', response: { status: 200, body: crossrefJson } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'bmj.com', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  const scan = await engine.runScanAllSources({
    triggerType: 'MANUAL_SCAN_NOW',
    referenceUtc: new Date('2026-12-01T16:30:00Z'),
  });

  assert.equal(scan.newArticlesInScan, 1);
  const row = db.prepare('SELECT * FROM articles LIMIT 1').get() as Record<string, unknown>;
  assert.equal(row.verification_state, VerificationState.MULTIPLE_API_SOURCES_MATCHED);
  assert.equal(row.pmid, '43200101');
  assert.equal(row.doi, '10.1136/bmj-2026-089999');
  assert.ok(String(row.detected_categories_json).includes(ReviewCategory.NETWORK_META_ANALYSIS));

  const sourcesRows = db
    .prepare('SELECT provider_name, source_type FROM article_sources WHERE article_id = ?')
    .all(Number(row.id)) as Array<{ provider_name: string; source_type: string }>;
  assert.ok(sourcesRows.some((s) => s.provider_name === 'PubMed E-utilities'));
  assert.ok(sourcesRows.some((s) => s.provider_name === 'Crossref API'));

  const bmj = engine.listSources().find((s) => s.slug === 'bmj')!;
  assert.equal(bmj.enabled, true, 'RSS 403 must never disable source when APIs work');
  assert.equal(bmj.primaryApiStatus, AccessChannelStatus.WORKING);
  assert.equal(bmj.rssStatus, AccessChannelStatus.BLOCKED);
  assert.equal(bmj.matchedCount, 1);
});

test('6. Duplicate prevention across API and RSS via normalized title + journal + author when DOI is missing', async () => {
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'jama_network_open' THEN 1 ELSE 0 END").run();

  const crossrefNoDoi = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1001/jamanetworkopen.2026.55123',
          URL: 'https://jamanetwork.com/journals/jamanetworkopen/fullarticle/2855123',
          title: ['Home blood pressure telemonitoring in primary care: a systematic review'],
          'container-title': ['JAMA Network Open'],
          ISSN: ['2574-3805'],
          author: [{ given: 'Hannah', family: 'Okafor' }],
          abstract: '<jats:p>Systematic review of MEDLINE and Embase using PRISMA guidelines.</jats:p>',
          indexed: { 'date-time': '2026-12-01T11:00:00Z' },
        },
      ],
    },
  });

  // RSS entry lacks prism:doi and has a slightly different tracking URL, but same title + author + journal
  const rssWithoutDoi = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel>
        <title>JAMA Network Open</title>
        <item>
          <title>Home blood pressure telemonitoring in primary care: a systematic review</title>
          <link>https://jamanetwork.com/journals/jamanetworkopen/article-redirect/2855123?utm_source=rss</link>
          <dc:creator>Hannah Okafor</dc:creator>
          <pubDate>Tue, 01 Dec 2026 11:30:00 GMT</pubDate>
          <description>RSS summary.</description>
        </item>
      </channel>
    </rss>`;

  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: crossrefNoDoi } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'jamanetwork.com/rss/', response: { status: 200, contentType: 'text/xml', body: rssWithoutDoi } },
    { match: 'jamanetwork.com/journals/', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  await engine.runScanAllSources({
    triggerType: 'MANUAL_SCAN_NOW',
    referenceUtc: new Date('2026-12-01T15:00:00Z'),
  });

  const count = (db.prepare('SELECT COUNT(*) AS c FROM articles').get() as { c: number }).c;
  assert.equal(count, 1, 'Title + journal + author matching must prevent duplicate when RSS omits DOI');
  const row = db.prepare('SELECT verification_state FROM articles LIMIT 1').get() as { verification_state: string };
  assert.equal(row.verification_state, VerificationState.API_AND_RSS_MATCHED);
});

test('7. Conflicting metadata between API and RSS flags SOURCE_METADATA_CONFLICT and preserves details', async () => {
  const conflicts = detectMetadataConflicts(
    {
      title: 'Aspirin for primary cardiovascular prevention: a systematic review',
      doi: '10.1001/jama.2026.10001',
      pubDate: '2026-12-01',
      sourceLabel: 'Crossref API',
    },
    {
      title: 'Completely unrelated editorial on surgical robotics training',
      doi: '10.1001/jama.2026.99999',
      pubDate: '2022-05-01',
      sourceLabel: 'JAMA Official RSS',
    },
    '2026-12-01T16:00:00.000Z'
  );

  assert.equal(conflicts.length, 3);
  assert.ok(conflicts.some((c) => c.field === 'doi'));
  assert.ok(conflicts.some((c) => c.field === 'title'));
  assert.ok(conflicts.some((c) => c.field === 'publication_year'));

  const state = computeVerificationState({
    sources: [
      { sourceType: 'API', providerName: 'Crossref API' },
      { sourceType: 'RSS', providerName: 'JAMA Official RSS' },
    ],
    hasMetadataConflict: true,
  });
  assert.equal(state, VerificationState.SOURCE_METADATA_CONFLICT);

  // Also test end-to-end persistence in MonitoringEngine when RSS conflicts with existing API record on same URL
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'jama' THEN 1 ELSE 0 END").run();

  const sharedUrl = 'https://jamanetwork.com/journals/jama/fullarticle/2859999';
  const crossrefFirst = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1001/jama.2026.90001',
          URL: sharedUrl,
          title: ['Antiviral therapy in severe influenza: a systematic review and meta-analysis'],
          'container-title': ['JAMA'],
          ISSN: ['0098-7484'],
          abstract: '<jats:p>Systematic review searching MEDLINE and Embase with PRISMA.</jats:p>',
          indexed: { 'date-time': '2026-12-01T14:00:00Z' },
        },
      ],
    },
  });

  const conflictingRss = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <item>
          <title>Completely unrelated commentary on hospital economics and billing reform</title>
          <link>${sharedUrl}</link>
          <prism:doi>10.1001/jama.2026.90002</prism:doi>
          <pubDate>Tue, 01 Dec 2026 14:30:00 GMT</pubDate>
        </item>
      </channel>
    </rss>`;

  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: crossrefFirst } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'jamanetwork.com/rss/', response: { status: 200, contentType: 'text/xml', body: conflictingRss } },
    { match: 'jamanetwork.com/journals/', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  await engine.runScanAllSources({
    triggerType: 'MANUAL_SCAN_NOW',
    referenceUtc: new Date('2026-12-01T15:00:00Z'),
  });

  const row = db.prepare('SELECT verification_state, metadata_conflicts_json FROM articles LIMIT 1').get() as {
    verification_state: string;
    metadata_conflicts_json: string;
  };
  assert.equal(row.verification_state, VerificationState.SOURCE_METADATA_CONFLICT);
  const parsed = JSON.parse(row.metadata_conflicts_json);
  assert.ok(Array.isArray(parsed) && parsed.length >= 1);
});

test('8, 9 & 10. Rolling >=7-day overlapping lookback, persistent API checkpoints (ETag/304 cache), and HTTP 429 Retry-After backoff', async () => {
  const db = initializeDatabase(':memory:');

  // 8. Rolling lookback MUST always be at least 7 days even if caller asks for smaller
  const lookbackDate = computeRollingLookbackDate({
    checkpointLastIndexDate: '2026-12-01',
    lookbackDays: 3, // below 7 -> clamped to >= 7
    referenceUtc: new Date('2026-12-01T15:00:00Z'),
  });
  assert.equal(lookbackDate, '2026-11-24', 'Rolling lookback must overlap at least 7 days to catch delayed API indexing');

  // 9. Persistent checkpoint saved on first Crossref fetch, reused with ETag / 304 cache on second fetch
  const crossrefItems = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1001/jama.2026.70001',
          URL: 'https://jamanetwork.com/journals/jama/fullarticle/2870001',
          title: ['Delayed indexed systematic review of cardiac rehabilitation'],
          'container-title': ['JAMA'],
          ISSN: ['0098-7484'],
          indexed: { 'date-time': '2026-12-01T10:00:00Z' },
        },
      ],
    },
  });

  let callCount = 0;
  const fetcher = new DynamicMockFetcher([
    {
      match: 'api.crossref.org',
      response: () => {
        callCount += 1;
        if (callCount === 1) {
          return { status: 200, body: crossrefItems, etag: '"etag-jama-v1"' };
        }
        return { status: 304, body: '' };
      },
    },
  ]);

  const first = await fetchCrossrefIncremental({
    db,
    sourceSlug: 'jama',
    issns: ['0098-7484'],
    journalMatchNames: ['JAMA'],
    fetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxItems: 20,
    lookbackDays: 7,
    referenceUtc: new Date('2026-12-01T15:00:00Z'),
  });
  assert.equal(first.items.length, 1);
  assert.equal(first.fromCache, false);
  assert.ok(fetcher.requestedUrls[0].includes('from-index-date:2026-11-24'));

  const cp = loadApiCheckpoint(db, 'jama', 'Crossref API');
  assert.ok(cp, 'Checkpoint must be persisted in api_checkpoints');
  assert.equal(cp.etag, '"etag-jama-v1"');
  assert.ok(cp.cached_response_json);

  const second = await fetchCrossrefIncremental({
    db,
    sourceSlug: 'jama',
    issns: ['0098-7484'],
    journalMatchNames: ['JAMA'],
    fetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxItems: 20,
    lookbackDays: 7,
    referenceUtc: new Date('2026-12-01T15:05:00Z'),
  });
  assert.equal(second.fromCache, true, 'HTTP 304 should reuse cached Crossref items without redundant parsing');
  assert.equal(second.items.length, 1);

  // 10. HTTP 429 with Retry-After records rate_limit_until and skips hammering until expiry
  const rateLimitFetcher = new DynamicMockFetcher([
    {
      match: 'api.crossref.org',
      response: {
        status: 429,
        body: 'Too Many Requests',
        retryAfterSeconds: 120,
      },
    },
  ]);

  const rl1 = await fetchCrossrefIncremental({
    db,
    sourceSlug: 'bmj',
    issns: ['1756-1833'],
    journalMatchNames: ['BMJ'],
    fetcher: rateLimitFetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxItems: 20,
    lookbackDays: 7,
    referenceUtc: new Date('2026-12-01T15:00:00Z'),
  });
  assert.equal(rl1.rateLimited, true);
  assert.equal(rl1.status, AccessChannelStatus.UNAVAILABLE);

  const bmjCp = loadApiCheckpoint(db, 'bmj', 'Crossref API');
  assert.ok(bmjCp?.rate_limit_until, 'rate_limit_until must be persisted after HTTP 429');

  const urlsBeforeSecond = rateLimitFetcher.requestedUrls.length;
  const rl2 = await fetchCrossrefIncremental({
    db,
    sourceSlug: 'bmj',
    issns: ['1756-1833'],
    journalMatchNames: ['BMJ'],
    fetcher: rateLimitFetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxItems: 20,
    lookbackDays: 7,
    referenceUtc: new Date('2026-12-01T15:00:30Z'), // still inside 120s backoff window
  });
  assert.equal(rl2.rateLimited, true);
  assert.equal(
    rateLimitFetcher.requestedUrls.length,
    urlsBeforeSecond,
    'Connector must respect persisted rate_limit_until and not hammer API'
  );
});

test('13, 15 & 16. Abstract-only methodological detection on API-discovered article and all 9 journal strategies configured', async () => {
  // Verify all 9 journals have complete API-first strategies with ISSNs and >=7d lookback
  const expectedSlugs = [
    'cochrane',
    'bmj',
    'jama',
    'lancet',
    'annals',
    'jama_network_open',
    'eclinicalmedicine',
    'cmaj',
    'bmc_medicine',
  ];
  for (const slug of expectedSlugs) {
    const strat = JOURNAL_STRATEGIES[slug];
    assert.ok(strat, `Missing journal strategy for ${slug}`);
    assert.ok(strat.issns.length >= 1, `${slug} must define at least one ISSN`);
    assert.ok(strat.pubmedQuery.length > 5, `${slug} must define a PubMed ISSN/journal query`);
    assert.ok(strat.minLookbackDays >= 7, `${slug} must have rolling lookback >= 7 days`);
  }
  assert.ok(JOURNAL_STRATEGIES.cochrane.minLookbackDays >= 30, 'Cochrane monthly batch requires >= 30 day lookback');

  // Verify abstract-only systematic review (no "systematic review" in title) is still caught via API discovery
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'annals' THEN 1 ELSE 0 END").run();

  const crossrefAbstractOnly = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.7326/M26-88001',
          URL: 'https://www.acpjournals.org/doi/10.7326/M26-88001',
          title: ['Comparative effectiveness of oral anticoagulants in atrial fibrillation'],
          'container-title': ['Annals of Internal Medicine'],
          ISSN: ['0003-4819'],
          type: 'journal-article',
          abstract:
            '<jats:p>Methods: We systematically searched MEDLINE, Embase, and the Cochrane Library following PRISMA guidelines. Two reviewers independently screened records, extracted data, assessed risk of bias with RoB 2, and pooled hazard ratios using a random-effects meta-analysis.</jats:p>',
          indexed: { 'date-time': '2026-12-01T13:00:00Z' },
        },
      ],
    },
  });

  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: crossrefAbstractOnly } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'acpjournals.org', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  const scan = await engine.runScanAllSources({
    triggerType: 'MANUAL_SCAN_NOW',
    referenceUtc: new Date('2026-12-01T15:00:00Z'),
  });

  assert.equal(scan.newFlaggedInScan, 1);
  const row = db.prepare('SELECT * FROM articles LIMIT 1').get() as Record<string, unknown>;
  assert.equal(row.is_flagged, 1);
  assert.equal(row.abstract_source, 'Crossref API');
  assert.ok(
    row.systematic_review_status === SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED ||
      row.systematic_review_status === SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE,
    `Expected Confirmed or Probable SR from abstract-only methods, got ${row.systematic_review_status}`
  );
});

test('17. Strict 23h 59m Iran window rejects yesterday/old months/stale indexes while surfacing Day-1 Systematic Reviews without publisher clock', async () => {
  const { isArticleOutsideCycleWindow } = await import('../server/monitoring/cycleManager');
  const { reclassifyExistingArticleTimings } = await import('../server/database/db');
  const { TimingClassification } = await import('../shared/types');

  // Active 23h 59m Iran window: 2026-12-01 18:30 IRST (15:00Z) -> 2026-12-02 18:29 IRST (14:59Z)
  const windowStartUtc = '2026-12-01T15:00:00.000Z';
  const windowEndUtc = '2026-12-02T14:59:00.000Z';

  // Rejects yesterday, previous months, partial year-month, and old years even when Cloudflare hides publisherPubDate
  assert.equal(
    isArticleOutsideCycleWindow({ windowStartUtc, windowEndUtc, crossrefPubDate: '2026-11-30' }),
    true,
    'Yesterday (2026-11-30) must be OUTSIDE_WINDOW'
  );
  assert.equal(
    isArticleOutsideCycleWindow({ windowStartUtc, windowEndUtc, pubmedPubDate: '2026-09-07' }),
    true,
    '3 months ago (2026-09-07) must be OUTSIDE_WINDOW'
  );
  assert.equal(
    isArticleOutsideCycleWindow({ windowStartUtc, windowEndUtc, crossrefPubDate: '2022-01' }),
    true,
    'Old year-month (2022-01) must be OUTSIDE_WINDOW'
  );
  assert.equal(
    isArticleOutsideCycleWindow({ windowStartUtc, windowEndUtc, crossrefPubDate: '2005-03-01' }),
    true,
    'Old year (2005-03-01) must be OUTSIDE_WINDOW'
  );
  // Stale API index (>24h before windowStartUtc) must be rejected even if pubDate claims Day 1
  assert.equal(
    isArticleOutsideCycleWindow({
      windowStartUtc,
      windowEndUtc,
      crossrefPubDate: '2026-12-01',
      apiIndexedAt: '2026-11-29T12:00:00Z',
    }),
    true,
    'Article indexed >24h before window start must be OUTSIDE_WINDOW'
  );
  // Explicit publisher timestamp before 18:30 IRST must be rejected
  assert.equal(
    isArticleOutsideCycleWindow({
      windowStartUtc,
      windowEndUtc,
      publisherPubDate: '2026-12-01',
      publisherTimestampUtc: '2026-12-01T07:13:00Z',
      publisherHasExplicitTime: true,
    }),
    true,
    'Explicit pre-18:30-IRST publisher timestamp must be OUTSIDE_WINDOW'
  );

  // Day-1 morning UTC indexing (e.g. Cochrane 07:13Z) WITHOUT explicit publisher clock MUST stay in Dec 1 window!
  assert.equal(
    isArticleOutsideCycleWindow({
      windowStartUtc,
      windowEndUtc,
      pubmedPubDate: '2026-12-01',
      crossrefPubDate: '2026-12-01',
      apiIndexedAt: '2026-12-01T07:13:00Z',
    }),
    false,
    'Day-1 article (2026-12-01) indexed at 07:13Z without explicit publisher clock must remain inside Dec 1 window'
  );

  // Accepts article published/indexed up to 18:28 IRST Day 2 (inside 23h 59m window)
  assert.equal(
    isArticleOutsideCycleWindow({
      windowStartUtc,
      windowEndUtc,
      crossrefPubDate: '2026-12-02',
      apiIndexedAt: '2026-12-02T14:45:00Z', // 18:15 IRST Day 2 (inside 18:29 IRST cutoff!)
    }),
    false,
    'Article published at 18:15 IRST Day 2 must be inside the 23h 59m window'
  );

  // End-to-end MonitoringEngine test: 1 old (Nov 15), 1 stale pre-indexed (>24h earlier), 1 Day-1 morning UTC (07:13Z), 1 in-window (15:04Z)
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'jama' THEN 1 ELSE 0 END").run();

  const emptyFetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: EMPTY_CROSSREF } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'jamanetwork.com/rss/', response: { status: 200, contentType: 'text/xml', body: '<rss><channel></channel></rss>' } },
  ]);
  const baselineEngine = makeEngine(db, emptyFetcher);
  await baselineEngine.runScanAllSources({
    triggerType: 'BASELINE',
    referenceUtc: new Date('2026-12-01T15:01:00Z'),
  });

  const crossrefUrl = emptyFetcher.requestedUrls.find((u) => u.includes('api.crossref.org')) || '';
  assert.ok(crossrefUrl.includes('from-index-date:'), 'Crossref query must retain from-index-date');
  assert.ok(crossrefUrl.includes('from-pub-date:'), 'Crossref query must include from-pub-date to avoid 2001-2022 noise');

  const mixedCrossref = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1001/jama.2026.old001',
          URL: 'https://jamanetwork.com/journals/jama/fullarticle/2990001',
          title: ['Old November systematic review and meta-analysis of statins'],
          'container-title': ['JAMA'],
          ISSN: ['0098-7484'],
          abstract: '<jats:p>We searched MEDLINE and Embase according to PRISMA guidelines with RoB 2.</jats:p>',
          'published-online': { 'date-parts': [[2026, 11, 15]] },
          indexed: { 'date-time': '2026-12-01T15:10:00Z' },
        },
        {
          DOI: '10.1001/jama.2026.day1morning',
          URL: 'https://jamanetwork.com/journals/jama/fullarticle/2990002',
          title: ['Day-1 morning UTC systematic review and meta-analysis of anticoagulants'],
          'container-title': ['JAMA'],
          ISSN: ['0098-7484'],
          abstract: '<jats:p>We searched MEDLINE and Embase according to PRISMA guidelines with RoB 2.</jats:p>',
          'published-online': { 'date-parts': [[2026, 12, 1]] },
          indexed: { 'date-time': '2026-12-01T07:13:00Z' },
        },
        {
          DOI: '10.1001/jama.2026.new003',
          URL: 'https://jamanetwork.com/journals/jama/fullarticle/2990003',
          title: ['Brand-new in-window systematic review and meta-analysis of SGLT2 inhibitors'],
          'container-title': ['JAMA'],
          ISSN: ['0098-7484'],
          abstract: '<jats:p>We searched MEDLINE, Embase, and Cochrane CENTRAL according to PRISMA guidelines with RoB 2.</jats:p>',
          'published-online': { 'date-parts': [[2026, 12, 1]] },
          indexed: { 'date-time': '2026-12-01T15:04:00Z' },
        },
      ],
    },
  });

  const liveFetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: mixedCrossref } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'jamanetwork.com/rss/', response: { status: 200, contentType: 'text/xml', body: '<rss><channel></channel></rss>' } },
    { match: 'jamanetwork.com/journals/', response: CF_403 },
  ]);

  const liveEngine = makeEngine(db, liveFetcher);
  const scanRes = await liveEngine.runScanAllSources({
    triggerType: 'SCHEDULED',
    referenceUtc: new Date('2026-12-01T15:06:00Z'),
  });

  // Both Day-1 Systematic Reviews (07:13Z UTC batch without publisher clock + 15:04Z) appear in current window!
  assert.equal(scanRes.currentCycleTotalFlagged, 2, 'Both Day-1 Systematic Reviews must count in active 23h 59m window');

  const oldRow = db.prepare('SELECT timing_classification FROM articles WHERE doi = ?').get('10.1001/jama.2026.old001') as { timing_classification: string };
  const day1Row = db.prepare('SELECT timing_classification FROM articles WHERE doi = ?').get('10.1001/jama.2026.day1morning') as { timing_classification: string };
  const newRow = db.prepare('SELECT timing_classification FROM articles WHERE doi = ?').get('10.1001/jama.2026.new003') as { timing_classification: string };

  assert.equal(oldRow.timing_classification, TimingClassification.OUTSIDE_WINDOW);
  assert.equal(day1Row.timing_classification, TimingClassification.OBSERVED_IN_WINDOW);
  assert.equal(newRow.timing_classification, TimingClassification.OBSERVED_IN_WINDOW);

  // Verify bidirectional non-destructive startup reconciliation:
  // 1) Old article mislabeled OBSERVED_IN_WINDOW -> moved to OUTSIDE_WINDOW
  // 2) Day-1 morning article mislabeled OUTSIDE_WINDOW -> restored to OBSERVED_IN_WINDOW
  db.prepare("UPDATE articles SET timing_classification = 'OBSERVED_IN_WINDOW' WHERE doi = ?").run('10.1001/jama.2026.old001');
  db.prepare("UPDATE articles SET timing_classification = 'OUTSIDE_WINDOW' WHERE doi = ?").run('10.1001/jama.2026.day1morning');
  const reclassified = reclassifyExistingArticleTimings(db);
  assert.equal(reclassified, 2);
  const afterOld = db.prepare('SELECT timing_classification FROM articles WHERE doi = ?').get('10.1001/jama.2026.old001') as { timing_classification: string };
  const afterDay1 = db.prepare('SELECT timing_classification FROM articles WHERE doi = ?').get('10.1001/jama.2026.day1morning') as { timing_classification: string };
  assert.equal(afterOld.timing_classification, TimingClassification.OUTSIDE_WINDOW);
  assert.equal(afterDay1.timing_classification, TimingClassification.OBSERVED_IN_WINDOW);
  const totalStored = (db.prepare('SELECT COUNT(*) AS c FROM articles').get() as { c: number }).c;
  assert.equal(totalStored, 3, 'Reclassification must be strictly non-destructive');
});

test('18. Last 7 Days scan & filter surfaces recent 7-day Systematic Reviews while rejecting older weeks/years and keeping 23h 59m window pure', async () => {
  const { isArticlePublishedWithinLastDays } = await import('../server/monitoring/cycleManager');

  const refNow = new Date('2026-12-01T16:00:00Z'); // Dec 1, 2026 19:30 IRST

  // Within last 7 days (Nov 24..Dec 1)
  assert.equal(isArticlePublishedWithinLastDays({ days: 7, referenceUtc: refNow, crossrefPubDate: '2026-12-01' }), true);
  assert.equal(isArticlePublishedWithinLastDays({ days: 7, referenceUtc: refNow, pubmedPubDate: '2026-11-27' }), true);
  assert.equal(isArticlePublishedWithinLastDays({ days: 7, referenceUtc: refNow, rssPubDate: '2026-11-24' }), true);

  // Strictly older than 7 days (even if re-indexed by Crossref today!)
  assert.equal(
    isArticlePublishedWithinLastDays({
      days: 7,
      referenceUtc: refNow,
      crossrefPubDate: '2026-11-23',
      apiIndexedAt: '2026-12-01T15:30:00Z',
    }),
    false,
    '8 days ago must be excluded from Last 7 Days'
  );
  assert.equal(
    isArticlePublishedWithinLastDays({
      days: 7,
      referenceUtc: refNow,
      crossrefPubDate: '2024-06',
      apiIndexedAt: '2026-12-01T15:30:00Z',
    }),
    false,
    '2024-06 re-indexed today must be excluded from Last 7 Days'
  );
  assert.equal(
    isArticlePublishedWithinLastDays({
      days: 7,
      referenceUtc: refNow,
      crossrefPubDate: '2021-01',
      apiIndexedAt: '2026-12-01T15:30:00Z',
    }),
    false,
    '2021-01 re-indexed today must be excluded from Last 7 Days'
  );

  // End-to-end runRecentDaysScan test
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'lancet' THEN 1 ELSE 0 END").run();

  const crossrefWeekPayload = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1016/S0140-6736(26)88101-1',
          URL: 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)88101-1/fulltext',
          title: ['Immunotherapy in non-small-cell lung cancer: a systematic review and meta-analysis'],
          'container-title': ['The Lancet'],
          ISSN: ['0140-6736'],
          abstract: '<jats:p>We searched MEDLINE, Embase, and Cochrane CENTRAL using PRISMA guidelines and RoB 2.</jats:p>',
          'published-online': { 'date-parts': [[2026, 11, 27]] },
          indexed: { 'date-time': '2026-11-27T14:00:00Z' },
        },
        {
          DOI: '10.1016/S0140-6736(26)88102-2',
          URL: 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)88102-2/fulltext',
          title: ['Old September systematic review of malaria vaccines'],
          'container-title': ['The Lancet'],
          ISSN: ['0140-6736'],
          abstract: '<jats:p>We searched MEDLINE and Embase using PRISMA guidelines.</jats:p>',
          'published-online': { 'date-parts': [[2026, 9, 10]] },
          indexed: { 'date-time': '2026-12-01T15:00:00Z' },
        },
      ],
    },
  });

  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: crossrefWeekPayload } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'thelancet.com', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  const res = await engine.runRecentDaysScan({ days: 7, referenceUtc: refNow });

  assert.equal(res.days, 7);
  assert.equal(res.recentDaysTotalFlagged, 1, 'Exactly 1 Systematic Review published in the last 7 days');
  assert.equal(res.currentCycleTotalFlagged, 0, 'Articles from 4 days ago must NOT pollute today active 23h 59m window');
});

test('19. Crossref print-issue re-deposits (e.g. Sept 2 JAMA paper placed in Dec 1 print issue) resolve to immutable created date and stay OUTSIDE_WINDOW & outside Last 7 Days', async () => {
  const { resolveCrossrefWorkDates } = await import('../server/scrapers/apiConnectors');
  const { isArticlePublishedWithinLastDays } = await import('../server/monitoring/cycleManager');
  const { TimingClassification } = await import('../shared/types');

  // 1. Exact reproduction of JAMA 10.1001/jama.2026.18191 (Online First Sept 2, Print Issue Dec 1)
  const jamaRedeposit = resolveCrossrefWorkDates({
    'published-print': { 'date-parts': [[2026, 12, 1]] },
    published: { 'date-parts': [[2026, 12, 1]] },
    issued: { 'date-parts': [[2026, 12, 1]] },
    created: { 'date-parts': [[2026, 9, 2]], 'date-time': '2026-09-02T14:30:20Z' },
    indexed: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T16:07:11Z' },
  });
  assert.equal(jamaRedeposit.isPrintIssueRedeposit, true);
  assert.equal(jamaRedeposit.crossrefPubDate, '2026-09-02');
  assert.equal(jamaRedeposit.apiIndexedAt, '2026-09-02T14:30:20Z');

  // 2. Genuine same-day Online First article (embargo created 30m earlier, published-online today)
  const genuineOnlineFirst = resolveCrossrefWorkDates({
    'published-online': { 'date-parts': [[2026, 12, 1]] },
    published: { 'date-parts': [[2026, 12, 1]] },
    created: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T14:30:16Z' },
    indexed: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T15:06:00Z' },
  });
  assert.equal(genuineOnlineFirst.isPrintIssueRedeposit, false);
  assert.equal(genuineOnlineFirst.crossrefPubDate, '2026-12-01');
  assert.equal(genuineOnlineFirst.apiIndexedAt, '2026-12-01T15:06:00Z');

  // 3. Elsevier / eClinicalMedicine monthly issue (issued: 2026-12, no published-online, created Oct 18)
  const elsevierMonthly = resolveCrossrefWorkDates({
    issued: { 'date-parts': [[2026, 12]] },
    published: { 'date-parts': [[2026, 12]] },
    created: { 'date-parts': [[2026, 10, 18]], 'date-time': '2026-10-18T10:00:00Z' },
    indexed: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T15:10:00Z' },
  });
  assert.equal(elsevierMonthly.isPrintIssueRedeposit, true);
  assert.equal(elsevierMonthly.crossrefPubDate, '2026-10-18');
  assert.equal(elsevierMonthly.apiIndexedAt, '2026-10-18T10:00:00Z');

  // 4. End-to-end MonitoringEngine scan with JAMA print-issue re-deposit + genuine new Online First SR
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'jama' THEN 1 ELSE 0 END").run();

  const emptyFetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: EMPTY_CROSSREF } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'jamanetwork.com/rss/', response: { status: 200, contentType: 'text/xml', body: '<rss><channel></channel></rss>' } },
  ]);
  await makeEngine(db, emptyFetcher).runScanAllSources({
    triggerType: 'BASELINE',
    referenceUtc: new Date('2026-12-01T15:01:00Z'),
  });

  const refNow = new Date('2026-12-01T15:08:00Z'); // 18:38 IRST (7 min after baseline, inside 18:30 -> 18:29 Iran window)
  const crossrefPayload = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1001/jama.2026.18191',
          URL: 'https://jamanetwork.com/journals/jama/fullarticle/28518191',
          title: ['COVID-19 Vaccine Effectiveness and Safety: A Systematic Review and Meta-Analysis'],
          'container-title': ['JAMA'],
          ISSN: ['0098-7484'],
          abstract: '<jats:p>We systematically searched MEDLINE and Embase following PRISMA guidelines with RoB 2.</jats:p>',
          'published-print': { 'date-parts': [[2026, 12, 1]] },
          published: { 'date-parts': [[2026, 12, 1]] },
          issued: { 'date-parts': [[2026, 12, 1]] },
          created: { 'date-parts': [[2026, 9, 2]], 'date-time': '2026-09-02T14:30:20Z' },
          indexed: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T15:07:11Z' },
        },
        {
          DOI: '10.1001/jama.2026.99999',
          URL: 'https://jamanetwork.com/journals/jama/fullarticle/28599999',
          title: ['GLP-1 Receptor Agonists and Heart Failure: A Systematic Review and Meta-Analysis'],
          'container-title': ['JAMA'],
          ISSN: ['0098-7484'],
          abstract: '<jats:p>We systematically searched MEDLINE, Embase, and Cochrane CENTRAL using PRISMA guidelines and RoB 2.</jats:p>',
          'published-online': { 'date-parts': [[2026, 12, 1]] },
          published: { 'date-parts': [[2026, 12, 1]] },
          created: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T14:30:16Z' },
          indexed: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T15:06:00Z' },
        },
      ],
    },
  });

  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: crossrefPayload } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'jamanetwork.com/rss/', response: { status: 200, contentType: 'text/xml', body: '<rss><channel></channel></rss>' } },
    { match: 'jamanetwork.com/journals/', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  const scanRes = await engine.runScanAllSources({
    triggerType: 'SCHEDULED',
    referenceUtc: refNow,
  });

  const crossrefUrl = fetcher.requestedUrls.find((u) => u.includes('api.crossref.org')) || '';
  assert.ok(crossrefUrl.includes('from-created-date:'), 'Crossref query must include from-created-date filter');

  assert.equal(scanRes.currentCycleTotalFlagged, 1, 'Only the genuinely new Online First SR may count in active 23h 59m window');

  const redepositRow = db
    .prepare('SELECT crossref_pub_date, api_indexed_at, timing_classification FROM articles WHERE doi = ?')
    .get('10.1001/jama.2026.18191') as {
    crossref_pub_date: string;
    api_indexed_at: string;
    timing_classification: string;
  };
  assert.equal(redepositRow.crossref_pub_date, '2026-09-02');
  assert.equal(redepositRow.api_indexed_at, '2026-09-02T14:30:20Z');
  assert.equal(redepositRow.timing_classification, TimingClassification.OUTSIDE_WINDOW);
  assert.equal(
    isArticlePublishedWithinLastDays({
      days: 7,
      referenceUtc: refNow,
      crossrefPubDate: redepositRow.crossref_pub_date,
      apiIndexedAt: redepositRow.api_indexed_at,
    }),
    false,
    'Sept 2 print-issue re-deposit must also be excluded from Last 7 Days'
  );

  const genuineRow = db
    .prepare('SELECT crossref_pub_date, timing_classification FROM articles WHERE doi = ?')
    .get('10.1001/jama.2026.99999') as { crossref_pub_date: string; timing_classification: string };
  assert.equal(genuineRow.crossref_pub_date, '2026-12-01');
  assert.equal(genuineRow.timing_classification, TimingClassification.OBSERVED_IN_WINDOW);
});

test('20. Multi-source Publication Date Consensus rejects print-issue re-deposits, upgrades partial dates, detects conflicts, and powers strict exact-date matching', async () => {
  const { resolveConsensusPublicationDate } = await import('../server/services/publicationDateVerifier');
  const { getAuthoritativePublicationDate, isArticlePublishedOnDate } = await import(
    '../server/monitoring/cycleManager'
  );

  // 1. Multi-source agreement -> HIGH confidence
  const agreed = resolveConsensusPublicationDate({
    publisherPubDate: '2026-11-26',
    publisherDateVerified: true,
    pubmedPubDate: '2026-11-26',
    europePmcPubDate: '2026-11-26',
    crossrefOnlineDate: '2026-11-26',
  });
  assert.equal(agreed.bestPublicationDate, '2026-11-26');
  assert.equal(agreed.confidence, 'HIGH');
  assert.equal(agreed.agreeingSourcesCount, 4);
  assert.equal(agreed.printIssueRedepositDetected, false);
  assert.equal(agreed.conflict, null);

  // 2. Print-issue re-deposit (Crossref fallback says 2026-12-01, Europe PMC + Crossref created say 2026-09-02)
  const redeposit = resolveConsensusPublicationDate({
    europePmcPubDate: '2026-09-02',
    crossrefCreatedDate: '2026-09-02',
    crossrefFallbackDate: '2026-12-01',
    rssPubDate: '2026-12-01',
  });
  assert.equal(redeposit.bestPublicationDate, '2026-09-02');
  assert.equal(redeposit.printIssueRedepositDetected, true);
  assert.equal(redeposit.conflict?.field, 'publication_date');

  // 3. Partial month-only date (2026-11) upgraded by exact YYYY-MM-DD from Europe PMC (2026-11-18)
  const upgraded = resolveConsensusPublicationDate({
    crossrefFallbackDate: '2026-11',
    europePmcPubDate: '2026-11-18',
  });
  assert.equal(upgraded.bestPublicationDate, '2026-11-18');
  assert.equal(upgraded.confidence, 'MEDIUM');

  // 4. Genuine cross-source discrepancy (> 1 day) produces publication_date conflict
  const discrepancy = resolveConsensusPublicationDate({
    publisherPubDate: '2026-11-26',
    publisherDateVerified: true,
    pubmedPubDate: '2026-11-20',
  });
  assert.equal(discrepancy.bestPublicationDate, '2026-11-26');
  assert.equal(discrepancy.conflict?.field, 'publication_date');

  // 5. Strict exact-date matching via isArticlePublishedOnDate & getAuthoritativePublicationDate
  const auth = getAuthoritativePublicationDate({
    publisherPubDate: null,
    pubmedPubDate: '2026-11-26',
    crossrefPubDate: '2026-11-26',
  });
  assert.equal(auth, '2026-11-26');
  assert.equal(
    isArticlePublishedOnDate({ targetDate: '2026-11-26', pubmedPubDate: '2026-11-26', crossrefPubDate: '2026-11-26' }),
    true
  );
  assert.equal(
    isArticlePublishedOnDate({ targetDate: '2026-11-25', pubmedPubDate: '2026-11-26', crossrefPubDate: '2026-11-26' }),
    false
  );
  // Print-issue re-deposit on Dec 1 whose apiIndexedAt (created) is Sept 2 must NOT match Dec 1
  assert.equal(
    isArticlePublishedOnDate({
      targetDate: '2026-12-01',
      crossrefPubDate: '2026-12-01',
      apiIndexedAt: '2026-09-02T14:00:00Z',
    }),
    false
  );
});

test('21. Exact-date extraction + multi-select deletion & deleteAllArticles cleanly maintain SQLite integrity and counters', async () => {
  const { deleteAllArticles, deleteArticlesByIds } = await import('../server/database/db');
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'lancet' THEN 1 ELSE 0 END").run();

  const crossrefExactPayload = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1016/S0140-6736(26)77001-1',
          URL: 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)77001-1/fulltext',
          title: ['Targeted therapies in sepsis: a systematic review and meta-analysis'],
          'container-title': ['The Lancet'],
          ISSN: ['0140-6736'],
          abstract: '<jats:p>We searched MEDLINE, Embase, and Cochrane CENTRAL using PRISMA guidelines and RoB 2.</jats:p>',
          'published-online': { 'date-parts': [[2026, 11, 26]] },
          created: { 'date-parts': [[2026, 11, 26]], 'date-time': '2026-11-26T09:00:00Z' },
          indexed: { 'date-parts': [[2026, 11, 26]], 'date-time': '2026-11-26T10:00:00Z' },
        },
        {
          DOI: '10.1016/S0140-6736(26)77002-2',
          URL: 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)77002-2/fulltext',
          title: ['Adjacent day Nov 27 systematic review and meta-analysis of asthma'],
          'container-title': ['The Lancet'],
          ISSN: ['0140-6736'],
          abstract: '<jats:p>We searched MEDLINE and Embase using PRISMA guidelines and RoB 2.</jats:p>',
          'published-online': { 'date-parts': [[2026, 11, 27]] },
          created: { 'date-parts': [[2026, 11, 27]], 'date-time': '2026-11-27T09:00:00Z' },
          indexed: { 'date-parts': [[2026, 11, 27]], 'date-time': '2026-11-27T10:00:00Z' },
        },
      ],
    },
  });

  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org/works/10.1016', response: { status: 404, body: '{}' } },
    { match: 'api.crossref.org', response: { status: 200, body: crossrefExactPayload } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'thelancet.com', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher);
  const res = await engine.runExactDateScan({
    targetDate: '2026-11-26',
    referenceUtc: new Date('2026-12-01T16:00:00Z'),
  });

  // Verify exact-date query used from-created-date & until-created-date
  const crUrl = fetcher.requestedUrls.find((u) => u.includes('api.crossref.org')) || '';
  assert.ok(crUrl.includes('from-created-date:2026-11-25'), 'Exact date query should include targetDate - 1d');
  assert.ok(crUrl.includes('until-created-date:2026-11-27'), 'Exact date query should include targetDate + 1d');

  // Strictly 1 eligible article matches 2026-11-26 (the 2026-11-27 article is excluded from targetDate stats)
  assert.equal(res.targetDate, '2026-11-26');
  assert.equal(res.totalArticlesOnDate, 1);
  assert.equal(res.eligibleFlaggedCount, 1);

  const allIds = (db.prepare('SELECT id FROM articles ORDER BY id ASC').all() as Array<{ id: number }>).map(
    (r) => r.id
  );
  assert.equal(allIds.length, 2);

  // Selective delete of 1 article -> cascades observations/sources & updates counters
  const deletedOne = deleteArticlesByIds(db, [allIds[0]]);
  assert.equal(deletedOne, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM articles').get() as { c: number }).c, 1);
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS c FROM article_sources WHERE article_id = ?').get(allIds[0]) as { c: number }).c,
    0
  );

  // Bulk deleteAllArticles -> wipes remaining articles & resets source counters to 0
  const deletedRest = deleteAllArticles(db);
  assert.equal(deletedRest, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM articles').get() as { c: number }).c, 0);
  const lancetRow = db
    .prepare("SELECT discovered_count, api_discovered_count FROM sources WHERE slug = 'lancet'")
    .get() as { discovered_count: number; api_discovered_count: number };
  assert.equal(lancetRow.discovered_count, 0);
  assert.equal(lancetRow.api_discovered_count, 0);
});

test('22. Multi-source merge sorts newest dates first before maxArticlesPerScan cap so Crossref Dec 1 Systematic Reviews are never truncated behind 15 older PubMed entries', async () => {
  const { TimingClassification } = await import('../shared/types');
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'bmc_medicine' THEN 1 ELSE 0 END").run();

  // Baseline scan so subsequent scan uses SCHEDULED discovery inside Dec 1 23h 59m cycle
  const emptyFetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org', response: { status: 200, body: EMPTY_CROSSREF } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'bmcmedicine.biomedcentral.com', response: { status: 200, contentType: 'text/xml', body: '<rss><channel></channel></rss>' } },
  ]);
  await makeEngine(db, emptyFetcher).runScanAllSources({
    triggerType: 'BASELINE',
    referenceUtc: new Date('2026-12-01T15:01:00Z'),
  });

  // PubMed returns 15 older Sept-Nov articles
  const olderPmids = Array.from({ length: 15 }, (_, idx) => `41000${String(idx + 1).padStart(3, '0')}`);
  const pubmedArticlesXml = olderPmids
    .map((pmid, idx) => {
      const month = idx < 5 ? '11' : idx < 10 ? '10' : '09';
      const day = String(20 - (idx % 15)).padStart(2, '0');
      return `
        <PubmedArticle>
          <MedlineCitation>
            <PMID>${pmid}</PMID>
            <Article>
              <Journal><Title>BMC Medicine</Title></Journal>
              <ArticleTitle>Older Observational Cohort Study #${idx + 1}</ArticleTitle>
              <Abstract><AbstractText>Prospective cohort without review synthesis.</AbstractText></Abstract>
            </Article>
          </MedlineCitation>
          <PubmedData>
            <History>
              <PubMedPubDate PubStatus="pubmed"><Year>2026</Year><Month>${month}</Month><Day>${day}</Day><Hour>06</Hour><Minute>00</Minute></PubMedPubDate>
            </History>
            <ArticleIdList><ArticleId IdType="doi">10.1186/s12916-026-old-${idx + 1}</ArticleId></ArticleIdList>
          </PubmedData>
        </PubmedArticle>`;
    })
    .join('\n');

  const crossrefDec1Payload = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1186/s12916-026-dec1-sr',
          URL: 'https://bmcmedicine.biomedcentral.com/articles/10.1186/s12916-026-dec1-sr',
          title: ['Comparative Efficacy of Biologics in Severe Asthma: A Systematic Review and Meta-Analysis'],
          'container-title': ['BMC Medicine'],
          ISSN: ['1741-7015'],
          abstract: '<jats:p>We systematically searched MEDLINE, Embase, and Cochrane CENTRAL following PRISMA guidelines and assessed risk of bias with RoB 2.</jats:p>',
          'published-online': { 'date-parts': [[2026, 12, 1]] },
          published: { 'date-parts': [[2026, 12, 1]] },
          created: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T10:10:57Z' },
          indexed: { 'date-parts': [[2026, 12, 1]], 'date-time': '2026-12-01T10:15:00Z' },
        },
      ],
    },
  });

  const fetcher = new DynamicMockFetcher([
    { match: 'esearch.fcgi', response: { status: 200, body: JSON.stringify({ esearchresult: { idlist: olderPmids } }) } },
    { match: 'efetch.fcgi', response: { status: 200, contentType: 'text/xml', body: `<PubmedArticleSet>${pubmedArticlesXml}</PubmedArticleSet>` } },
    { match: 'api.crossref.org/works/10.1186', response: { status: 404, body: '{}' } },
    { match: 'api.crossref.org', response: { status: 200, body: crossrefDec1Payload } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'bmcmedicine.biomedcentral.com/rss', response: { status: 200, contentType: 'text/xml', body: '<rss><channel></channel></rss>' } },
    { match: 'bmcmedicine.biomedcentral.com/articles', response: CF_403 },
  ]);

  // Simulate default maxArticlesPerScan = 15 (even stricter than runtime 25) to prove newest-first merge preserves Dec 1 Crossref item
  const res = await makeEngine(db, fetcher, 15).runScanAllSources({
    triggerType: 'SCHEDULED',
    referenceUtc: new Date('2026-12-01T15:10:00Z'), // Dec 1, 18:40 IRST (9 min after baseline)
  });

  assert.equal(res.currentCycleTotalFlagged, 1, 'Dec 1 Crossref Systematic Review must not be truncated by 15 older PubMed records');
  const dec1Row = db
    .prepare('SELECT crossref_pub_date, timing_classification, systematic_review_status, is_flagged FROM articles WHERE doi = ?')
    .get('10.1186/s12916-026-dec1-sr') as {
    crossref_pub_date: string;
    timing_classification: string;
    systematic_review_status: string;
    is_flagged: number;
  };
  assert.equal(dec1Row.crossref_pub_date, '2026-12-01');
  assert.equal(dec1Row.is_flagged, 1);
  assert.ok(
    dec1Row.systematic_review_status === SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED ||
      dec1Row.systematic_review_status === SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE
  );
  assert.equal(dec1Row.timing_classification, TimingClassification.OBSERVED_IN_WINDOW);
});

test('23. Date range extraction scans Crossref across custom fromDate-toDate, matches authoritative range strictly, and preserves active window isolation', async () => {
  const { isArticlePublishedInDateRange } = await import('../server/monitoring/cycleManager');
  const db = initializeDatabase(':memory:');
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug = 'lancet' THEN 1 ELSE 0 END").run();

  assert.equal(
    isArticlePublishedInDateRange({
      fromDate: '2026-11-24',
      toDate: '2026-11-28',
      publisherPubDate: '2026-11-24',
    }),
    true
  );
  assert.equal(
    isArticlePublishedInDateRange({
      fromDate: '2026-11-24',
      toDate: '2026-11-28',
      publisherPubDate: '2026-11-28',
    }),
    true
  );
  assert.equal(
    isArticlePublishedInDateRange({
      fromDate: '2026-11-24',
      toDate: '2026-11-28',
      publisherPubDate: '2026-11-23',
    }),
    false
  );
  assert.equal(
    isArticlePublishedInDateRange({
      fromDate: '2026-11-24',
      toDate: '2026-11-28',
      publisherPubDate: '2026-11-29',
    }),
    false
  );

  const crossrefRangePayload = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1016/S0140-6736(26)11230-1',
          URL: 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)11230-1/fulltext',
          title: ['Global Stroke Outcomes: A Systematic Review and Meta-Analysis'],
          'container-title': ['The Lancet'],
          ISSN: ['0140-6736'],
          abstract: '<jats:p>A systematic review and meta-analysis of randomized controlled trials.</jats:p>',
          'published-online': { 'date-parts': [[2026, 11, 23]] },
          created: { 'date-parts': [[2026, 11, 23]], 'date-time': '2026-11-23T11:00:00Z' },
        },
        {
          DOI: '10.1016/S0140-6736(26)11250-2',
          URL: 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)11250-2/fulltext',
          title: ['Hypertension Therapy Comparisons: A Systematic Review and Meta-Analysis'],
          'container-title': ['The Lancet'],
          ISSN: ['0140-6736'],
          abstract: '<jats:p>PRISMA systematic review and random-effects meta-analysis across 42 trials.</jats:p>',
          'published-online': { 'date-parts': [[2026, 11, 25]] },
          created: { 'date-parts': [[2026, 11, 25]], 'date-time': '2026-11-25T11:00:00Z' },
        },
        {
          DOI: '10.1016/S0140-6736(26)11270-3',
          URL: 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)11270-3/fulltext',
          title: ['Heart Failure Biomarkers: A Systematic Review'],
          'container-title': ['The Lancet'],
          ISSN: ['0140-6736'],
          abstract: '<jats:p>Systematic review following PRISMA guidelines with RoB 2 risk of bias assessment.</jats:p>',
          'published-online': { 'date-parts': [[2026, 11, 27]] },
          created: { 'date-parts': [[2026, 11, 27]], 'date-time': '2026-11-27T11:00:00Z' },
        },
        {
          DOI: '10.1016/S0140-6736(26)11290-4',
          URL: 'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)11290-4/fulltext',
          title: ['Post-Range Sepsis Prognosis: A Systematic Review'],
          'container-title': ['The Lancet'],
          ISSN: ['0140-6736'],
          abstract: '<jats:p>Systematic review of sepsis cohorts.</jats:p>',
          'published-online': { 'date-parts': [[2026, 11, 29]] },
          created: { 'date-parts': [[2026, 11, 29]], 'date-time': '2026-11-29T11:00:00Z' },
        },
      ],
    },
  });

  const fetcher = new DynamicMockFetcher([
    { match: 'api.crossref.org/works/10.1016', response: { status: 404, body: '{}' } },
    { match: 'api.crossref.org', response: { status: 200, body: crossrefRangePayload } },
    { match: 'esearch.fcgi', response: { status: 200, body: EMPTY_PUBMED_SEARCH } },
    { match: 'europepmc', response: { status: 200, body: EMPTY_EPMC } },
    { match: 'thelancet.com', response: CF_403 },
  ]);

  const engine = makeEngine(db, fetcher, 25);
  const res = await engine.runDateRangeScan({
    fromDate: '2026-11-24',
    toDate: '2026-11-28',
    referenceUtc: new Date('2026-12-01T15:00:00Z'),
  });

  const crossrefUrl = fetcher.requestedUrls.find((u) => u.includes('api.crossref.org')) || '';
  assert.ok(crossrefUrl.includes('from-created-date:2026-11-23'), 'Date range query should expand start -1d for timezone margin');
  assert.ok(crossrefUrl.includes('until-created-date:2026-11-29'), 'Date range query should expand end +1d for timezone margin');

  assert.equal(res.fromDate, '2026-11-24');
  assert.equal(res.toDate, '2026-11-28');
  assert.equal(res.totalArticlesInRange, 2, 'Strictly 2026-11-25 and 2026-11-27 match 2026-11-24..2026-11-28');
  assert.equal(res.eligibleFlaggedCount, 2);

  // Active Dec 1 cycle must remain 0 flagged (extracted Nov articles are OUTSIDE_WINDOW)
  const overviewCycle = engine.ensureCurrentCycle(new Date('2026-12-01T15:00:00Z'));
  const dec1CycleRow = db
    .prepare('SELECT flagged_articles_count FROM monitoring_cycles WHERE id = ?')
    .get(overviewCycle.cycleId) as { flagged_articles_count: number };
  assert.equal(dec1CycleRow.flagged_articles_count, 0);
});

test('24. Analytics includes extracted OUTSIDE_WINDOW articles by publication date, and PATCH /api/settings cycleStartTimeTehran reclassifies articles', async () => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { DateTime } = await import('luxon');
  const { createApiRouter } = await import('../server/api/routes');
  const { PersistentMonitoringScheduler } = await import('../server/monitoring/scheduler');

  const db = initializeDatabase(':memory:');
  const config = loadConfig();
  const engine = makeEngine(db, new DynamicMockFetcher([]), 25);
  const scheduler = new PersistentMonitoringScheduler(engine, config);

  // Ensure the live active cycle exists with default 18:30 Iran start time
  const activeCycle = engine.ensureCurrentCycle();
  const activeStartUtc = DateTime.fromISO(activeCycle.startUtc, { zone: 'utc' });
  const active30MinIso = activeStartUtc.plus({ minutes: 30 }).toISO()!;
  const active35MinIso = activeStartUtc.plus({ minutes: 35 }).toISO()!;
  const activePubDate = activeCycle.cycleKey;
  const extractedPubDate = activeStartUtc.setZone('Asia/Tehran').minus({ days: 5 }).toFormat('yyyy-MM-dd');
  const extractedPubTimestamp = `${extractedPubDate}T12:00:00.000Z`;

  // Insert 1 extracted OUTSIDE_WINDOW article published 5 days ago, plus 1 active-window article published at 19:00 Iran (+30m into current active cycle)
  const insertArticle = db.prepare(
    `INSERT INTO articles (
      title, normalized_title_key, journal, doi, canonical_url, discovery_source, abstract_retrieval_status,
      publisher_pub_date, publisher_pub_timestamp, publisher_pub_has_time, publisher_pub_timezone,
      date_verification_status, first_observed_at, last_observed_at, first_cycle_id,
      is_flagged, detected_categories_json, detection_bases_json, systematic_review_status,
      classification_confidence, timing_classification, metadata_hash, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0.95, ?, ?, ?, ?)`
  );

  insertArticle.run(
    'Extracted 5-Days-Ago Systematic Review',
    'extracted-5d-ago-sr',
    'The Lancet',
    '10.1016/test-outside-5d',
    'https://www.thelancet.com/a1',
    'CROSSREF',
    'RETRIEVED',
    extractedPubDate,
    extractedPubTimestamp,
    1,
    'UTC',
    DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE,
    active35MinIso,
    active35MinIso,
    activeCycle.cycleId,
    '["SYSTEMATIC_REVIEW"]',
    '["TITLE"]',
    'SYSTEMATIC_REVIEW_CONFIRMED',
    'OUTSIDE_WINDOW',
    'hash-a1',
    active35MinIso,
    active35MinIso
  );

  insertArticle.run(
    'Iran 19:00 Active Cycle Systematic Review',
    'iran-1900-active-sr',
    'The Lancet',
    '10.1016/test-1900-active',
    'https://www.thelancet.com/a2',
    'CROSSREF',
    'RETRIEVED',
    activePubDate,
    active30MinIso,
    1,
    'UTC',
    DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE,
    active35MinIso,
    active35MinIso,
    activeCycle.cycleId,
    '["META_ANALYSIS"]',
    '["TITLE"]',
    'SYSTEMATIC_REVIEW_CONFIRMED',
    'CONFIRMED_IN_WINDOW',
    'hash-a2',
    active35MinIso,
    active35MinIso
  );

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, config, engine, scheduler }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  try {
    // Default analytics must include BOTH extracted OUTSIDE_WINDOW + active-window articles, plotted by publication date
    const analyticsRes = await fetch(`${baseUrl}/api/analytics`);
    assert.equal(analyticsRes.status, 200);
    const analytics = (await analyticsRes.json()) as {
      scope: string;
      groupBy: string;
      totalStoredFlagged: number;
      summary: { totalFlagged: number; confirmedSR: number };
      dailySeries: Array<{ dateKey: string; totalFlagged: number }>;
      categoryDistribution: Array<{ category: string; count: number }>;
    };
    assert.equal(analytics.scope, 'all');
    assert.equal(analytics.groupBy, 'publication_date');
    assert.equal(analytics.totalStoredFlagged, 2);
    assert.equal(analytics.summary.totalFlagged, 2);
    assert.equal(analytics.summary.confirmedSR, 2);
    assert.ok(analytics.dailySeries.some((d) => d.dateKey === extractedPubDate && d.totalFlagged === 1));
    assert.ok(analytics.dailySeries.some((d) => d.dateKey === activePubDate && d.totalFlagged === 1));
    assert.ok(analytics.categoryDistribution.some((c) => c.category === 'SYSTEMATIC_REVIEW' && c.count === 1));
    assert.ok(analytics.categoryDistribution.some((c) => c.category === 'META_ANALYSIS' && c.count === 1));

    // In-window filter excludes OUTSIDE_WINDOW
    const inWindowRes = await fetch(`${baseUrl}/api/analytics?scope=in_window`);
    const inWindow = (await inWindowRes.json()) as { summary: { totalFlagged: number } };
    assert.equal(inWindow.summary.totalFlagged, 1);

    // groupBy=observed_at places both articles onto their Tehran observation date
    const observedTehranDay = DateTime.fromISO(active35MinIso, { zone: 'utc' }).setZone('Asia/Tehran').toFormat('yyyy-MM-dd');
    const obsRes = await fetch(`${baseUrl}/api/analytics?groupBy=observed_at`);
    const obs = (await obsRes.json()) as { dailySeries: Array<{ dateKey: string; totalFlagged: number }> };
    assert.ok(obs.dailySeries.some((d) => d.dateKey === observedTehranDay && d.totalFlagged === 2));

    // Changing cycleStartTimeTehran from 18:30 to 20:30 puts 19:00 BEFORE the 20:30 start -> OUTSIDE_WINDOW
    const patchRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cycleStartTimeTehran: '20:30' }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = (await patchRes.json()) as { settings: { cycleStartTimeTehran: string } };
    assert.equal(patchBody.settings.cycleStartTimeTehran, '20:30');

    const afterTo2030 = db
      .prepare('SELECT timing_classification FROM articles WHERE doi = ?')
      .get('10.1016/test-1900-active') as { timing_classification: string };
    assert.equal(afterTo2030.timing_classification, 'OUTSIDE_WINDOW');

    // Changing back to 18:30 restores 19:00 inside [18:30, 18:29) -> CONFIRMED_IN_WINDOW
    const patchBackRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cycleStartTimeTehran: '18:30' }),
    });
    assert.equal(patchBackRes.status, 200);
    const afterBack = db
      .prepare('SELECT timing_classification FROM articles WHERE doi = ?')
      .get('10.1016/test-1900-active') as { timing_classification: string };
    assert.equal(afterBack.timing_classification, 'CONFIRMED_IN_WINDOW');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test('25. Upgraded abstract extraction handles OpenAlex inverted index, multiple citation_abstract meta tags, #abstracts, and JSON-LD abstract', async () => {
  const { decodeOpenAlexInvertedIndex, extractArticleMetadataFromHtml } = await import(
    '../server/extraction/metadata'
  );

  const inverted = {
    We: [0],
    conducted: [1],
    a: [2],
    living: [3],
    systematic: [4],
    review: [5],
    searching: [6],
    MEDLINE: [7],
    and: [8],
    Embase: [9],
    following: [10],
    PRISMA: [11],
    'guidelines.': [12],
  };
  const decoded = decodeOpenAlexInvertedIndex(inverted);
  assert.equal(
    decoded,
    'We conducted a living systematic review searching MEDLINE and Embase following PRISMA guidelines.'
  );
  assert.equal(decodeOpenAlexInvertedIndex(null), null);

  // Multi-tag citation_abstract HTML
  const multiMetaHtml = `
    <html><head>
      <meta name="citation_title" content="Living Review Test" />
      <meta name="citation_abstract" content="Background: Evaluating new treatments across randomized trials." />
      <meta name="citation_abstract" content="Methods: MEDLINE and Embase searched with PRISMA and RoB 2." />
    </head><body></body></html>
  `;
  const extractedMeta = extractArticleMetadataFromHtml(multiMetaHtml, 'https://example.org/a1');
  assert.ok(extractedMeta.abstract?.includes('Evaluating new treatments'));
  assert.ok(extractedMeta.abstract?.includes('PRISMA and RoB 2'));

  // JSON-LD abstract fallback
  const jsonLdHtml = `
    <html><head>
      <script type="application/ld+json">${JSON.stringify({
        headline: 'JSON-LD Abstract Paper',
        abstract:
          'We searched MEDLINE, Embase, and Cochrane CENTRAL using PRISMA criteria and pooled risk ratios.',
      })}</script>
    </head><body></body></html>
  `;
  const extractedJsonLd = extractArticleMetadataFromHtml(jsonLdHtml, 'https://example.org/a2');
  assert.ok(extractedJsonLd.abstract?.includes('Cochrane CENTRAL'));
});

test('26. Upgraded classification detects Living Systematic Reviews, structured abstracts, and partial methodological SR signals', async () => {
  const { classifyArticleRuleBased } = await import('../server/classification/rules');

  // Living systematic review without traditional title keyword, structured abstract headings
  const living = classifyArticleRuleBased({
    title: 'Pharmacotherapy for severe obesity: an updated living review and Bayesian comparison',
    abstract:
      'DATA SOURCES: MEDLINE, Embase, Google Scholar, and ClinicalTrials.gov were searched through November 2026. STUDY SELECTION: Two reviewers independently screened randomized trials using PICO eligibility criteria. DATA EXTRACTION: Risk of bias was evaluated with RoB 2 and GRADE certainty of evidence. SYNTHESIS: Random-effects forest plot and leave-one-out sensitivity analyses were performed.',
  });
  assert.equal(living.isFlagged, true);
  assert.equal(living.systematicReviewStatus, SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED);
  assert.ok(living.detectedCategories.includes(ReviewCategory.SYSTEMATIC_REVIEW));

  // Partial methodological review (no explicit "systematic review" phrase anywhere, 2 core methodological domains)
  const partialMethod = classifyArticleRuleBased({
    title: 'Long-term outcomes of antihypertensive combinations in older adults',
    abstract:
      'We searched Epistemonikos and PEDro from inception and pooled odds ratios in a random-effects synthesis following PRISMA reporting.',
  });
  assert.equal(partialMethod.isFlagged, true);
  assert.ok(partialMethod.detectedCategories.includes(ReviewCategory.SYSTEMATIC_REVIEW));
});

test('27. Unlimited custom journals CRUD API allows multiple custom sources and protects core 9 journals', async () => {
  const express = (await import('express')).default;
  const http = await import('node:http');
  const { createApiRouter } = await import('../server/api/routes');
  const { PersistentMonitoringScheduler } = await import('../server/monitoring/scheduler');

  const db = initializeDatabase(':memory:');
  const config = loadConfig();
  const engine = makeEngine(db, new DynamicMockFetcher([]), 25);
  const scheduler = new PersistentMonitoringScheduler(engine, config);

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ db, config, engine, scheduler }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  try {
    // Initially strictly 9 core journals (legacy empty custom_source_10 slot removed)
    const initialRes = await fetch(`${baseUrl}/api/sources`);
    const initialBody = (await initialRes.json()) as {
      sources: Array<{ id: number; slug: string; journalName: string; isCustomSource: boolean }>;
    };
    assert.equal(initialBody.sources.length, 9);
    assert.ok(initialBody.sources.every((s) => s.isCustomSource === false));

    // Create two custom journals cleanly
    const c1 = await fetch(`${baseUrl}/api/sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        journalName: 'NEJM Evidence',
        issn: '2766-5526',
        websiteUrl: 'https://evidence.nejm.org/',
      }),
    });
    assert.equal(c1.status, 201);
    const c1Body = (await c1.json()) as {
      source: { id: number; isCustomSource: boolean; configJson: Record<string, unknown> };
    };
    assert.equal(c1Body.source.isCustomSource, true);
    assert.equal(c1Body.source.configJson.issn, '2766-5526');

    const c2 = await fetch(`${baseUrl}/api/sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        journalName: 'BMJ Open',
        issn: '2044-6055',
        rssUrl: 'https://bmjopen.bmj.com/rss/current.xml',
      }),
    });
    assert.equal(c2.status, 201);
    const c2Body = (await c2.json()) as { source: { id: number; isCustomSource: boolean } };

    // Total sources is now 11
    const afterAddRes = await fetch(`${baseUrl}/api/sources`);
    const afterAdd = (await afterAddRes.json()) as { sources: Array<{ id: number }> };
    assert.equal(afterAdd.sources.length, 11);

    // Core journal cannot be deleted (403)
    const coreId = initialBody.sources[0].id;
    const delCore = await fetch(`${baseUrl}/api/sources/${coreId}`, { method: 'DELETE' });
    assert.equal(delCore.status, 403);

    // Custom journal can be updated and deleted
    const patchCustom = await fetch(`${baseUrl}/api/sources/${c2Body.source.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ journalName: 'BMJ Open Research', issn: '2044-6055' }),
    });
    assert.equal(patchCustom.status, 200);
    const patchCustomBody = (await patchCustom.json()) as { source: { journalName: string } };
    assert.equal(patchCustomBody.source.journalName, 'BMJ Open Research');

    const delCustom = await fetch(`${baseUrl}/api/sources/${c2Body.source.id}`, { method: 'DELETE' });
    assert.equal(delCustom.status, 200);

    const finalRes = await fetch(`${baseUrl}/api/sources`);
    const finalBody = (await finalRes.json()) as { sources: Array<{ id: number }> };
    assert.equal(finalBody.sources.length, 10);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});




