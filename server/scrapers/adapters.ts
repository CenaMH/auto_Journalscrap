import * as cheerio from 'cheerio';
import { DateTime } from 'luxon';
import { TEHRAN_TZ } from '../monitoring/cycleManager';
import { normalizeCanonicalUrl, normalizeDoi } from '../extraction/metadata';
import {
  AdapterScanOutput,
  ChannelCheckLogEntry,
  DiscoveredListingItem,
  HttpFetchOptions,
  HttpFetcher,
  JournalAdapter,
  JournalAdapterScanParams,
  SourceAccessError,
  fetchAndVerifyIndividualArticle,
  isCloudflareBlockedResponse,
  parseRssOrAtomFeed,
  runWithConcurrency,
} from './base';
import {
  discoverBmjRssFromDirectoryAndOpml,
} from './fallbacks';
import {
  ApiConnectorResult,
  fetchCrossrefIncremental,
  fetchEuropePmcIncremental,
  fetchPubMedIncremental,
  fetchSpringerNatureIncremental,
  mergeMultiSourceItems,
} from './apiConnectors';
import {
  ApiProviderId,
  JOURNAL_STRATEGIES,
  JournalDiscoveryStrategy,
} from './journalStrategies';
import {
  AccessChannelStatus,
  ChannelDiagnosticEntry,
  DateVerificationStatus,
  EffectiveMonitoringStatus,
  RetrievalMethod,
  SourceRecord,
} from '../../shared/types';

function extractHtmlListings(
  html: string,
  listingUrl: string,
  selectors: {
    itemContainer?: string;
    linkSelector: string;
    subtitleSelector?: string;
    dateSelector?: string;
    hrefPattern?: RegExp;
  },
  maxItems = 25,
  discoverySource = 'Direct Publisher HTML'
): DiscoveredListingItem[] {
  const $ = cheerio.load(html);
  const items: DiscoveredListingItem[] = [];
  const seen = new Set<string>();

  const addCandidate = (
    titleRaw: string,
    href: string | undefined,
    subtitleRaw?: string | null,
    dateRaw?: string | null
  ) => {
    if (!href || items.length >= maxItems) return;
    const title = titleRaw.replace(/\s+/g, ' ').trim();
    if (title.length < 12) return;
    const articleUrl = normalizeCanonicalUrl(href, listingUrl);
    if (selectors.hrefPattern && !selectors.hrefPattern.test(articleUrl)) return;
    if (seen.has(articleUrl)) return;
    seen.add(articleUrl);

    const doiHint = normalizeDoi(articleUrl.match(/(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/)?.[1] ?? null);

    items.push({
      title,
      subtitle: subtitleRaw ? subtitleRaw.replace(/\s+/g, ' ').trim() || null : null,
      articleUrl,
      originalPublisherUrl: articleUrl,
      sourceListingUrl: listingUrl,
      sourceRecordUrl: listingUrl,
      listingDateText: dateRaw ? dateRaw.replace(/\s+/g, ' ').trim() || null : null,
      doiHint,
      sourceType: 'DIRECT_HTML',
      contributingSources: [
        {
          providerName: discoverySource,
          sourceType: 'DIRECT_HTML',
          channelUrl: listingUrl,
          externalId: doiHint || articleUrl,
          apiIndexedAt: null,
          rssEntryTimestamp: null,
          titleObserved: title,
          doiObserved: doiHint,
          pubDateObserved: null,
        },
      ],
      discoverySource,
      retrievalMethod: RetrievalMethod.DIRECT_HTML,
    });
  };

  if (selectors.itemContainer) {
    $(selectors.itemContainer).each((_, el) => {
      const $el = $(el);
      const $link = $el.find(selectors.linkSelector).first();
      const href = $link.attr('href');
      const title = $link.text();
      const subtitle = selectors.subtitleSelector ? $el.find(selectors.subtitleSelector).first().text() : null;
      const dateText = selectors.dateSelector ? $el.find(selectors.dateSelector).first().text() : null;
      addCandidate(title, href, subtitle, dateText);
    });
  }

  if (items.length === 0) {
    $(selectors.linkSelector).each((_, el) => {
      const $link = $(el);
      addCandidate($link.text(), $link.attr('href'));
    });
  }

  return items;
}

async function resolveDiscoveredItems(params: {
  discovered: DiscoveredListingItem[];
  source: SourceRecord;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxConcurrency: number;
  maxArticlesPerScan: number;
  enableSupplementaryLookup: boolean;
}) {
  const sliced = params.discovered.slice(0, params.maxArticlesPerScan);
  return runWithConcurrency(sliced, params.maxConcurrency, (item) =>
    fetchAndVerifyIndividualArticle({
      item,
      journalName: params.source.journalName,
      fetcher: params.fetcher,
      fetchOptions: params.fetchOptions,
      enableSupplementaryLookup: params.enableSupplementaryLookup,
    })
  );
}

function buildScanOutput(params: {
  items: Awaited<ReturnType<typeof resolveDiscoveredItems>>;
  listingUrlUsed: string;
  activeRetrievalMethod: RetrievalMethod;
  directAccessStatus: AccessChannelStatus;
  fallbackAccessStatus: AccessChannelStatus;
  primaryApiStatus: AccessChannelStatus;
  rssStatus: AccessChannelStatus;
  lastApiCheck: string | null;
  lastRssCheck: string | null;
  effectiveMonitoringStatus: EffectiveMonitoringStatus;
  channelDiagnostics: ChannelDiagnosticEntry[];
  channelChecks?: ChannelCheckLogEntry[];
  warnings?: string[];
}): AdapterScanOutput {
  const publisherDateVerifiable = params.items.some(
    (item) =>
      item.dateVerification.verificationStatus === DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE ||
      item.dateVerification.verificationStatus === DateVerificationStatus.VERIFIED_ISSUE_DATE_ONLY
  );

  // If direct listing wasn't attempted, infer directAccessStatus honestly from publisher article-page verification
  let directStatus = params.directAccessStatus;
  if (directStatus === AccessChannelStatus.NOT_ATTEMPTED && params.items.length > 0) {
    if (params.items.some((i) => i.dateVerification.verificationStatus === DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE)) {
      directStatus = AccessChannelStatus.BLOCKED;
    } else if (publisherDateVerifiable) {
      directStatus = AccessChannelStatus.WORKING;
    }
  }

  return {
    items: params.items,
    listingUrlUsed: params.listingUrlUsed,
    retrievalMethod: params.activeRetrievalMethod,
    activeRetrievalMethod: params.activeRetrievalMethod,
    directAccessStatus: directStatus,
    fallbackAccessStatus: params.fallbackAccessStatus,
    primaryApiStatus: params.primaryApiStatus,
    rssStatus: params.rssStatus,
    lastApiCheck: params.lastApiCheck,
    lastRssCheck: params.lastRssCheck,
    effectiveMonitoringStatus: params.effectiveMonitoringStatus,
    publisherDateVerifiable,
    channelDiagnostics: params.channelDiagnostics,
    channelChecks: params.channelChecks,
    warnings: params.warnings || [],
  };
}

function throwBlockedOrUnavailable(
  summaryMessage: string,
  directAccessStatus: AccessChannelStatus,
  channelDiagnostics: ChannelDiagnosticEntry[]
): never {
  const anyBlocked =
    directAccessStatus === AccessChannelStatus.BLOCKED ||
    channelDiagnostics.some((d) => d.status === AccessChannelStatus.BLOCKED);
  const primaryDetail =
    channelDiagnostics.find((d) => d.status === AccessChannelStatus.BLOCKED)?.detail ||
    channelDiagnostics[0]?.detail;
  const fullMessage = primaryDetail ? `${summaryMessage} (${primaryDetail})` : summaryMessage;
  throw new SourceAccessError(fullMessage, {
    directAccessStatus,
    fallbackAccessStatus: AccessChannelStatus.UNAVAILABLE,
    effectiveMonitoringStatus: anyBlocked
      ? EffectiveMonitoringStatus.CLOUDFLARE_BLOCKED
      : EffectiveMonitoringStatus.TEMPORARILY_UNAVAILABLE,
    channelDiagnostics,
  });
}

interface DirectHtmlFallbackConfig {
  candidateUrls: (source: SourceRecord, nowUtc?: Date) => string[];
  selectors: {
    itemContainer?: string;
    linkSelector: string;
    subtitleSelector?: string;
    dateSelector?: string;
    hrefPattern?: RegExp;
  };
  label: string;
}

async function runSingleApiProvider(
  providerId: ApiProviderId,
  strategy: JournalDiscoveryStrategy,
  params: JournalAdapterScanParams,
  effectiveLookbackDays: number
): Promise<ApiConnectorResult> {
  const {
    source,
    fetcher,
    fetchOptions,
    maxArticlesPerScan = 15,
    springerNatureApiKey,
    ncbiApiKey,
    ncbiToolName,
    ncbiEmail,
    crossrefMailto,
    exactDateRange,
    isReconciliation = false,
    referenceUtc = new Date(),
    db,
  } = params;

  switch (providerId) {
    case 'springer_nature':
      return fetchSpringerNatureIncremental({
        sourceSlug: source.slug,
        issn: strategy.issns[0],
        journalMatchNames: strategy.journalMatchNames,
        apiKey: springerNatureApiKey,
        fetcher,
        fetchOptions,
        maxItems: maxArticlesPerScan,
        lookbackDays: effectiveLookbackDays,
        exactDateRange,
        referenceUtc,
        db,
      });

    case 'pubmed': {
      const pubmedQuery =
        typeof source.configJson.pubmedQuery === 'string' && source.configJson.pubmedQuery.trim()
          ? source.configJson.pubmedQuery
          : strategy.pubmedQuery;
      return fetchPubMedIncremental({
        sourceSlug: source.slug,
        pubmedQuery,
        expectedIssns: strategy.issns,
        journalMatchNames: strategy.journalMatchNames,
        ncbiApiKey,
        ncbiToolName,
        ncbiEmail,
        fetcher,
        fetchOptions,
        maxItems: maxArticlesPerScan,
        lookbackDays: effectiveLookbackDays,
        exactDateRange,
        isReconciliation,
        referenceUtc,
        db,
      });
    }

    case 'crossref':
      return fetchCrossrefIncremental({
        sourceSlug: source.slug,
        issns: strategy.issns,
        journalMatchNames: strategy.journalMatchNames,
        fetcher,
        fetchOptions,
        maxItems: maxArticlesPerScan,
        lookbackDays: effectiveLookbackDays,
        exactDateRange,
        isReconciliation,
        crossrefMailto,
        referenceUtc,
        db,
      });

    case 'europe_pmc':
      return fetchEuropePmcIncremental({
        sourceSlug: source.slug,
        issns: strategy.issns,
        journalMatchNames: strategy.journalMatchNames,
        fetcher,
        fetchOptions,
        maxItems: maxArticlesPerScan,
        lookbackDays: effectiveLookbackDays,
        exactDateRange,
        isReconciliation,
        referenceUtc,
        db,
      });
  }
}

/**
 * Core API-First, RSS-Verified Orchestrator for all 9 medical journals:
 *   Stage 1 (Primary): Official Publisher API / PubMed E-utilities / Crossref REST API (+ Europe PMC secondary)
 *   Stage 2 (Secondary): Official RSS feeds for cross-verification AND RSS-only discovery recovery
 *   Stage 3 (Fallback): Direct HTML listing ONLY if both Stage 1 (APIs) and Stage 2 (RSS) yield 0 items
 *
 * Every discovered item is verified against its individual publisher article page strictly for
 * publisher-stated publication date & full metadata without ever substituting API/RSS dates.
 */
async function runApiFirstRssVerifiedScan(
  strategy: JournalDiscoveryStrategy,
  params: JournalAdapterScanParams,
  directHtmlFallback: DirectHtmlFallbackConfig
): Promise<AdapterScanOutput> {
  const {
    source,
    fetcher,
    fetchOptions,
    maxConcurrency,
    maxArticlesPerScan = 15,
    enableSupplementaryLookup = true,
    apiLookbackDays = 7,
    exactDateRange,
    isReconciliation = false,
    referenceUtc = new Date(),
  } = params;

  const nowIso = DateTime.fromJSDate(referenceUtc, { zone: 'utc' }).toISO() || referenceUtc.toISOString();
  const effectiveLookbackDays = Math.max(7, apiLookbackDays, strategy.minLookbackDays);

  const diagnostics: ChannelDiagnosticEntry[] = [];
  const channelChecks: ChannelCheckLogEntry[] = [];
  const warnings: string[] = [];

  // =========================================================================
  // STAGE 1: PRIMARY API DISCOVERY (API-First)
  // =========================================================================
  const apiLists: DiscoveredListingItem[][] = [];
  const workingApiProviders: ApiProviderId[] = [];
  let firstApiEndpoint: string | null = null;
  const lastApiCheck = nowIso;

  for (const apiId of strategy.primaryApis) {
    const res = await runSingleApiProvider(apiId, strategy, params, effectiveLookbackDays);
    diagnostics.push(res.diagnostic);
    channelChecks.push({
      channelCategory: 'API',
      providerName: res.provider,
      status: res.status,
      itemsFound: res.items.length,
      matchedItems: 0,
      errorMessage: res.errorMessage,
      details: { rateLimited: res.rateLimited, fromCache: res.fromCache, endpoint: res.endpointUsed },
    });

    if (res.items.length > 0) {
      apiLists.push(res.items);
      workingApiProviders.push(apiId);
      if (!firstApiEndpoint && res.endpointUsed) firstApiEndpoint = res.endpointUsed;
    }
  }

  // Secondary APIs (e.g., Europe PMC) run when primary APIs produced 0 items, during reconciliation, or during exact-date extraction
  const shouldRunSecondaryApis = apiLists.length === 0 || isReconciliation || Boolean(exactDateRange);
  if (shouldRunSecondaryApis) {
    for (const apiId of strategy.secondaryApis) {
      const res = await runSingleApiProvider(apiId, strategy, params, effectiveLookbackDays);
      diagnostics.push(res.diagnostic);
      channelChecks.push({
        channelCategory: 'API',
        providerName: res.provider,
        status: res.status,
        itemsFound: res.items.length,
        matchedItems: 0,
        errorMessage: res.errorMessage,
        details: { rateLimited: res.rateLimited, fromCache: res.fromCache, endpoint: res.endpointUsed },
      });

      if (res.items.length > 0) {
        apiLists.push(res.items);
        workingApiProviders.push(apiId);
        if (!firstApiEndpoint && res.endpointUsed) firstApiEndpoint = res.endpointUsed;
      }
    }
  }

  const primaryApiStatus =
    workingApiProviders.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE;

  // =========================================================================
  // STAGE 2: SECONDARY RSS CROSS-VERIFICATION & RECOVERY
  // =========================================================================
  const rssLists: DiscoveredListingItem[][] = [];
  let rssUrlUsed: string | null = null;
  let rssStatus: AccessChannelStatus = AccessChannelStatus.NOT_ATTEMPTED;
  let lastRssCheck: string | null = null;

  // Skip RSS for historical exact-date extractions older than 14 days (RSS only contains recent releases)
  const skipRssForHistoricalDate = (() => {
    if (!exactDateRange) return false;
    const toDt = DateTime.fromISO(exactDateRange.toDate, { zone: 'utc' });
    const refDt = DateTime.fromJSDate(referenceUtc, { zone: 'utc' });
    return toDt.isValid && refDt.isValid && refDt.diff(toDt, 'days').days > 14;
  })();

  if (!skipRssForHistoricalDate) {
    if (strategy.useOpmlAutodiscovery) {
      lastRssCheck = nowIso;
      const directoryUrls = Array.isArray(source.configJson.directoryUrls)
        ? (source.configJson.directoryUrls as string[])
        : strategy.opmlDirectoryUrls || [];
      const opmlUrls = Array.isArray(source.configJson.opmlUrls)
        ? (source.configJson.opmlUrls as string[])
        : strategy.opmlUrls || [];
      const targetFeedTitle =
        typeof source.configJson.targetFeedTitle === 'string' && source.configJson.targetFeedTitle.trim()
          ? source.configJson.targetFeedTitle
          : strategy.opmlTargetFeedTitle || 'Latest Research';

      const bmjRss = await discoverBmjRssFromDirectoryAndOpml({
        directoryUrls,
        opmlUrls,
        targetFeedTitle,
        fetcher,
        fetchOptions,
        maxItems: maxArticlesPerScan,
      });
      diagnostics.push(bmjRss.diagnostic);
      rssStatus = bmjRss.diagnostic.status;
      channelChecks.push({
        channelCategory: 'RSS',
        providerName: bmjRss.diagnostic.channel,
        status: bmjRss.diagnostic.status,
        itemsFound: bmjRss.items.length,
        matchedItems: 0,
        errorMessage: bmjRss.items.length > 0 ? null : bmjRss.diagnostic.detail,
        details: { feedUrl: bmjRss.feedUrl },
      });
      if (bmjRss.items.length > 0) {
        rssLists.push(bmjRss.items);
        rssUrlUsed = bmjRss.feedUrl;
      }
    } else {
      const configuredRssUrls = Array.isArray(source.configJson.rssUrls)
        ? (source.configJson.rssUrls as string[])
        : Array.isArray(source.configJson.secondaryUrls) && source.slug === 'bmc_medicine'
          ? (source.configJson.secondaryUrls as string[])
          : strategy.rssUrls;

      if (configuredRssUrls.length > 0) {
        lastRssCheck = nowIso;
        let anyRssWorking = false;
        let anyRssBlocked = false;

        for (const rssUrl of configuredRssUrls) {
          const rssLabel = `${strategy.journalName.replace(/\s*—.*$/, '').replace(/\s*\(CDSR\)/, '')} Official RSS`;
          try {
            const res = await fetcher.fetchText(rssUrl, fetchOptions);
            if (!res.blockedReason && res.status === 200 && /<(?:rss|feed|rdf:RDF)\b/i.test(res.body)) {
              const parsed = parseRssOrAtomFeed(res.body, res.finalUrl, maxArticlesPerScan, rssLabel);
              const st = parsed.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE;
              diagnostics.push({
                channel: 'Official RSS',
                status: st,
                url: res.finalUrl,
                itemCount: parsed.length,
                detail: `Retrieved ${parsed.length} items via ${rssLabel}.`,
              });
              channelChecks.push({
                channelCategory: 'RSS',
                providerName: rssLabel,
                status: st,
                itemsFound: parsed.length,
                matchedItems: 0,
                errorMessage: parsed.length > 0 ? null : 'RSS feed returned 0 items',
                details: { feedUrl: res.finalUrl },
              });
              if (parsed.length > 0) {
                anyRssWorking = true;
                rssLists.push(parsed);
                if (!rssUrlUsed) rssUrlUsed = res.finalUrl;
              }
            } else {
              const isBlocked =
                res.isCloudflareBlock || isCloudflareBlockedResponse(res.status, res.body) || res.status === 403;
              if (isBlocked) anyRssBlocked = true;
              const st = isBlocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
              diagnostics.push({
                channel: 'Official RSS',
                status: st,
                url: rssUrl,
                detail: res.blockedReason || `HTTP ${res.status}`,
              });
              channelChecks.push({
                channelCategory: 'RSS',
                providerName: rssLabel,
                status: st,
                itemsFound: 0,
                matchedItems: 0,
                errorMessage: res.blockedReason || `HTTP ${res.status}`,
                details: { feedUrl: rssUrl },
              });
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            diagnostics.push({
              channel: 'Official RSS',
              status: AccessChannelStatus.UNAVAILABLE,
              url: rssUrl,
              detail: msg,
            });
            channelChecks.push({
              channelCategory: 'RSS',
              providerName: rssLabel,
              status: AccessChannelStatus.UNAVAILABLE,
              itemsFound: 0,
              matchedItems: 0,
              errorMessage: msg,
              details: { feedUrl: rssUrl },
            });
          }
        }

        rssStatus = anyRssWorking
          ? AccessChannelStatus.WORKING
          : anyRssBlocked
            ? AccessChannelStatus.BLOCKED
            : AccessChannelStatus.UNAVAILABLE;
      }
    }
  }

  // Merge ALL API items and ALL RSS items first so newer Crossref/Europe PMC/RSS records
  // are never crowded out by older PubMed entries before cross-source deduplication & date sorting.
  const mergeLimit = Math.max(maxArticlesPerScan * 4, 100);
  const apiMerged = mergeMultiSourceItems(apiLists, mergeLimit, nowIso);
  const rssMerged = mergeMultiSourceItems(rssLists, mergeLimit, nowIso);
  const combinedResult = mergeMultiSourceItems(
    [apiMerged.items, rssMerged.items],
    mergeLimit,
    nowIso
  );

  // Record cross-channel match count on RSS check entry
  if (combinedResult.matchedCount > 0) {
    const rssCheck = channelChecks.find((c) => c.channelCategory === 'RSS' && c.status === AccessChannelStatus.WORKING);
    if (rssCheck) {
      rssCheck.matchedItems = combinedResult.matchedCount;
    }
  }

  const getCandidateSortKey = (it: DiscoveredListingItem): string => {
    const dates = [it.pubmedPubDate, it.crossrefPubDate, it.rssPubDate]
      .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}/.test(d)))
      .map((d) => d.slice(0, 10));
    const bestDate = dates.length > 0 ? dates.sort()[0] : (it.apiIndexedAt || it.rssEntryTimestamp || '').slice(0, 10);
    const bestTs = it.apiIndexedAt || it.rssEntryTimestamp || '';
    return `${bestDate || '0000-00-00'}|${bestTs}`;
  };

  let itemsToResolve = [...combinedResult.items].sort((a, b) =>
    getCandidateSortKey(b).localeCompare(getCandidateSortKey(a))
  );
  if (exactDateRange && itemsToResolve.length > 0) {
    itemsToResolve = itemsToResolve.filter((it) => {
      const dates = [it.pubmedPubDate, it.crossrefPubDate, it.rssPubDate].filter(
        (d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d))
      );
      if (dates.length === 0) return true;
      return dates.some((d) => d >= exactDateRange.fromDate && d <= exactDateRange.toDate);
    });
  }
  itemsToResolve = itemsToResolve.slice(0, maxArticlesPerScan);

  if (itemsToResolve.length > 0) {
    const resolveFetchOptions = exactDateRange
      ? {
          ...fetchOptions,
          timeoutMs: Math.min(fetchOptions.timeoutMs || 6000, 4500),
          retries: 0,
        }
      : fetchOptions;
    const resolvedItems = await resolveDiscoveredItems({
      discovered: itemsToResolve,
      source,
      fetcher,
      fetchOptions: resolveFetchOptions,
      maxConcurrency: exactDateRange ? Math.max(maxConcurrency, 6) : maxConcurrency,
      maxArticlesPerScan,
      enableSupplementaryLookup,
    });

    const hasApi = apiMerged.items.length > 0;
    const hasRss = rssMerged.items.length > 0;

    let activeRetrievalMethod: RetrievalMethod;
    let effectiveStatus: EffectiveMonitoringStatus;

    if (hasApi && hasRss) {
      activeRetrievalMethod = RetrievalMethod.HYBRID_FALLBACK;
      effectiveStatus = EffectiveMonitoringStatus.WORKING_THROUGH_FALLBACK;
    } else if (hasApi) {
      if (workingApiProviders.length >= 2) {
        activeRetrievalMethod = RetrievalMethod.HYBRID_FALLBACK;
        effectiveStatus = EffectiveMonitoringStatus.WORKING_THROUGH_API;
      } else {
        const onlyApi = workingApiProviders[0];
        if (onlyApi === 'springer_nature') {
          activeRetrievalMethod = RetrievalMethod.PUBLISHER_API;
          effectiveStatus = EffectiveMonitoringStatus.WORKING_THROUGH_API;
        } else if (onlyApi === 'pubmed') {
          activeRetrievalMethod = RetrievalMethod.PUBMED_EUTILITIES;
          effectiveStatus = EffectiveMonitoringStatus.WORKING_THROUGH_PUBMED;
        } else if (onlyApi === 'crossref') {
          activeRetrievalMethod = RetrievalMethod.CROSSREF_API;
          effectiveStatus = EffectiveMonitoringStatus.WORKING_THROUGH_CROSSREF;
        } else {
          activeRetrievalMethod = RetrievalMethod.EUROPE_PMC_API;
          effectiveStatus = EffectiveMonitoringStatus.WORKING_THROUGH_EUROPE_PMC;
        }
      }
    } else {
      activeRetrievalMethod = RetrievalMethod.OFFICIAL_RSS;
      effectiveStatus = EffectiveMonitoringStatus.WORKING_THROUGH_RSS;
    }

    return buildScanOutput({
      items: resolvedItems,
      listingUrlUsed: (hasApi ? firstApiEndpoint : rssUrlUsed) || rssUrlUsed || source.websiteUrl,
      activeRetrievalMethod,
      directAccessStatus: AccessChannelStatus.NOT_ATTEMPTED,
      fallbackAccessStatus: AccessChannelStatus.WORKING,
      primaryApiStatus,
      rssStatus,
      lastApiCheck,
      lastRssCheck,
      effectiveMonitoringStatus: effectiveStatus,
      channelDiagnostics: diagnostics,
      channelChecks,
      warnings,
    });
  }

  if (exactDateRange) {
    // For exact-date historical extraction, 0 articles published on that specific date is normal (not an error)
    return buildScanOutput({
      items: [],
      listingUrlUsed: firstApiEndpoint || source.websiteUrl,
      activeRetrievalMethod: RetrievalMethod.CROSSREF_API,
      directAccessStatus: AccessChannelStatus.NOT_ATTEMPTED,
      fallbackAccessStatus: AccessChannelStatus.WORKING,
      primaryApiStatus: AccessChannelStatus.WORKING,
      rssStatus,
      lastApiCheck,
      lastRssCheck,
      effectiveMonitoringStatus: EffectiveMonitoringStatus.WORKING_THROUGH_API,
      channelDiagnostics: diagnostics,
      channelChecks,
      warnings,
    });
  }

  // =========================================================================
  // STAGE 3: DIRECT HTML FALLBACK (ONLY when both APIs and RSS yielded 0 items)
  // =========================================================================
  let directAccessStatus = AccessChannelStatus.UNAVAILABLE;
  const candidateUrls = directHtmlFallback.candidateUrls(source, referenceUtc);
  const directDiscovered: DiscoveredListingItem[] = [];
  const seenDirect = new Set<string>();
  let usedDirectUrl = candidateUrls[0] || source.websiteUrl;

  for (const url of candidateUrls) {
    try {
      const res = await fetcher.fetchText(url, fetchOptions);
      if (res.isCloudflareBlock || isCloudflareBlockedResponse(res.status, res.body) || res.status === 403) {
        directAccessStatus = AccessChannelStatus.BLOCKED;
        diagnostics.push({
          channel: 'Direct HTML Fallback',
          status: AccessChannelStatus.BLOCKED,
          url,
          detail: res.blockedReason || `HTTP ${res.status}`,
        });
        break;
      }
      if (res.blockedReason || res.status >= 400) {
        warnings.push(`${url}: ${res.blockedReason || `HTTP ${res.status}`}`);
        continue;
      }
      usedDirectUrl = res.finalUrl;
      const found = extractHtmlListings(
        res.body,
        res.finalUrl,
        directHtmlFallback.selectors,
        maxArticlesPerScan,
        directHtmlFallback.label
      );
      for (const item of found) {
        if (!seenDirect.has(item.articleUrl)) {
          seenDirect.add(item.articleUrl);
          directDiscovered.push(item);
        }
      }
      if (directDiscovered.length > 0) break;
    } catch (err) {
      warnings.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (directDiscovered.length > 0) {
    directAccessStatus = AccessChannelStatus.WORKING;
    diagnostics.push({
      channel: 'Direct HTML Fallback',
      status: AccessChannelStatus.WORKING,
      url: usedDirectUrl,
      itemCount: directDiscovered.length,
      detail: `Recovered ${directDiscovered.length} items via direct HTML fallback.`,
    });
    const items = await resolveDiscoveredItems({
      discovered: directDiscovered,
      source,
      fetcher,
      fetchOptions,
      maxConcurrency,
      maxArticlesPerScan,
      enableSupplementaryLookup,
    });
    return buildScanOutput({
      items,
      listingUrlUsed: usedDirectUrl,
      activeRetrievalMethod: RetrievalMethod.DIRECT_HTML,
      directAccessStatus,
      fallbackAccessStatus: AccessChannelStatus.UNAVAILABLE,
      primaryApiStatus,
      rssStatus,
      lastApiCheck,
      lastRssCheck,
      effectiveMonitoringStatus: EffectiveMonitoringStatus.WORKING,
      channelDiagnostics: diagnostics,
      channelChecks,
      warnings,
    });
  }

  if (!diagnostics.some((d) => d.channel === 'Direct HTML Fallback')) {
    diagnostics.push({
      channel: 'Direct HTML Fallback',
      status: directAccessStatus,
      url: candidateUrls[0] || source.websiteUrl,
      detail: warnings[0] || 'Direct HTML fallback unavailable.',
    });
  }

  throwBlockedOrUnavailable(
    `دسترسی به ${source.journalName} از طریق API، RSS و صفحه مستقیم میسر نشد.`,
    directAccessStatus,
    diagnostics
  );
}

// ============================================================================
// 9 Journal Adapters (API-First, RSS-Verified)
// ============================================================================

export class CochraneAdapter implements JournalAdapter {
  readonly adapterType = 'cochrane';

  buildDynamicTocUrls(nowUtc?: Date): string[] {
    const tehran = (nowUtc ? DateTime.fromJSDate(nowUtc, { zone: 'utc' }) : DateTime.utc()).setZone(TEHRAN_TZ);
    const prev = tehran.minus({ months: 1 });
    return [
      `https://www.cochranelibrary.com/cdsr/table-of-contents/${tehran.year}/${tehran.month}`,
      `https://www.cochranelibrary.com/cdsr/table-of-contents/${prev.year}/${prev.month}`,
      'https://www.cochranelibrary.com/cdsr/table-of-contents',
    ];
  }

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.cochrane, params, {
      candidateUrls: (source, nowUtc) =>
        source.websiteUrl && /table-of-contents\/\d{4}\/\d{1,2}/.test(source.websiteUrl)
          ? [source.websiteUrl, ...this.buildDynamicTocUrls(nowUtc)]
          : this.buildDynamicTocUrls(nowUtc),
      selectors: {
        itemContainer: '#reviews .search-results-item, .search-results-item, article',
        linkSelector: 'h3.result-title a, a[href*="/cdsr/doi/"]',
        dateSelector: '.search-result-date, time',
        hrefPattern: /\/cdsr\/doi\/10\.1002\//i,
      },
      label: 'Cochrane Direct HTML',
    });
  }
}

export class BmjAdapter implements JournalAdapter {
  readonly adapterType = 'bmj';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.bmj, params, {
      candidateUrls: (source) => [source.websiteUrl || 'https://www.bmj.com/research/research'],
      selectors: {
        itemContainer: 'article, .highwire-cite, .bmj-article-teaser, .card',
        linkSelector: 'a.highwire-cite-linked-title, h2 a, h3 a, a[href*="/content/"]',
        subtitleSelector: '.highwire-cite-subtitle, .subtitle',
        dateSelector: '.highwire-cite-metadata-date, time',
        hrefPattern: /bmj\.com\/content\/\d+/i,
      },
      label: 'BMJ Direct HTML',
    });
  }
}

export class JamaAdapter implements JournalAdapter {
  readonly adapterType = 'jama';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.jama, params, {
      candidateUrls: (source) => [source.websiteUrl || 'https://jamanetwork.com/journals/jama/newonline'],
      selectors: {
        itemContainer: 'article, .article--info, .article-item',
        linkSelector: 'h3.article--title a, h2 a, a[href*="/journals/jama/"]',
        subtitleSelector: '.article--subtitle',
        dateSelector: '.article--date, time',
        hrefPattern: /jamanetwork\.com\/journals\/jama\/(?:fullarticle|article-abstract)\//i,
      },
      label: 'JAMA Direct HTML',
    });
  }
}

export class LancetAdapter implements JournalAdapter {
  readonly adapterType = 'lancet';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.lancet, params, {
      candidateUrls: (source) => [source.websiteUrl || 'https://www.thelancet.com/journals/lancet/onlinefirst'],
      selectors: {
        itemContainer: 'li.articleCitation, article, .toc__item',
        linkSelector: 'h4.title a, h3 a, a[href*="/article/"]',
        dateSelector: '.published-online, time',
        hrefPattern: /thelancet\.com\/journals\/lancet\/article\//i,
      },
      label: 'The Lancet Direct HTML',
    });
  }
}

export class AnnalsAdapter implements JournalAdapter {
  readonly adapterType = 'annals';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.annals, params, {
      candidateUrls: (source) => [source.websiteUrl || 'https://www.acpjournals.org/latest/aim'],
      selectors: {
        itemContainer: '.issue-item, article',
        linkSelector: 'h4.issue-item__title a, h3 a, a[href*="/doi/"]',
        dateSelector: '.epub-section__date, time',
        hrefPattern: /acpjournals\.org\/doi\//i,
      },
      label: 'Annals Direct HTML',
    });
  }
}

export class JamaNetworkOpenAdapter implements JournalAdapter {
  readonly adapterType = 'jama_network_open';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.jama_network_open, params, {
      candidateUrls: (source) => [
        source.websiteUrl || 'https://jamanetwork.com/journals/jamanetworkopen/currentissue',
        ...(Array.isArray(source.configJson.secondaryUrls)
          ? (source.configJson.secondaryUrls as string[])
          : ['https://jamanetwork.com/journals/jamanetworkopen/newonline']),
      ],
      selectors: {
        itemContainer: 'article, .article--info, .article-item',
        linkSelector: 'h3.article--title a, h2 a, a[href*="/journals/jamanetworkopen/"]',
        subtitleSelector: '.article--subtitle',
        dateSelector: '.article--date, time',
        hrefPattern: /jamanetwork\.com\/journals\/jamanetworkopen\/(?:fullarticle|article-abstract)\//i,
      },
      label: 'JAMA Network Open Direct HTML',
    });
  }
}

export class EClinicalMedicineAdapter implements JournalAdapter {
  readonly adapterType = 'eclinicalmedicine';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.eclinicalmedicine, params, {
      candidateUrls: (source) => [source.websiteUrl || 'https://www.thelancet.com/journals/eclinm/onlinefirst'],
      selectors: {
        itemContainer: 'li.articleCitation, article, .toc__item',
        linkSelector: 'h4.title a, h3 a, a[href*="/article/"]',
        dateSelector: '.published-online, time',
        hrefPattern: /thelancet\.com\/journals\/eclinm\/article\//i,
      },
      label: 'eClinicalMedicine Direct HTML',
    });
  }
}

export class CmajAdapter implements JournalAdapter {
  readonly adapterType = 'cmaj';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.cmaj, params, {
      candidateUrls: (source) => [
        source.websiteUrl || 'https://www.cmaj.ca/content/current',
        typeof source.configJson.fallbackIssueUrl === 'string'
          ? source.configJson.fallbackIssueUrl
          : 'https://www.cmaj.ca/content/198/39',
      ],
      selectors: {
        itemContainer: '.highwire-cite, article, .issue-toc-section li',
        linkSelector: 'a.highwire-cite-linked-title, h3 a, a[href*="/content/"]',
        subtitleSelector: '.highwire-cite-subtitle',
        dateSelector: '.highwire-cite-metadata-date, time',
        hrefPattern: /cmaj\.ca\/content\/\d+\/\d+\//i,
      },
      label: 'CMAJ Direct HTML',
    });
  }
}

export class BmcMedicineAdapter implements JournalAdapter {
  readonly adapterType = 'bmc_medicine';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    return runApiFirstRssVerifiedScan(JOURNAL_STRATEGIES.bmc_medicine, params, {
      candidateUrls: (source) => [source.websiteUrl || 'https://link.springer.com/journal/12916/articles'],
      selectors: {
        itemContainer: 'article.c-card, li.app-article-list-row__item, article',
        linkSelector: 'h3.c-card__title a, h3 a, a[href*="/article/10."]',
        dateSelector: 'time, [data-test="published-on"]',
        hrefPattern: /\/article\/10\.1186\//i,
      },
      label: 'BMC Medicine Direct HTML',
    });
  }
}

/**
 * Custom Source Adapter: Supports unlimited user-added journals via PubMed/Crossref/Europe PMC API (when ISSN or PubMed query is provided), RSS feeds, and Direct HTML fallback.
 */
export class ConfigurableSourceAdapter implements JournalAdapter {
  readonly adapterType = 'configurable';

  async scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput> {
    const {
      source,
      fetcher,
      fetchOptions,
      maxConcurrency,
      maxArticlesPerScan = 15,
      enableSupplementaryLookup = true,
      referenceUtc = new Date(),
    } = params;

    const nowIso = DateTime.fromJSDate(referenceUtc, { zone: 'utc' }).toISO() || referenceUtc.toISOString();
    const rssUrl = typeof source.configJson.rssUrl === 'string' ? source.configJson.rssUrl.trim() : '';
    const issn = typeof source.configJson.issn === 'string' ? source.configJson.issn.trim() : '';
    const pubmedQueryRaw =
      typeof source.configJson.pubmedQuery === 'string' ? source.configJson.pubmedQuery.trim() : '';
    const linkSelector =
      typeof source.configJson.articleLinkSelector === 'string' && source.configJson.articleLinkSelector.trim()
        ? source.configJson.articleLinkSelector.trim()
        : 'article a[href], h2 a[href], h3 a[href]';

    // If ISSN or PubMed query is configured, run full API-First + RSS + Direct HTML pipeline
    if (issn || pubmedQueryRaw) {
      const issns = issn ? [issn] : [];
      const primaryApis: ApiProviderId[] = [];
      if (pubmedQueryRaw || issn) primaryApis.push('pubmed');
      if (issn) primaryApis.push('crossref');

      const effectivePubmedQuery =
        pubmedQueryRaw || (issn ? `${issn}[ISSN]` : `"${source.journalName.replace(/"/g, '')}"[Journal]`);

      const customStrategy: JournalDiscoveryStrategy = {
        slug: source.slug,
        journalName: source.journalName,
        issns,
        doiPrefixes: [],
        journalMatchNames: [source.journalName],
        pubmedQuery: effectivePubmedQuery,
        primaryApis: primaryApis.length > 0 ? primaryApis : ['crossref'],
        secondaryApis: issns.length > 0 ? ['europe_pmc'] : [],
        rssUrls: rssUrl ? [rssUrl] : [],
        minLookbackDays: 7,
        notes: 'Custom user-added journal source',
      };

      return runApiFirstRssVerifiedScan(customStrategy, params, {
        candidateUrls: (src) => (src.websiteUrl ? [src.websiteUrl.trim()] : []),
        selectors: {
          itemContainer: 'article, li, .article, .entry',
          linkSelector,
          dateSelector: 'time',
        },
        label: `${source.journalName} Direct HTML`,
      });
    }

    const candidateList = [rssUrl, source.websiteUrl.trim()].filter(Boolean);
    if (candidateList.length === 0) {
      throw new Error('نشانی وب‌سایت، فید RSS یا ISSN برای منبع دلخواه وارد نشده است.');
    }

    let lastRes: Awaited<ReturnType<HttpFetcher['fetchText']>> | null = null;
    let lastErrorStatus: AccessChannelStatus = AccessChannelStatus.UNAVAILABLE;
    let lastErrorDetail = '';
    let discovered: DiscoveredListingItem[] = [];
    let method = RetrievalMethod.DIRECT_HTML;
    let effective = EffectiveMonitoringStatus.WORKING;
    let usedUrl = candidateList[0];

    for (const targetUrl of candidateList) {
      try {
        const res = await fetcher.fetchText(targetUrl, fetchOptions);
        if (res.blockedReason || res.status >= 400) {
          const blocked =
            res.isCloudflareBlock || isCloudflareBlockedResponse(res.status, res.body) || res.status === 403;
          lastErrorStatus = blocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE;
          lastErrorDetail = res.blockedReason || `HTTP ${res.status} در ${targetUrl}`;
          continue;
        }
        lastRes = res;
        usedUrl = res.finalUrl;

        if (/<(?:rss|feed|rdf:RDF)\b/i.test(res.body)) {
          discovered = parseRssOrAtomFeed(res.body, res.finalUrl, maxArticlesPerScan, `${source.journalName} RSS`);
          method = RetrievalMethod.OFFICIAL_RSS;
          effective = EffectiveMonitoringStatus.WORKING_THROUGH_RSS;
        } else {
          discovered = extractHtmlListings(
            res.body,
            res.finalUrl,
            {
              itemContainer: 'article, li, .article, .entry',
              linkSelector,
              dateSelector: 'time',
            },
            maxArticlesPerScan,
            `${source.journalName} Direct HTML`
          );
          method = RetrievalMethod.DIRECT_HTML;
          effective = EffectiveMonitoringStatus.WORKING;
        }

        if (discovered.length > 0) break;
      } catch (err) {
        lastErrorStatus = AccessChannelStatus.UNAVAILABLE;
        lastErrorDetail = err instanceof Error ? err.message : String(err);
      }
    }

    if (!lastRes) {
      throwBlockedOrUnavailable(
        lastErrorDetail || `عدم دسترسی به ${candidateList[0]}`,
        lastErrorStatus,
        [
          {
            channel: rssUrl ? 'Configured RSS' : 'Configured URL',
            status: lastErrorStatus,
            url: candidateList[0],
            detail: lastErrorDetail,
          },
        ]
      );
    }

    const items = await resolveDiscoveredItems({
      discovered,
      source,
      fetcher,
      fetchOptions,
      maxConcurrency,
      maxArticlesPerScan,
      enableSupplementaryLookup,
    });

    return buildScanOutput({
      items,
      listingUrlUsed: usedUrl,
      activeRetrievalMethod: method,
      directAccessStatus:
        method === RetrievalMethod.DIRECT_HTML ? AccessChannelStatus.WORKING : AccessChannelStatus.NOT_ATTEMPTED,
      fallbackAccessStatus:
        method === RetrievalMethod.OFFICIAL_RSS ? AccessChannelStatus.WORKING : AccessChannelStatus.NOT_ATTEMPTED,
      primaryApiStatus: AccessChannelStatus.NOT_CONFIGURED,
      rssStatus: method === RetrievalMethod.OFFICIAL_RSS ? AccessChannelStatus.WORKING : AccessChannelStatus.NOT_CONFIGURED,
      lastApiCheck: null,
      lastRssCheck: method === RetrievalMethod.OFFICIAL_RSS ? nowIso : null,
      effectiveMonitoringStatus: effective,
      channelDiagnostics: [
        {
          channel: method === RetrievalMethod.OFFICIAL_RSS ? 'Configured RSS' : 'Configured HTML',
          status: AccessChannelStatus.WORKING,
          url: usedUrl,
          itemCount: discovered.length,
          detail: `Retrieved ${discovered.length} items from configured source.`,
        },
      ],
    });
  }
}

const ADAPTER_REGISTRY: Record<string, JournalAdapter> = {
  cochrane: new CochraneAdapter(),
  bmj: new BmjAdapter(),
  jama: new JamaAdapter(),
  lancet: new LancetAdapter(),
  annals: new AnnalsAdapter(),
  jama_network_open: new JamaNetworkOpenAdapter(),
  eclinicalmedicine: new EClinicalMedicineAdapter(),
  cmaj: new CmajAdapter(),
  bmc_medicine: new BmcMedicineAdapter(),
  configurable: new ConfigurableSourceAdapter(),
};

export function getJournalAdapter(adapterType: string): JournalAdapter {
  return ADAPTER_REGISTRY[adapterType] || ADAPTER_REGISTRY.configurable;
}
