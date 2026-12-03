import { DateTime } from 'luxon';
import type { DatabaseSync } from 'node:sqlite';
import {
  AccessChannelStatus,
  HealthCheckConditionMode,
  SourceChannelProbeResult,
  SourceHealthCheckItem,
  SourceHealthCheckReport,
  SourceRecord,
} from '../../shared/types';
import {
  HttpFetchOptions,
  HttpFetcher,
  isCloudflareBlockedResponse,
  parseRssOrAtomFeed,
  runWithConcurrency,
} from './base';
import { discoverBmjRssFromDirectoryAndOpml } from './fallbacks';
import { getJournalStrategy } from './journalStrategies';

export const VALID_HEALTH_CHECK_MODES: readonly HealthCheckConditionMode[] = [
  'standard',
  'strict_fresh',
  'api_only',
  'rss_only',
  'direct_publisher',
];

export interface RunSourceHealthCheckParams {
  sources: SourceRecord[];
  mode: HealthCheckConditionMode;
  onlyEnabled?: boolean;
  pollIntervalMinutes: number;
  timeoutMs: number;
  retries: number;
  maxConcurrency: number;
  fetcher: HttpFetcher;
  springerNatureApiKey?: string | null;
  ncbiApiKey?: string | null;
  ncbiToolName?: string;
  ncbiEmail?: string | null;
  crossrefMailto?: string | null;
  allowLocalInTests?: boolean;
  db?: DatabaseSync;
}

function getLatestStoredArticleUrl(db: DatabaseSync | undefined, sourceId: number): string | null {
  if (!db) return null;
  try {
    const row = db
      .prepare(
        `SELECT COALESCE(a.original_publisher_url, ao.individual_article_url) AS url
         FROM article_observations ao
         JOIN articles a ON a.id = ao.article_id
         WHERE ao.source_id = ?
           AND COALESCE(a.original_publisher_url, ao.individual_article_url) LIKE 'http%'
         ORDER BY ao.id DESC LIMIT 1`
      )
      .get(sourceId) as { url: string } | undefined;
    return row?.url || null;
  } catch {
    return null;
  }
}

async function timedFetch(
  fetcher: HttpFetcher,
  url: string,
  fetchOptions: HttpFetchOptions
): Promise<{
  ok: boolean;
  status: number | null;
  body: string;
  finalUrl: string;
  blocked: boolean;
  latencyMs: number;
  error: string | null;
}> {
  const start = Date.now();
  try {
    const res = await fetcher.fetchText(url, fetchOptions);
    const latencyMs = Date.now() - start;
    const blocked =
      Boolean(res.isCloudflareBlock) ||
      isCloudflareBlockedResponse(res.status, res.body) ||
      res.status === 403 ||
      res.status === 429;
    return {
      ok: !res.blockedReason && res.status >= 200 && res.status < 300,
      status: res.status,
      body: res.body || '',
      finalUrl: res.finalUrl || url,
      blocked,
      latencyMs,
      error: res.blockedReason || (res.status >= 400 ? `HTTP ${res.status}` : null),
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : String(err);
    const blocked = /cloudflare|403|429|challenge/i.test(msg);
    return {
      ok: false,
      status: null,
      body: '',
      finalUrl: url,
      blocked,
      latencyMs,
      error: msg,
    };
  }
}

function resolveSourceChannelsConfig(source: SourceRecord) {
  const strategy = getJournalStrategy(source.slug);
  const cfgIssn = typeof source.configJson.issn === 'string' ? source.configJson.issn.trim() : '';
  const cfgPubmed =
    typeof source.configJson.pubmedQuery === 'string' ? source.configJson.pubmedQuery.trim() : '';
  const cfgRssUrl = typeof source.configJson.rssUrl === 'string' ? source.configJson.rssUrl.trim() : '';
  const cfgRssUrls = Array.isArray(source.configJson.rssUrls)
    ? (source.configJson.rssUrls as unknown[])
        .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
        .map((u) => u.trim())
    : [];

  const issns = strategy?.issns.length
    ? strategy.issns
    : cfgIssn
      ? [cfgIssn]
      : [];

  const pubmedQuery =
    cfgPubmed ||
    strategy?.pubmedQuery ||
    (issns[0]
      ? `"${issns[0]}"[ISSN]`
      : source.isCustomSource && source.journalName
        ? `"${source.journalName.replace(/"/g, '')}"[Journal]`
        : '');

  const rssUrls =
    cfgRssUrls.length > 0
      ? cfgRssUrls
      : cfgRssUrl
        ? [cfgRssUrl]
        : strategy?.rssUrls || [];

  return {
    strategy,
    issns,
    pubmedQuery,
    rssUrls,
    useOpml: Boolean(strategy?.useOpmlAutodiscovery),
    opmlDirectoryUrls: Array.isArray(source.configJson.directoryUrls)
      ? (source.configJson.directoryUrls as string[])
      : strategy?.opmlDirectoryUrls || [],
    opmlUrls: Array.isArray(source.configJson.opmlUrls)
      ? (source.configJson.opmlUrls as string[])
      : strategy?.opmlUrls || [],
    targetFeedTitle:
      typeof source.configJson.targetFeedTitle === 'string' && source.configJson.targetFeedTitle.trim()
        ? source.configJson.targetFeedTitle
        : strategy?.opmlTargetFeedTitle || 'Latest Research',
  };
}

function deriveOverallStatus(channels: SourceChannelProbeResult[]): {
  overallStatus: SourceHealthCheckItem['overallStatus'];
  recommendedChannel: string;
  avgLatencyMs: number | null;
} {
  const probed = channels.filter(
    (c) =>
      c.status !== AccessChannelStatus.NOT_CONFIGURED &&
      c.status !== AccessChannelStatus.NOT_ATTEMPTED
  );
  const working = probed.filter((c) => c.status === AccessChannelStatus.WORKING);
  const blocked = probed.filter((c) => c.status === AccessChannelStatus.BLOCKED);

  const latencySamples = probed.filter((c) => c.latencyMs > 0).map((c) => c.latencyMs);
  const avgLatencyMs =
    latencySamples.length > 0
      ? Math.round(latencySamples.reduce((a, b) => a + b, 0) / latencySamples.length)
      : null;

  let overallStatus: SourceHealthCheckItem['overallStatus'] = 'UNAVAILABLE';
  if (probed.length === 0) {
    overallStatus = 'UNAVAILABLE';
  } else if (working.length === probed.length) {
    overallStatus = 'OPEN';
  } else if (working.length > 0) {
    overallStatus = 'PARTIAL';
  } else if (blocked.length > 0) {
    overallStatus = 'BLOCKED';
  } else {
    overallStatus = 'UNAVAILABLE';
  }

  const hasWorkingApi = working.some((c) => c.category === 'API');
  const hasWorkingRss = working.some((c) => c.category === 'RSS');
  const hasWorkingHtml = working.some((c) => c.category === 'DIRECT_HTML');

  const workingCats: string[] = [];
  if (hasWorkingApi) workingCats.push('API');
  if (hasWorkingRss) workingCats.push('RSS');
  if (hasWorkingHtml) workingCats.push('Direct HTML');

  let recommendedChannel = 'خارج از دسترس';
  if (workingCats.length > 0) {
    recommendedChannel = workingCats.join(' + ');
  } else if (blocked.length > 0) {
    recommendedChannel = 'مسدودشده (403 / Cloudflare)';
  }

  return { overallStatus, recommendedChannel, avgLatencyMs };
}

export async function probeSingleSourceHealth(
  source: SourceRecord,
  params: Omit<RunSourceHealthCheckParams, 'sources' | 'onlyEnabled' | 'maxConcurrency' | 'pollIntervalMinutes'> & {
    effectiveTimeoutMs: number;
    effectiveRetries: number;
  }
): Promise<SourceHealthCheckItem> {
  const {
    mode,
    effectiveTimeoutMs,
    effectiveRetries,
    fetcher,
    springerNatureApiKey,
    ncbiApiKey,
    ncbiToolName,
    ncbiEmail,
    crossrefMailto,
    allowLocalInTests,
    db,
  } = params;

  const fetchOptions: HttpFetchOptions = {
    timeoutMs: effectiveTimeoutMs,
    retries: effectiveRetries,
    allowLocalInTests,
  };

  const cfg = resolveSourceChannelsConfig(source);
  const channels: SourceChannelProbeResult[] = [];

  const checkApi = mode === 'standard' || mode === 'strict_fresh' || mode === 'api_only';
  const checkRss = mode === 'standard' || mode === 'strict_fresh' || mode === 'rss_only';
  const checkHtml = mode === 'standard' || mode === 'strict_fresh' || mode === 'direct_publisher';

  // 1. API Probes (PubMed, Crossref, Europe PMC, OpenAlex, Springer Nature)
  if (checkApi) {
    // PubMed
    if (cfg.pubmedQuery) {
      const url = new URL('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi');
      url.searchParams.set('db', 'pubmed');
      url.searchParams.set('term', cfg.pubmedQuery);
      url.searchParams.set('retmax', '3');
      url.searchParams.set('sort', 'pub_date');
      url.searchParams.set('retmode', 'json');
      if (ncbiToolName) url.searchParams.set('tool', ncbiToolName);
      if (ncbiEmail) url.searchParams.set('email', ncbiEmail);
      if (ncbiApiKey) url.searchParams.set('api_key', ncbiApiKey);
      if (mode === 'strict_fresh') url.searchParams.set('_cb', String(Date.now()));

      const res = await timedFetch(fetcher, url.toString(), fetchOptions);
      let itemCount: number | null = null;
      let status = res.blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
      let detail = res.error || `HTTP ${res.status ?? 'ERR'}`;
      if (res.ok) {
        try {
          const parsed = JSON.parse(res.body) as { esearchresult?: { idlist?: string[] } };
          itemCount = Array.isArray(parsed.esearchresult?.idlist)
            ? parsed.esearchresult!.idlist!.length
            : 0;
          status = AccessChannelStatus.WORKING;
          detail = `HTTP 200 • ${res.latencyMs}ms • ${itemCount} items`;
        } catch {
          status = AccessChannelStatus.UNAVAILABLE;
          detail = 'پاسخ JSON نامعتبر از PubMed';
        }
      }
      channels.push({
        category: 'API',
        name: 'PubMed E-utilities',
        url: url.toString(),
        status,
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        itemCount,
        detail,
      });
    }

    // ISSN-based APIs: Crossref, Europe PMC, OpenAlex, Springer Nature
    const primaryIssn = cfg.issns[0] || '';
    if (primaryIssn) {
      // Crossref
      const crUrl = new URL(`https://api.crossref.org/journals/${encodeURIComponent(primaryIssn)}/works`);
      crUrl.searchParams.set('rows', '3');
      crUrl.searchParams.set('sort', 'published');
      crUrl.searchParams.set('order', 'desc');
      if (crossrefMailto) crUrl.searchParams.set('mailto', crossrefMailto);

      const crRes = await timedFetch(fetcher, crUrl.toString(), fetchOptions);
      let crCount: number | null = null;
      let crStatus = crRes.blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
      let crDetail = crRes.error || `HTTP ${crRes.status ?? 'ERR'}`;
      if (crRes.ok) {
        try {
          const parsed = JSON.parse(crRes.body) as { message?: { items?: unknown[] } };
          crCount = Array.isArray(parsed.message?.items) ? parsed.message!.items!.length : 0;
          crStatus = AccessChannelStatus.WORKING;
          crDetail = `HTTP 200 • ${crRes.latencyMs}ms • ${crCount} items`;
        } catch {
          crDetail = 'پاسخ JSON نامعتبر از Crossref';
        }
      }
      channels.push({
        category: 'API',
        name: 'Crossref REST API',
        url: crUrl.toString(),
        status: crStatus,
        httpStatus: crRes.status,
        latencyMs: crRes.latencyMs,
        itemCount: crCount,
        detail: crDetail,
      });

      // Europe PMC
      const epmcUrl = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
      epmcUrl.searchParams.set('query', `ISSN:${primaryIssn}`);
      epmcUrl.searchParams.set('resultType', 'lite');
      epmcUrl.searchParams.set('pageSize', '3');
      epmcUrl.searchParams.set('format', 'json');

      const epmcRes = await timedFetch(fetcher, epmcUrl.toString(), fetchOptions);
      let epmcCount: number | null = null;
      let epmcStatus = epmcRes.blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
      let epmcDetail = epmcRes.error || `HTTP ${epmcRes.status ?? 'ERR'}`;
      if (epmcRes.ok) {
        try {
          const parsed = JSON.parse(epmcRes.body) as { resultList?: { result?: unknown[] } };
          epmcCount = Array.isArray(parsed.resultList?.result) ? parsed.resultList!.result!.length : 0;
          epmcStatus = AccessChannelStatus.WORKING;
          epmcDetail = `HTTP 200 • ${epmcRes.latencyMs}ms • ${epmcCount} items`;
        } catch {
          epmcDetail = 'پاسخ JSON نامعتبر از Europe PMC';
        }
      }
      channels.push({
        category: 'API',
        name: 'Europe PMC API',
        url: epmcUrl.toString(),
        status: epmcStatus,
        httpStatus: epmcRes.status,
        latencyMs: epmcRes.latencyMs,
        itemCount: epmcCount,
        detail: epmcDetail,
      });

      // OpenAlex
      const oaUrl = new URL('https://api.openalex.org/works');
      oaUrl.searchParams.set('filter', `primary_location.source.issn:${primaryIssn}`);
      oaUrl.searchParams.set('per-page', '3');
      oaUrl.searchParams.set('sort', 'publication_date:desc');
      if (crossrefMailto) oaUrl.searchParams.set('mailto', crossrefMailto);

      const oaRes = await timedFetch(fetcher, oaUrl.toString(), fetchOptions);
      let oaCount: number | null = null;
      let oaStatus = oaRes.blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
      let oaDetail = oaRes.error || `HTTP ${oaRes.status ?? 'ERR'}`;
      if (oaRes.ok) {
        try {
          const parsed = JSON.parse(oaRes.body) as { results?: unknown[] };
          oaCount = Array.isArray(parsed.results) ? parsed.results!.length : 0;
          oaStatus = AccessChannelStatus.WORKING;
          oaDetail = `HTTP 200 • ${oaRes.latencyMs}ms • ${oaCount} items`;
        } catch {
          oaDetail = 'پاسخ JSON نامعتبر از OpenAlex';
        }
      }
      channels.push({
        category: 'API',
        name: 'OpenAlex API',
        url: oaUrl.toString(),
        status: oaStatus,
        httpStatus: oaRes.status,
        latencyMs: oaRes.latencyMs,
        itemCount: oaCount,
        detail: oaDetail,
      });

      // Springer Nature Meta API (specifically relevant for BMC Medicine)
      if (source.slug === 'bmc_medicine' || cfg.strategy?.primaryApis.includes('springer_nature')) {
        if (!springerNatureApiKey) {
          channels.push({
            category: 'API',
            name: 'Springer Nature Meta API',
            url: null,
            status: AccessChannelStatus.NOT_CONFIGURED,
            httpStatus: null,
            latencyMs: 0,
            itemCount: null,
            detail: 'کلید SPRINGER_NATURE_API_KEY تنظیم نشده است',
          });
        } else {
          const snUrl = new URL('https://api.springernature.com/meta/v2/json');
          snUrl.searchParams.set('q', `issn:${primaryIssn}`);
          snUrl.searchParams.set('p', '3');
          snUrl.searchParams.set('api_key', springerNatureApiKey);
          const snRes = await timedFetch(fetcher, snUrl.toString(), fetchOptions);
          let snCount: number | null = null;
          let snStatus = snRes.blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
          let snDetail = snRes.error || `HTTP ${snRes.status ?? 'ERR'}`;
          if (snRes.ok) {
            try {
              const parsed = JSON.parse(snRes.body) as { records?: unknown[] };
              snCount = Array.isArray(parsed.records) ? parsed.records!.length : 0;
              snStatus = AccessChannelStatus.WORKING;
              snDetail = `HTTP 200 • ${snRes.latencyMs}ms • ${snCount} items`;
            } catch {
              snDetail = 'پاسخ JSON نامعتبر از Springer Nature';
            }
          }
          channels.push({
            category: 'API',
            name: 'Springer Nature Meta API',
            url: 'https://api.springernature.com/meta/v2/json',
            status: snStatus,
            httpStatus: snRes.status,
            latencyMs: snRes.latencyMs,
            itemCount: snCount,
            detail: snDetail,
          });
        }
      }
    } else if (!cfg.pubmedQuery) {
      channels.push({
        category: 'API',
        name: 'Bibliographic APIs',
        url: null,
        status: AccessChannelStatus.NOT_CONFIGURED,
        httpStatus: null,
        latencyMs: 0,
        itemCount: null,
        detail: 'ISSN یا کوئری PubMed برای این منبع ثبت نشده است',
      });
    }
  }

  // 2. RSS / OPML Probes
  if (checkRss) {
    if (cfg.useOpml) {
      const start = Date.now();
      try {
        const bmjRss = await discoverBmjRssFromDirectoryAndOpml({
          directoryUrls: cfg.opmlDirectoryUrls,
          opmlUrls: cfg.opmlUrls,
          targetFeedTitle: cfg.targetFeedTitle,
          fetcher,
          fetchOptions,
          maxItems: 5,
        });
        const latencyMs = Date.now() - start;
        channels.push({
          category: 'RSS',
          name: bmjRss.diagnostic.channel || 'Official RSS (OPML)',
          url: bmjRss.feedUrl || cfg.opmlUrls[0] || null,
          status: bmjRss.diagnostic.status,
          httpStatus: bmjRss.diagnostic.status === AccessChannelStatus.WORKING ? 200 : null,
          latencyMs,
          itemCount: bmjRss.items.length,
          detail: `${bmjRss.diagnostic.detail} (${latencyMs}ms)`,
        });
      } catch (err) {
        const latencyMs = Date.now() - start;
        const msg = err instanceof Error ? err.message : String(err);
        channels.push({
          category: 'RSS',
          name: 'Official RSS (OPML)',
          url: cfg.opmlUrls[0] || null,
          status: /403|cloudflare/i.test(msg) ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE,
          httpStatus: null,
          latencyMs,
          itemCount: null,
          detail: msg,
        });
      }
    } else if (cfg.rssUrls.length > 0) {
      for (const rssUrl of cfg.rssUrls) {
        const probeUrl =
          mode === 'strict_fresh'
            ? `${rssUrl}${rssUrl.includes('?') ? '&' : '?'}_cb=${Date.now()}`
            : rssUrl;
        const res = await timedFetch(fetcher, probeUrl, fetchOptions);
        let status = res.blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
        let itemCount: number | null = null;
        let detail = res.error || `HTTP ${res.status ?? 'ERR'}`;
        if (res.ok && /<(?:rss|feed|rdf:RDF)\b/i.test(res.body)) {
          const parsed = parseRssOrAtomFeed(res.body, res.finalUrl, 5, 'Official RSS');
          itemCount = parsed.length;
          status = parsed.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE;
          detail = `HTTP 200 • ${res.latencyMs}ms • ${parsed.length} items`;
        } else if (res.ok) {
          detail = `HTTP 200 ولی خروجی معتبر RSS/Atom نبود`;
        }
        channels.push({
          category: 'RSS',
          name: cfg.rssUrls.length > 1 ? `Official RSS (${new URL(rssUrl).pathname.split('/').pop() || 'feed'})` : 'Official RSS',
          url: rssUrl,
          status,
          httpStatus: res.status,
          latencyMs: res.latencyMs,
          itemCount,
          detail,
        });
      }
    } else {
      channels.push({
        category: 'RSS',
        name: 'Official RSS',
        url: null,
        status: AccessChannelStatus.NOT_CONFIGURED,
        httpStatus: null,
        latencyMs: 0,
        itemCount: null,
        detail: 'آدرس RSS برای این منبع تنظیم نشده است',
      });
    }
  }

  // 3. Direct Publisher HTML Probes
  if (checkHtml) {
    if (source.websiteUrl && /^https?:\/\//i.test(source.websiteUrl)) {
      const targetUrl =
        mode === 'strict_fresh'
          ? `${source.websiteUrl}${source.websiteUrl.includes('?') ? '&' : '?'}_cb=${Date.now()}`
          : source.websiteUrl;
      const htmlRes = await timedFetch(fetcher, targetUrl, fetchOptions);
      let status = htmlRes.blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
      let detail = htmlRes.error || `HTTP ${htmlRes.status ?? 'ERR'}`;
      if (htmlRes.ok && /<html|<body|<article/i.test(htmlRes.body)) {
        status = AccessChannelStatus.WORKING;
        detail = `HTTP 200 • ${htmlRes.latencyMs}ms • صفحه مجله باز است`;
      } else if (htmlRes.blocked) {
        detail = `مسدودشده (HTTP ${htmlRes.status ?? 403} / Cloudflare)`;
      }
      channels.push({
        category: 'DIRECT_HTML',
        name: 'Publisher Listing Page',
        url: source.websiteUrl,
        status,
        httpStatus: htmlRes.status,
        latencyMs: htmlRes.latencyMs,
        itemCount: null,
        detail,
      });

      // In 'direct_publisher' mode, also probe one known article page to check date/abstract accessibility
      if (mode === 'direct_publisher') {
        const sampleArticleUrl = getLatestStoredArticleUrl(db, source.id);
        if (sampleArticleUrl) {
          const artRes = await timedFetch(fetcher, sampleArticleUrl, fetchOptions);
          let artStatus = artRes.blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
          let artDetail = artRes.error || `HTTP ${artRes.status ?? 'ERR'}`;
          if (artRes.ok && /<html|<body/i.test(artRes.body)) {
            artStatus = AccessChannelStatus.WORKING;
            artDetail = `HTTP 200 • ${artRes.latencyMs}ms • صفحه مقاله قابل خواندن است`;
          } else if (artRes.blocked) {
            artDetail = `صفحه مقاله مسدود است (HTTP ${artRes.status ?? 403})`;
          }
          channels.push({
            category: 'DIRECT_HTML',
            name: 'Sample Article Page',
            url: sampleArticleUrl,
            status: artStatus,
            httpStatus: artRes.status,
            latencyMs: artRes.latencyMs,
            itemCount: null,
            detail: artDetail,
          });
        }
      }
    } else {
      channels.push({
        category: 'DIRECT_HTML',
        name: 'Publisher Listing Page',
        url: null,
        status: AccessChannelStatus.NOT_CONFIGURED,
        httpStatus: null,
        latencyMs: 0,
        itemCount: null,
        detail: 'نشانی وب‌سایت ناشر ثبت نشده است',
      });
    }
  }

  const derived = deriveOverallStatus(channels);

  // Sync live channel diagnostics & timestamps back to SQLite for full/fresh checks
  if (db && (mode === 'standard' || mode === 'strict_fresh')) {
    try {
      const checkedAt = DateTime.utc().toISO() || new Date().toISOString();
      const apiProbes = channels.filter(
        (c) => c.category === 'API' && c.status !== AccessChannelStatus.NOT_CONFIGURED
      );
      const rssProbes = channels.filter(
        (c) => c.category === 'RSS' && c.status !== AccessChannelStatus.NOT_CONFIGURED
      );
      const htmlProbes = channels.filter(
        (c) => c.category === 'DIRECT_HTML' && c.status !== AccessChannelStatus.NOT_CONFIGURED
      );

      const nextPrimaryApiStatus =
        apiProbes.length > 0
          ? apiProbes.some((c) => c.status === AccessChannelStatus.WORKING)
            ? AccessChannelStatus.WORKING
            : apiProbes.some((c) => c.status === AccessChannelStatus.BLOCKED)
              ? AccessChannelStatus.BLOCKED
              : AccessChannelStatus.UNAVAILABLE
          : source.primaryApiStatus;

      const nextRssStatus =
        rssProbes.length > 0
          ? rssProbes.some((c) => c.status === AccessChannelStatus.WORKING)
            ? AccessChannelStatus.WORKING
            : rssProbes.some((c) => c.status === AccessChannelStatus.BLOCKED)
              ? AccessChannelStatus.BLOCKED
              : AccessChannelStatus.UNAVAILABLE
          : source.rssStatus;

      const nextDirectStatus =
        htmlProbes.length > 0
          ? htmlProbes.some((c) => c.status === AccessChannelStatus.WORKING)
            ? AccessChannelStatus.WORKING
            : htmlProbes.some((c) => c.status === AccessChannelStatus.BLOCKED)
              ? AccessChannelStatus.BLOCKED
              : AccessChannelStatus.UNAVAILABLE
          : source.directAccessStatus;

      db.prepare(`
        UPDATE sources
        SET primary_api_status = ?,
            rss_status = ?,
            direct_access_status = ?,
            last_api_check = CASE WHEN ? THEN ? ELSE last_api_check END,
            last_rss_check = CASE WHEN ? THEN ? ELSE last_rss_check END,
            updated_at = ?
        WHERE id = ?
      `).run(
        nextPrimaryApiStatus,
        nextRssStatus,
        nextDirectStatus,
        apiProbes.length > 0 ? 1 : 0,
        checkedAt,
        rssProbes.length > 0 ? 1 : 0,
        checkedAt,
        checkedAt,
        source.id
      );
    } catch {
      // Non-fatal in isolated tests without full schema
    }
  }

  return {
    sourceId: source.id,
    slug: source.slug,
    journalName: source.journalName,
    enabled: source.enabled,
    isCustomSource: source.isCustomSource,
    overallStatus: derived.overallStatus,
    recommendedChannel: derived.recommendedChannel,
    avgLatencyMs: derived.avgLatencyMs,
    channels,
  };
}

export async function runSourceHealthChecks(
  params: RunSourceHealthCheckParams
): Promise<SourceHealthCheckReport> {
  const onlyEnabled = params.onlyEnabled ?? true;
  const targets = onlyEnabled ? params.sources.filter((s) => s.enabled) : params.sources;

  const effectiveTimeoutMs =
    params.mode === 'strict_fresh'
      ? Math.min(params.timeoutMs, 5500)
      : Math.min(params.timeoutMs, 10000);
  const effectiveRetries = params.mode === 'strict_fresh' ? 0 : Math.min(params.retries, 1);

  const results = await runWithConcurrency(
    targets,
    Math.max(1, Math.min(params.maxConcurrency || 4, 4)),
    (source) =>
      probeSingleSourceHealth(source, {
        ...params,
        effectiveTimeoutMs,
        effectiveRetries,
      })
  );

  const openSources = results.filter((r) => r.overallStatus === 'OPEN').length;
  const partialSources = results.filter((r) => r.overallStatus === 'PARTIAL').length;
  const blockedSources = results.filter((r) => r.overallStatus === 'BLOCKED').length;
  const unavailableSources = results.filter((r) => r.overallStatus === 'UNAVAILABLE').length;

  const apiOpenCount = results.filter((r) =>
    r.channels.some((c) => c.category === 'API' && c.status === AccessChannelStatus.WORKING)
  ).length;
  const rssOpenCount = results.filter((r) =>
    r.channels.some((c) => c.category === 'RSS' && c.status === AccessChannelStatus.WORKING)
  ).length;
  const directHtmlOpenCount = results.filter((r) =>
    r.channels.some((c) => c.category === 'DIRECT_HTML' && c.status === AccessChannelStatus.WORKING)
  ).length;

  const latencies = results
    .map((r) => r.avgLatencyMs)
    .filter((v): v is number => typeof v === 'number' && v > 0);
  const avgLatencyMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : null;

  return {
    checkedAt: DateTime.utc().toISO() || new Date().toISOString(),
    conditionMode: params.mode,
    onlyEnabled,
    timeoutMsUsed: effectiveTimeoutMs,
    retriesUsed: effectiveRetries,
    pollIntervalMinutes: params.pollIntervalMinutes,
    summary: {
      totalSources: results.length,
      openSources,
      partialSources,
      blockedSources,
      unavailableSources,
      apiOpenCount,
      rssOpenCount,
      directHtmlOpenCount,
      avgLatencyMs,
    },
    results,
  };
}
