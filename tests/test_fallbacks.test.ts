import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeDatabase } from '../server/database/db';
import { loadConfig } from '../server/config';
import { MonitoringEngine } from '../server/monitoring/monitor';
import { HttpFetchOptions, HttpFetcher, HttpResponseData } from '../server/scrapers/base';
import {
  AnnalsAdapter,
  BmcMedicineAdapter,
  BmjAdapter,
  CmajAdapter,
  CochraneAdapter,
  EClinicalMedicineAdapter,
  JamaAdapter,
  JamaNetworkOpenAdapter,
  LancetAdapter,
} from '../server/scrapers/adapters';
import {
  AccessChannelStatus,
  DateVerificationStatus,
  EffectiveMonitoringStatus,
  RetrievalMethod,
  ReviewCategory,
  SourceHealthStatus,
  SourceRecord,
} from '../shared/types';

class PatternMockFetcher implements HttpFetcher {
  constructor(private readonly routes: Array<{ match: RegExp | string; response: Partial<HttpResponseData> }>) {}

  async fetchText(url: string, _options: HttpFetchOptions): Promise<HttpResponseData> {
    for (const r of this.routes) {
      const ok = typeof r.match === 'string' ? url.includes(r.match) : r.match.test(url);
      if (ok) {
        return {
          url,
          finalUrl: r.response.finalUrl || url,
          status: r.response.status ?? 200,
          contentType: r.response.contentType ?? 'text/html',
          body: r.response.body ?? '',
          blockedReason: r.response.blockedReason ?? null,
          isCloudflareBlock: r.response.isCloudflareBlock ?? false,
        };
      }
    }
    return {
      url,
      finalUrl: url,
      status: 403,
      contentType: 'text/html',
      body: '<html><head><title>Just a moment...</title></head><body>Cloudflare</body></html>',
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

function makeSource(partial: Partial<SourceRecord> & { slug: string; journalName: string; adapterType: string }): SourceRecord {
  return {
    id: 1,
    slug: partial.slug,
    journalName: partial.journalName,
    websiteUrl: partial.websiteUrl || 'https://example.org',
    adapterType: partial.adapterType,
    enabled: true,
    pollingIntervalMinutes: null,
    status: SourceHealthStatus.WORKING,
    directAccessStatus: AccessChannelStatus.NOT_ATTEMPTED,
    fallbackAccessStatus: AccessChannelStatus.NOT_ATTEMPTED,
    primaryApiStatus: AccessChannelStatus.NOT_ATTEMPTED,
    rssStatus: AccessChannelStatus.NOT_ATTEMPTED,
    effectiveMonitoringStatus: EffectiveMonitoringStatus.WORKING,
    activeRetrievalMethod: null,
    publisherDateVerifiable: false,
    channelDiagnostics: [],
    lastSuccessfulScan: null,
    lastScanAt: null,
    lastApiCheck: null,
    lastRssCheck: null,
    lastError: null,
    discoveredCount: 0,
    apiDiscoveredCount: 0,
    rssDiscoveredCount: 0,
    matchedCount: 0,
    unverifiedCount: 0,
    isCustomSource: false,
    configJson: partial.configJson || {},
  };
}

const PUBMED_COCHRANE_SEARCH = JSON.stringify({
  esearchresult: { idlist: ['43116751'] },
});

const PUBMED_COCHRANE_XML = `<?xml version="1.0"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID>43116751</PMID>
      <Article>
        <Journal>
          <ISSN>1469-493X</ISSN>
          <Title>The Cochrane database of systematic reviews</Title>
          <ISOAbbreviation>Cochrane Database Syst Rev</ISOAbbreviation>
        </Journal>
        <ArticleTitle>Anticoagulants for acute pulmonary embolism: a systematic review and meta-analysis</ArticleTitle>
        <Abstract>
          <AbstractText Label="BACKGROUND">We searched CENTRAL, MEDLINE, and Embase using PRISMA guidelines and assessed risk of bias with RoB 2.</AbstractText>
          <AbstractText Label="METHODS">Two reviewers independently screened studies and pooled hazard ratios in a random-effects meta-analysis.</AbstractText>
        </Abstract>
        <AuthorList>
          <Author><ForeName>Elena</ForeName><LastName>Rossi</LastName></Author>
        </AuthorList>
        <PublicationTypeList><PublicationType>Systematic Review</PublicationType></PublicationTypeList>
        <ArticleDate DateType="Electronic"><Year>2026</Year><Month>12</Month><Day>01</Day></ArticleDate>
      </Article>
    </MedlineCitation>
    <PubmedData>
      <ArticleIdList>
        <ArticleId IdType="doi">10.1002/14651858.CD099999.pub2</ArticleId>
        <ArticleId IdType="pmc">PMC12345678</ArticleId>
      </ArticleIdList>
    </PubmedData>
  </PubmedArticle>
</PubmedArticleSet>`;

test('1 & 15. Cochrane RSS combined with PubMed fallback deduplicates overlapping DOI and verifies CDSR identity', async () => {
  const cochraneRss = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <title>Cochrane Database of Systematic Reviews</title>
        <item>
          <title>Anticoagulants for acute pulmonary embolism: a systematic review and meta-analysis</title>
          <link>https://www.cochranelibrary.com/cdsr/doi/10.1002/14651858.CD099999.pub2/full</link>
          <guid>cochrane-guid-1</guid>
          <prism:doi>10.1002/14651858.CD099999.pub2</prism:doi>
          <pubDate>Tue, 01 Dec 2026 09:00:00 GMT</pubDate>
          <description>Short RSS summary.</description>
        </item>
      </channel>
    </rss>`;

  const fetcher = new PatternMockFetcher([
    { match: 'cochranelibrary.com/cdsr/table-of-contents/rss.xml', response: { status: 200, contentType: 'text/xml', body: cochraneRss } },
    { match: 'cochranelibrary.com/cdsr/table-of-contents', response: CF_403 },
    { match: 'esearch.fcgi', response: { status: 200, contentType: 'application/json', body: PUBMED_COCHRANE_SEARCH } },
    { match: 'efetch.fcgi', response: { status: 200, contentType: 'text/xml', body: PUBMED_COCHRANE_XML } },
    { match: 'cochranelibrary.com/cdsr/doi/', response: CF_403 },
  ]);

  const adapter = new CochraneAdapter();
  const res = await adapter.scan({
    source: makeSource({ slug: 'cochrane', journalName: 'Cochrane Library (CDSR)', adapterType: 'cochrane' }),
    fetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxConcurrency: 2,
    enableSupplementaryLookup: false,
  });

  assert.equal(res.items.length, 1, 'Overlapping RSS and PubMed records with same DOI must merge into 1 record');
  assert.equal(res.directAccessStatus, AccessChannelStatus.BLOCKED);
  assert.equal(res.fallbackAccessStatus, AccessChannelStatus.WORKING);
  assert.equal(res.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_FALLBACK);
  assert.equal(res.items[0].doi, '10.1002/14651858.cd099999.pub2');
  assert.equal(res.items[0].pmid, '43116751');
  assert.equal(res.items[0].rssPubDate, '2026-12-01');
  assert.equal(res.items[0].pubmedPubDate, '2026-12-01');
  assert.equal(res.items[0].abstractSource, 'PubMed E-utilities', 'Longer PubMed abstract enriches short RSS summary with attribution');
  assert.equal(res.items[0].dateVerification.normalizedDate, null, 'NEVER substitute RSS/PubMed date when publisher page is blocked');
  assert.equal(res.items[0].dateVerification.verificationStatus, DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE);
});

test('2. BMJ OPML & RSS autodiscovery locates "BMJ - Latest Research" feed without guessing URL', async () => {
  const opml = `<?xml version="1.0" encoding="UTF-8"?>
    <opml version="2.0">
      <body>
        <outline text="BMJ - News" title="BMJ - News" xmlUrl="https://www.bmj.com/feeds/news.xml" />
        <outline text="BMJ - Latest Research" title="BMJ - Latest Research" xmlUrl="https://www.bmj.com/feeds/latest-research.xml" />
      </body>
    </opml>`;

  const bmjResearchRss = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <title>BMJ - Latest Research</title>
        <item>
          <title>SGLT2 inhibitors and cardiovascular outcomes: network meta-analysis</title>
          <link>https://www.bmj.com/content/390/bmj-2026-081111</link>
          <guid>bmj-081111</guid>
          <prism:doi>10.1136/bmj-2026-081111</prism:doi>
          <pubDate>Tue, 01 Dec 2026 11:00:00 GMT</pubDate>
          <description>A comprehensive systematic review and network meta-analysis searching MEDLINE, Embase, and Cochrane CENTRAL.</description>
        </item>
      </channel>
    </rss>`;

  const fetcher = new PatternMockFetcher([
    { match: 'bmj.com/research/research', response: CF_403 },
    { match: 'bmj.com/about-bmj/resources-readers/rss-feeds', response: { status: 200, body: '<a href="https://www.bmj.com/rss/opml.xml">OPML</a>' } },
    { match: 'bmj.com/rss/opml.xml', response: { status: 200, contentType: 'text/xml', body: opml } },
    { match: 'bmj.com/feeds/latest-research.xml', response: { status: 200, contentType: 'text/xml', body: bmjResearchRss } },
    { match: 'esearch.fcgi', response: { status: 200, contentType: 'application/json', body: JSON.stringify({ esearchresult: { idlist: [] } }) } },
    { match: 'bmj.com/content/390', response: CF_403 },
  ]);

  const adapter = new BmjAdapter();
  const res = await adapter.scan({
    source: makeSource({ slug: 'bmj', journalName: 'BMJ', adapterType: 'bmj' }),
    fetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxConcurrency: 2,
    enableSupplementaryLookup: false,
  });

  assert.equal(res.items.length, 1);
  assert.equal(res.activeRetrievalMethod, RetrievalMethod.OFFICIAL_RSS);
  assert.equal(res.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_RSS);
  assert.equal(res.listingUrlUsed, 'https://www.bmj.com/feeds/latest-research.xml');
  assert.equal(res.items[0].doi, '10.1136/bmj-2026-081111');
  assert.equal(res.items[0].abstractSource, 'Official RSS (BMJ - Latest Research)');
  assert.equal(res.items[0].dateVerification.verificationStatus, DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE);
});

test('3. JAMA Network Open uses official site_214/187.xml RSS fallback when direct pages return 403', async () => {
  const jnoRss = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <title>JAMA Network Open New Online</title>
        <item>
          <title>Telehealth interventions in primary care: a scoping review</title>
          <link>https://jamanetwork.com/journals/jamanetworkopen/fullarticle/2842201</link>
          <guid>jno-2842201</guid>
          <prism:doi>10.1001/jamanetworkopen.2026.44001</prism:doi>
          <pubDate>Tue, 01 Dec 2026 15:00:00 GMT</pubDate>
          <description>This scoping review mapped 84 telehealth studies published across PubMed and Scopus to identify evidence gaps.</description>
        </item>
      </channel>
    </rss>`;

  const fetcher = new PatternMockFetcher([
    { match: 'jamanetwork.com/journals/jamanetworkopen/currentissue', response: CF_403 },
    { match: 'jamanetwork.com/journals/jamanetworkopen/newonline', response: CF_403 },
    { match: 'jamanetwork.com/rss/site_214/187.xml', response: { status: 200, contentType: 'text/xml', body: jnoRss } },
    { match: 'jamanetwork.com/journals/jamanetworkopen/fullarticle/', response: CF_403 },
  ]);

  const adapter = new JamaNetworkOpenAdapter();
  const res = await adapter.scan({
    source: makeSource({ slug: 'jama_network_open', journalName: 'JAMA Network Open', adapterType: 'jama_network_open' }),
    fetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxConcurrency: 2,
    enableSupplementaryLookup: false,
  });

  assert.equal(res.items.length, 1);
  assert.equal(res.activeRetrievalMethod, RetrievalMethod.OFFICIAL_RSS);
  assert.equal(res.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_RSS);
  assert.equal(res.items[0].discoverySource, 'JAMA Network Open Official RSS');
  assert.equal(res.items[0].rssPubDate, '2026-12-01');
  assert.equal(res.items[0].dateVerification.normalizedDate, null);
  assert.equal(res.items[0].dateVerification.verificationStatus, DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE);
});

test('4. CMAJ RSS current.xml works and combines with PubMed online publication discovery', async () => {
  const cmajRss = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <title>CMAJ Current Issue</title>
        <item>
          <title>Screening for frailty in older adults: an umbrella review</title>
          <link>https://www.cmaj.ca/content/198/45/E1500</link>
          <guid>cmaj-e1500</guid>
          <prism:doi>10.1503/cmaj.260500</prism:doi>
          <pubDate>Mon, 30 Nov 2026 08:00:00 GMT</pubDate>
          <description>An umbrella review synthesizing systematic reviews on frailty screening tools in primary care.</description>
        </item>
      </channel>
    </rss>`;

  const cmajPubMedXml = `<?xml version="1.0"?>
    <PubmedArticleSet>
      <PubmedArticle>
        <MedlineCitation>
          <PMID>43119001</PMID>
          <Article>
            <Journal><ISSN>1488-2329</ISSN><Title>CMAJ : Canadian Medical Association journal</Title></Journal>
            <ArticleTitle>Virtual urgent care models: a systematic review</ArticleTitle>
            <Abstract><AbstractText>Systematic search of MEDLINE and Embase with PRISMA reporting and RoB 2 assessment.</AbstractText></Abstract>
            <ArticleDate DateType="Electronic"><Year>2026</Year><Month>12</Month><Day>01</Day></ArticleDate>
          </Article>
        </MedlineCitation>
        <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1503/cmaj.260512</ArticleId></ArticleIdList></PubmedData>
      </PubmedArticle>
    </PubmedArticleSet>`;

  const fetcher = new PatternMockFetcher([
    { match: 'cmaj.ca/content/current', response: CF_403 },
    { match: 'cmaj.ca/rss/current.xml', response: { status: 200, contentType: 'text/xml', body: cmajRss } },
    { match: 'cmaj.ca/rss/ahead.xml', response: CF_403 },
    { match: 'esearch.fcgi', response: { status: 200, contentType: 'application/json', body: JSON.stringify({ esearchresult: { idlist: ['43119001'] } }) } },
    { match: 'efetch.fcgi', response: { status: 200, contentType: 'text/xml', body: cmajPubMedXml } },
    { match: 'cmaj.ca/content/', response: CF_403 },
    { match: 'doi.org/', response: CF_403 },
  ]);

  const adapter = new CmajAdapter();
  const res = await adapter.scan({
    source: makeSource({ slug: 'cmaj', journalName: 'CMAJ', adapterType: 'cmaj' }),
    fetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxConcurrency: 2,
    enableSupplementaryLookup: false,
  });

  assert.equal(res.items.length, 2, 'Combines current-issue RSS item + online PubMed item');
  assert.equal(res.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_FALLBACK);
  assert.ok(res.items.some((i) => i.doi === '10.1503/cmaj.260500'));
  assert.ok(res.items.some((i) => i.doi === '10.1503/cmaj.260512' && i.pmid === '43119001'));
});

test('5 & 11. BMC Medicine uses Springer Nature Meta API with env key and never claims API date is publisher-page verified', async () => {
  const springerJson = JSON.stringify({
    records: [
      {
        doi: '10.1186/s12916-026-04123-x',
        title: 'Biomarker-guided antibiotic stewardship: an individual participant data meta-analysis',
        publicationName: 'BMC Medicine',
        issn: '1741-7015',
        onlineDate: '2026-12-01',
        contentType: 'Article',
        abstract: 'Background: We conducted an individual participant data meta-analysis across 14 randomized trials registered in PROSPERO.',
        creators: [{ creator: 'A. Patel' }, { creator: 'M. Lindholm' }],
        url: [{ format: 'html', value: 'https://bmcmedicine.biomedcentral.com/articles/10.1186/s12916-026-04123-x' }],
      },
    ],
  });

  const fetcher = new PatternMockFetcher([
    { match: 'link.springer.com/journal/12916', response: CF_403 },
    { match: 'bmcmedicine.biomedcentral.com/articles/most-recent/rss.xml', response: CF_403 },
    { match: 'api.springernature.com/meta/v2/json', response: { status: 200, contentType: 'application/json', body: springerJson } },
    { match: 'esearch.fcgi', response: { status: 200, contentType: 'application/json', body: JSON.stringify({ esearchresult: { idlist: [] } }) } },
    { match: 'bmcmedicine.biomedcentral.com/articles/10.1186', response: CF_403 },
  ]);

  const adapter = new BmcMedicineAdapter();
  const res = await adapter.scan({
    source: makeSource({ slug: 'bmc_medicine', journalName: 'BMC Medicine', adapterType: 'bmc_medicine' }),
    fetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxConcurrency: 2,
    enableSupplementaryLookup: false,
    springerNatureApiKey: 'test-springer-key-only',
  });

  assert.equal(res.items.length, 1);
  assert.equal(res.activeRetrievalMethod, RetrievalMethod.PUBLISHER_API);
  assert.equal(res.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_API);
  assert.equal(res.items[0].doi, '10.1186/s12916-026-04123-x');
  assert.equal(res.items[0].abstractSource, 'Springer Nature Meta API');
  assert.equal(res.items[0].dateVerification.normalizedDate, null, 'Springer API date must NEVER be stored as publisher-page verified date');
  assert.equal(res.items[0].dateVerification.verificationStatus, DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE);
});

test('6, 7, 8 & 10. PubMed, Crossref, and Europe PMC fallbacks work in priority order with accurate abstract-source attribution', async () => {
  // Test Crossref fallback when Direct, RSS, Springer API, and PubMed fail
  const crossrefBody = JSON.stringify({
    message: {
      items: [
        {
          DOI: '10.1186/s12916-026-05001-1',
          URL: 'https://link.springer.com/article/10.1186/s12916-026-05001-1',
          title: ['Machine learning sepsis alerts: a systematic review'],
          'container-title': ['BMC Medicine'],
          ISSN: ['1741-7015'],
          type: 'journal-article',
          abstract: '<jats:p>We systematically searched MEDLINE and Embase following PRISMA guidelines.</jats:p>',
          author: [{ given: 'Sara', family: 'Kim' }],
          'published-online': { 'date-parts': [[2026, 12, 1]] },
        },
      ],
    },
  });

  const fetcherCrossref = new PatternMockFetcher([
    { match: 'api.crossref.org/journals/1741-7015/works', response: { status: 200, contentType: 'application/json', body: crossrefBody } },
    { match: 'esearch.fcgi', response: { status: 503, body: 'unavailable' } },
  ]);

  const bmc = new BmcMedicineAdapter();
  const crRes = await bmc.scan({
    source: makeSource({ slug: 'bmc_medicine', journalName: 'BMC Medicine', adapterType: 'bmc_medicine' }),
    fetcher: fetcherCrossref,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxConcurrency: 2,
    enableSupplementaryLookup: false,
    springerNatureApiKey: null,
  });

  assert.equal(crRes.items.length, 1);
  assert.equal(crRes.activeRetrievalMethod, RetrievalMethod.CROSSREF_API);
  assert.equal(crRes.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_CROSSREF);
  assert.equal(crRes.items[0].crossrefPubDate, '2026-12-01');
  assert.equal(crRes.items[0].abstractSource, 'Crossref API');
  assert.equal(crRes.items[0].dateVerification.normalizedDate, null);

  // Test Europe PMC fallback when Crossref also fails
  const epmcBody = JSON.stringify({
    resultList: {
      result: [
        {
          pmid: '43199000',
          pmcid: 'PMC9999999',
          doi: '10.1186/s12916-026-05002-2',
          title: 'Overview of reviews on digital mental health interventions',
          authorString: 'J. Doe, K. Lee',
          journalTitle: 'BMC Medicine',
          journalInfo: { journal: { title: 'BMC Medicine', essn: '1741-7015' } },
          abstractText: 'This overview of reviews evaluated 19 systematic reviews across major medical databases.',
          firstPublicationDate: '2026-12-01',
        },
      ],
    },
  });

  const fetcherEpmc = new PatternMockFetcher([
    { match: 'ebi.ac.uk/europepmc/webservices/rest/search', response: { status: 200, contentType: 'application/json', body: epmcBody } },
    { match: 'api.crossref.org', response: { status: 503, body: 'unavailable' } },
    { match: 'esearch.fcgi', response: { status: 503, body: 'unavailable' } },
  ]);

  const epmcRes = await bmc.scan({
    source: makeSource({ slug: 'bmc_medicine', journalName: 'BMC Medicine', adapterType: 'bmc_medicine' }),
    fetcher: fetcherEpmc,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    maxConcurrency: 2,
    enableSupplementaryLookup: false,
    springerNatureApiKey: null,
  });

  assert.equal(epmcRes.items.length, 1);
  assert.equal(epmcRes.activeRetrievalMethod, RetrievalMethod.EUROPE_PMC_API);
  assert.equal(epmcRes.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_EUROPE_PMC);
  assert.equal(epmcRes.items[0].abstractSource, 'Europe PMC API');
  assert.equal(epmcRes.items[0].pmid, '43199000');
  assert.equal(epmcRes.items[0].pmcid, 'PMC9999999');
});

test('9, 12 & 14. Engine never auto-disables source after 403 and prevents duplicates when 30-day RSS feed is reprocessed', async () => {
  const db = initializeDatabase(':memory:');
  // Enable only cochrane (all blocked) and jama_network_open (RSS works with 30-day rolling item)
  db.prepare("UPDATE sources SET enabled = CASE WHEN slug IN ('cochrane', 'jama_network_open') THEN 1 ELSE 0 END").run();

  const jnoRollingRss = `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <title>JAMA Network Open New Online</title>
        <item>
          <title>Statins in older adults: a systematic review and meta-analysis</title>
          <link>https://jamanetwork.com/journals/jamanetworkopen/fullarticle/2840001</link>
          <guid>jno-old-item-1</guid>
          <prism:doi>10.1001/jamanetworkopen.2026.10001</prism:doi>
          <pubDate>Sun, 15 Nov 2026 15:00:00 GMT</pubDate>
          <description>We searched MEDLINE, Embase, and Cochrane CENTRAL using PRISMA guidelines and assessed risk of bias with RoB 2.</description>
        </item>
      </channel>
    </rss>`;

  const fetcher = new PatternMockFetcher([
    { match: 'jamanetwork.com/rss/site_214/187.xml', response: { status: 200, contentType: 'text/xml', body: jnoRollingRss } },
    { match: 'esearch.fcgi', response: { status: 503, body: 'unavailable' } },
    { match: 'api.crossref.org', response: { status: 503, body: 'unavailable' } },
    { match: 'europepmc', response: { status: 503, body: 'unavailable' } },
  ]);

  const engine = new MonitoringEngine({
    db,
    config: loadConfig({ dbPath: ':memory:', geminiApiKey: null, springerNatureApiKey: null }),
    fetcher,
    allowLocalInTests: true,
    enableSupplementaryLookup: false,
  });

  const scan1 = await engine.runScanAllSources({
    triggerType: 'BASELINE',
    referenceUtc: new Date('2026-12-01T15:05:00Z'),
  });
  const scan2 = await engine.runScanAllSources({
    triggerType: 'SCHEDULED',
    referenceUtc: new Date('2026-12-01T15:10:00Z'),
  });

  // Verify Cochrane was NOT auto-disabled after HTTP 403 / failed fallbacks
  const cochrane = engine.listSources().find((s) => s.slug === 'cochrane')!;
  assert.equal(cochrane.enabled, true, 'Source must NEVER be automatically disabled after HTTP 403');
  assert.equal(cochrane.directAccessStatus, AccessChannelStatus.BLOCKED);
  assert.equal(cochrane.effectiveMonitoringStatus, EffectiveMonitoringStatus.CLOUDFLARE_BLOCKED);

  // Verify JAMA Network Open works through RSS and 30-day rolling feed reprocessing creates NO duplicates
  const jno = engine.listSources().find((s) => s.slug === 'jama_network_open')!;
  assert.equal(jno.enabled, true);
  assert.equal(jno.directAccessStatus, AccessChannelStatus.BLOCKED);
  assert.equal(jno.fallbackAccessStatus, AccessChannelStatus.WORKING);
  assert.equal(jno.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_RSS);

  assert.equal(scan1.newArticlesInScan, 1);
  assert.equal(scan2.newArticlesInScan, 0, 'Repeated RSS scan of 30-day rolling feed must create 0 new articles');

  const articleCount = (db.prepare('SELECT COUNT(*) AS c FROM articles').get() as { c: number }).c;
  const discoveryLogs = (
    db.prepare("SELECT COUNT(*) AS c FROM application_logs WHERE event_type = 'ARTICLE_DISCOVERED'").get() as { c: number }
  ).c;
  assert.equal(articleCount, 1);
  assert.equal(discoveryLogs, 1, 'Repeated RSS scan must create 0 duplicate discovery log entries');

  // Verify stored article passed unchanged screening pipeline
  const stored = db.prepare('SELECT * FROM articles LIMIT 1').get() as Record<string, unknown>;
  assert.equal(stored.is_flagged, 1);
  assert.ok(String(stored.detected_categories_json).includes(ReviewCategory.SYSTEMATIC_REVIEW));
  assert.equal(stored.date_verification_status, DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE);
});

test('13. Regression tests for the four previously working adapters (JAMA, The Lancet, Annals, eClinicalMedicine)', async () => {
  const sampleRss = (title: string, link: string, doi: string) => `<?xml version="1.0"?>
    <rss version="2.0" xmlns:prism="http://purl.org/rss/1.0/modules/prism/">
      <channel>
        <item>
          <title>${title}</title>
          <link>${link}</link>
          <prism:doi>${doi}</prism:doi>
          <pubDate>Tue, 01 Dec 2026 14:00:00 GMT</pubDate>
          <description>A systematic review and meta-analysis searching MEDLINE and Embase with PRISMA reporting.</description>
        </item>
      </channel>
    </rss>`;

  const sampleArticleHtml = `<html><head>
    <meta name="citation_title" content="Verified Article" />
    <meta name="citation_online_date" content="2026-12-01" />
  </head><body><section class="abstract">We systematically searched MEDLINE and Embase following PRISMA guidelines.</section></body></html>`;

  const fetcher = new PatternMockFetcher([
    { match: 'jamanetwork.com/rss/site_3/', response: { status: 200, contentType: 'text/xml', body: sampleRss('JAMA Systematic Review', 'https://jamanetwork.com/journals/jama/fullarticle/101', '10.1001/jama.2026.101') } },
    { match: 'thelancet.com/rssfeed/lancet_online.xml', response: { status: 200, contentType: 'text/xml', body: sampleRss('Lancet Meta-Analysis', 'https://www.thelancet.com/journals/lancet/article/102', '10.1016/S0140-6736(26)00102-1') } },
    { match: 'acpjournals.org/action/showFeed', response: { status: 200, contentType: 'text/xml', body: sampleRss('Annals Systematic Review', 'https://www.acpjournals.org/doi/10.7326/M26-0103', '10.7326/M26-0103') } },
    { match: 'thelancet.com/rssfeed/eclinm_online.xml', response: { status: 200, contentType: 'text/xml', body: sampleRss('eClinicalMedicine Scoping Review', 'https://www.thelancet.com/journals/eclinm/article/104', '10.1016/j.eclinm.2026.104') } },
    { match: /fullarticle|article\/|acpjournals\.org\/doi\//, response: { status: 200, contentType: 'text/html', body: sampleArticleHtml } },
  ]);

  const cases: Array<[string, any, SourceRecord]> = [
    ['JAMA', new JamaAdapter(), makeSource({ slug: 'jama', journalName: 'JAMA', adapterType: 'jama' })],
    ['The Lancet', new LancetAdapter(), makeSource({ slug: 'lancet', journalName: 'The Lancet', adapterType: 'lancet' })],
    ['Annals', new AnnalsAdapter(), makeSource({ slug: 'annals', journalName: 'Annals of Internal Medicine', adapterType: 'annals' })],
    ['eClinicalMedicine', new EClinicalMedicineAdapter(), makeSource({ slug: 'eclinicalmedicine', journalName: 'eClinicalMedicine', adapterType: 'eclinicalmedicine' })],
  ];

  for (const [label, adapter, source] of cases) {
    const out = await adapter.scan({
      source,
      fetcher,
      fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
      maxConcurrency: 2,
      enableSupplementaryLookup: false,
    });
    assert.equal(out.items.length, 1, `${label} regression failed: expected 1 item`);
    assert.equal(out.effectiveMonitoringStatus, EffectiveMonitoringStatus.WORKING_THROUGH_RSS);
    assert.equal(out.items[0].dateVerification.normalizedDate, '2026-12-01');
    assert.equal(out.items[0].dateVerification.verificationStatus, DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE);
  }
});
