import * as cheerio from 'cheerio';
import { DateTime } from 'luxon';
import type { DatabaseSync } from 'node:sqlite';
import {
  AccessChannelStatus,
  ChannelDiagnosticEntry,
  DateVerificationStatus,
  DiscoverySourceType,
  EffectiveMonitoringStatus,
  MetadataConflictDetail,
  PublisherDateVerification,
  RetrievalMethod,
  SourceRecord,
} from '../../shared/types';
import type { SourceProvenanceEntry } from '../services/verification';
import {
  extractArticleMetadataFromHtml,
  fetchSupplementaryMetadata,
  normalizeCanonicalUrl,
  normalizeDoi,
} from '../extraction/metadata';

export interface HttpResponseData {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  etag?: string | null;
  lastModified?: string | null;
  retryAfterSeconds?: number | null;
  notModified?: boolean;
  blockedReason?: string | null;
  isCloudflareBlock?: boolean;
}

export interface HttpFetchOptions {
  timeoutMs: number;
  retries: number;
  etag?: string | null;
  lastModified?: string | null;
  allowLocalInTests?: boolean;
}

export interface HttpFetcher {
  fetchText(url: string, options: HttpFetchOptions): Promise<HttpResponseData>;
}

export interface DiscoveredListingItem {
  title: string;
  subtitle?: string | null;
  articleUrl: string;
  originalPublisherUrl?: string | null;
  sourceListingUrl: string;
  sourceRecordUrl?: string | null;
  listingDateText?: string | null; // Stored ONLY in observation audit; NEVER used as publisher-verified date
  rssPubDate?: string | null; // Fallback reference date from RSS ONLY; NEVER publisher-page-verified
  pubmedPubDate?: string | null; // Fallback reference date from PubMed/EuropePMC ONLY
  crossrefPubDate?: string | null; // Fallback reference date from Crossref ONLY
  apiIndexedAt?: string | null; // Strictly API metadata indexing timestamp, NEVER article publication time
  rssEntryTimestamp?: string | null; // Strictly RSS feed entry timestamp, NEVER publisher-page-verified time
  apiProvider?: string | null;
  rssFeedUrl?: string | null;
  sourceType?: DiscoverySourceType;
  contributingSources?: SourceProvenanceEntry[];
  detectedConflicts?: MetadataConflictDetail[];
  feedGuid?: string | null;
  doiHint?: string | null;
  pmidHint?: string | null;
  pmcidHint?: string | null;
  authorsHint?: string[];
  abstractHint?: string | null;
  abstractSourceHint?: string | null;
  articleTypeHint?: string | null;
  discoverySource?: string | null;
  retrievalMethod?: RetrievalMethod | string | null;
}

export interface RetrievedArticlePayload {
  title: string;
  subtitle: string | null;
  journal: string;
  doi: string | null;
  pmid: string | null;
  pmcid: string | null;
  canonicalUrl: string;
  originalPublisherUrl: string | null;
  individualArticleUrl: string;
  sourceListingUrl: string;
  sourceRecordUrl: string | null;
  feedGuid: string | null;
  discoverySource: string | null;
  retrievalMethod: RetrievalMethod | string | null;
  apiProvider: string | null;
  rssFeedUrl: string | null;
  apiIndexedAt: string | null;
  rssEntryTimestamp: string | null;
  contributingSources: SourceProvenanceEntry[];
  detectedConflicts: MetadataConflictDetail[];
  authors: string[];
  abstract: string | null;
  abstractSource: string | null;
  abstractRetrievedAt: string | null;
  abstractRetrievalStatus: 'AVAILABLE' | 'UNAVAILABLE' | 'SUPPLEMENTARY_ONLY';
  abstractFailureReason: string | null;
  articleType: string | null;
  dateVerification: PublisherDateVerification;
  listingDateText: string | null;
  rssPubDate: string | null;
  pubmedPubDate: string | null;
  crossrefPubDate: string | null;
}

export interface ChannelCheckLogEntry {
  channelCategory: 'API' | 'RSS' | 'DIRECT_HTML';
  providerName: string;
  status: AccessChannelStatus;
  itemsFound: number;
  matchedItems: number;
  errorMessage: string | null;
  details?: Record<string, unknown>;
}

export interface AdapterScanOutput {
  items: RetrievedArticlePayload[];
  listingUrlUsed: string;
  retrievalMethod: string;
  activeRetrievalMethod: RetrievalMethod | string | null;
  directAccessStatus: AccessChannelStatus;
  fallbackAccessStatus: AccessChannelStatus;
  primaryApiStatus: AccessChannelStatus;
  rssStatus: AccessChannelStatus;
  lastApiCheck: string | null;
  lastRssCheck: string | null;
  effectiveMonitoringStatus: EffectiveMonitoringStatus;
  publisherDateVerifiable: boolean;
  channelDiagnostics: ChannelDiagnosticEntry[];
  channelChecks?: ChannelCheckLogEntry[];
  warnings: string[];
}

export class SourceAccessError extends Error {
  readonly directAccessStatus: AccessChannelStatus;
  readonly fallbackAccessStatus: AccessChannelStatus;
  readonly effectiveMonitoringStatus: EffectiveMonitoringStatus;
  readonly channelDiagnostics: ChannelDiagnosticEntry[];

  constructor(
    message: string,
    info: {
      directAccessStatus: AccessChannelStatus;
      fallbackAccessStatus: AccessChannelStatus;
      effectiveMonitoringStatus: EffectiveMonitoringStatus;
      channelDiagnostics: ChannelDiagnosticEntry[];
    }
  ) {
    super(message);
    this.name = 'SourceAccessError';
    this.directAccessStatus = info.directAccessStatus;
    this.fallbackAccessStatus = info.fallbackAccessStatus;
    this.effectiveMonitoringStatus = info.effectiveMonitoringStatus;
    this.channelDiagnostics = info.channelDiagnostics;
  }
}

const PRIVATE_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^::1$/,
  /^fc[0-9a-f]{2}:/i,
  /^fd[0-9a-f]{2}:/i,
  /^fe80:/i,
];

/**
 * Validates outbound URLs against SSRF (blocks non-HTTP(S) schemes and private/loopback/metadata hosts).
 */
export function validateOutboundUrl(rawUrl: string, allowLocalInTests = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`نشانی اینترنتی نامعتبر است: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`پروتکل غیرمجاز (${parsed.protocol})؛ تنها http و https مجاز است.`);
  }

  if (!allowLocalInTests) {
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname === 'metadata.google.internal' ||
      PRIVATE_IP_PATTERNS.some((rx) => rx.test(hostname))
    ) {
      throw new Error(`دسترسی به نشانی شبکه داخلی یا محلی مسدود است: ${hostname}`);
    }
  }

  return parsed;
}

export function isCloudflareBlockedResponse(status: number, body: string): boolean {
  if (
    (status === 401 || status === 403 || status === 503) &&
    /cloudflare|just a moment|attention required|cf-browser-verification|challenges\.cloudflare\.com/i.test(body)
  ) {
    return true;
  }
  if (
    status === 200 &&
    body.length < 15000 &&
    /<title[^>]*>\s*(?:Just a moment|Client Challenge|Attention Required|Access Denied|Robot or human)/i.test(body)
  ) {
    return true;
  }
  return false;
}

export function detectAccessBlock(status: number, body: string): string | null {
  if (status === 401 || status === 403) {
    if (/cloudflare|just a moment|attention required|cf-browser-verification|challenges\.cloudflare\.com/i.test(body)) {
      return `HTTP ${status} — محافظت ضدربات Cloudflare مانع استخراج خودکار شد (بدون دورزدن محدودیت ناشر).`;
    }
    return `HTTP ${status} — دسترسی توسط سرور ناشر محدود شده است.`;
  }
  if (status === 429) {
    return 'HTTP 429 — محدودیت نرخ درخواست (Rate Limit) توسط ناشر اعمال شد.';
  }
  if (status >= 500) {
    return `HTTP ${status} — خطای موقت سرور ناشر.`;
  }
  if (
    status === 200 &&
    body.length < 15000 &&
    /<title[^>]*>\s*(?:Just a moment|Client Challenge|Attention Required|Access Denied|Robot or human)/i.test(body)
  ) {
    return 'چالش جاوااسکریپت/ضدربات ناشر (Client Challenge / Cloudflare) مانع خواندن مستقیم صفحه شد.';
  }
  return null;
}

/**
 * Normalizes RFC 2822, ISO 8601, or loose "YYYY Mon DD" dates into YYYY-MM-DD (or YYYY-MM).
 * Used strictly for separate fallback metadata dates (rssPubDate, pubmedPubDate, crossrefPubDate).
 */
export function normalizeLooseDateToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoDirect = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoDirect) {
    return `${isoDirect[1]}-${isoDirect[2].padStart(2, '0')}-${isoDirect[3].padStart(2, '0')}`;
  }

  const dtIso = DateTime.fromISO(trimmed, { zone: 'utc' });
  if (dtIso.isValid) return dtIso.toFormat('yyyy-MM-dd');

  const dtRfc = DateTime.fromRFC2822(trimmed, { zone: 'utc' });
  if (dtRfc.isValid) return dtRfc.toFormat('yyyy-MM-dd');

  const dtHttp = DateTime.fromHTTP(trimmed, { zone: 'utc' });
  if (dtHttp.isValid) return dtHttp.toFormat('yyyy-MM-dd');

  const formats = ['yyyy MMM d', 'yyyy MMM dd', 'yyyy MMMM d', 'yyyy MMMM dd', 'yyyy MM dd', 'yyyy M d', 'dd MMM yyyy', 'd MMM yyyy'];
  for (const fmt of formats) {
    const dt = DateTime.fromFormat(trimmed, fmt, { zone: 'utc', locale: 'en' });
    if (dt.isValid) return dt.toFormat('yyyy-MM-dd');
  }

  const parsedJs = Date.parse(trimmed);
  if (!Number.isNaN(parsedJs)) {
    return DateTime.fromMillis(parsedJs, { zone: 'utc' }).toFormat('yyyy-MM-dd');
  }

  const yearMonth = trimmed.match(/^(\d{4})[-/\s]+(\d{1,2})$/);
  if (yearMonth) {
    return `${yearMonth[1]}-${yearMonth[2].padStart(2, '0')}`;
  }

  return null;
}

export class DefaultHttpFetcher implements HttpFetcher {
  async fetchText(url: string, options: HttpFetchOptions): Promise<HttpResponseData> {
    const parsed = validateOutboundUrl(url, options.allowLocalInTests);
    const maxAttempts = Math.max(1, options.retries + 1);
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const headers: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (compatible; SystematicReviewMonitor/1.0; +https://localhost/research-monitor)',
          Accept:
            'application/rss+xml, application/atom+xml, application/xml, text/xml, application/json, text/html;q=0.9, */*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        };
        if (options.etag) headers['If-None-Match'] = options.etag;
        if (options.lastModified) headers['If-Modified-Since'] = options.lastModified;

        const res = await fetch(parsed.toString(), {
          method: 'GET',
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(options.timeoutMs),
        });

        // Validate redirected destination against SSRF too
        if (res.url) {
          validateOutboundUrl(res.url, options.allowLocalInTests);
        }

        if (res.status === 304) {
          return {
            url: parsed.toString(),
            finalUrl: res.url || parsed.toString(),
            status: 304,
            contentType: res.headers.get('content-type') || '',
            body: '',
            etag: res.headers.get('etag'),
            lastModified: res.headers.get('last-modified'),
            notModified: true,
            blockedReason: null,
            isCloudflareBlock: false,
          };
        }

        const body = await res.text();
        const blockedReason = detectAccessBlock(res.status, body);
        const isCloudflareBlock = isCloudflareBlockedResponse(res.status, body);
        const retryAfterRaw = res.headers.get('retry-after');
        let retryAfterSeconds: number | null = null;
        if (retryAfterRaw) {
          const parsedSec = Number.parseInt(retryAfterRaw.trim(), 10);
          if (Number.isFinite(parsedSec) && parsedSec > 0) {
            retryAfterSeconds = parsedSec;
          } else {
            const parsedDate = Date.parse(retryAfterRaw);
            if (!Number.isNaN(parsedDate)) {
              retryAfterSeconds = Math.max(1, Math.ceil((parsedDate - Date.now()) / 1000));
            }
          }
        }

        // Retry only on transient 5xx errors (for 429, return immediately with retryAfterSeconds so caller records backoff)
        if (res.status >= 500 && attempt < maxAttempts) {
          await sleep(400 * Math.pow(2, attempt - 1));
          continue;
        }

        return {
          url: parsed.toString(),
          finalUrl: res.url || parsed.toString(),
          status: res.status,
          contentType: res.headers.get('content-type') || '',
          body,
          etag: res.headers.get('etag'),
          lastModified: res.headers.get('last-modified'),
          retryAfterSeconds,
          notModified: false,
          blockedReason,
          isCloudflareBlock,
        };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxAttempts) {
          await sleep(400 * Math.pow(2, attempt - 1));
        }
      }
    }

    throw lastError || new Error(`خطا در اتصال به ${url}`);
  }
}

export function normalizeLooseTimestampToIsoUtc(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasTime = /\d{1,2}:\d{2}/.test(trimmed);
  if (!hasTime) return null;

  const dtIso = DateTime.fromISO(trimmed, { setZone: true });
  if (dtIso.isValid) return dtIso.toUTC().toISO();

  const dtRfc = DateTime.fromRFC2822(trimmed, { setZone: true });
  if (dtRfc.isValid) return dtRfc.toUTC().toISO();

  const dtHttp = DateTime.fromHTTP(trimmed, { setZone: true });
  if (dtHttp.isValid) return dtHttp.toUTC().toISO();

  const parsedJs = Date.parse(trimmed);
  if (!Number.isNaN(parsedJs)) {
    return DateTime.fromMillis(parsedJs, { zone: 'utc' }).toISO();
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseRssOrAtomFeed(
  xml: string,
  feedUrl: string,
  maxItems = 25,
  sourceLabel = 'Official RSS'
): DiscoveredListingItem[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const results: DiscoveredListingItem[] = [];
  const seenUrls = new Set<string>();

  const rssItems = $('item');
  if (rssItems.length > 0) {
    rssItems.each((_, el) => {
      if (results.length >= maxItems) return;
      const $el = $(el);
      const title = $el.find('title').first().text().replace(/\s+/g, ' ').trim();
      const rawLink =
        $el.find('link').first().text().trim() ||
        $el.find('guid[isPermaLink="true"]').first().text().trim() ||
        $el.find('rdf\\:about').first().text().trim() ||
        $el.attr('rdf:about') ||
        '';
      if (!title || !rawLink) return;

      const articleUrl = normalizeCanonicalUrl(rawLink, feedUrl);
      if (seenUrls.has(articleUrl)) return;
      seenUrls.add(articleUrl);

      const descRaw =
        $el.find('content\\:encoded').first().text() ||
        $el.find('dc\\:description').first().text() ||
        $el.find('abstract').first().text() ||
        $el.find('description').first().text() ||
        '';
      const cleanedDesc = cheerio.load(descRaw).text().replace(/\s+/g, ' ').trim();

      const doiRaw =
        $el.find('prism\\:doi').first().text().trim() ||
        $el.find('dc\\:identifier').first().text().trim() ||
        (descRaw.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/)?.[1] ?? null) ||
        (articleUrl.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/)?.[1] ?? null);

      const authors: string[] = [];
      $el.find('dc\\:creator, author').each((__, aEl) => {
        const name = $(aEl).text().replace(/\s+/g, ' ').trim();
        if (name && !authors.includes(name)) authors.push(name);
      });

      const listingDateText =
        $el.find('pubDate').first().text().trim() ||
        $el.find('dc\\:date').first().text().trim() ||
        $el.find('prism\\:publicationDate').first().text().trim() ||
        null;

      const rssPubDate = normalizeLooseDateToIso(listingDateText);
      const rssEntryTimestamp = normalizeLooseTimestampToIsoUtc(listingDateText);
      const feedGuid = $el.find('guid').first().text().trim() || articleUrl;
      const articleTypeHint = $el.find('category').first().text().trim() || null;
      const normalizedDoi = normalizeDoi(doiRaw);

      results.push({
        title,
        subtitle: null,
        articleUrl,
        originalPublisherUrl: articleUrl,
        sourceListingUrl: feedUrl,
        sourceRecordUrl: feedUrl,
        listingDateText,
        rssPubDate,
        rssEntryTimestamp,
        rssFeedUrl: feedUrl,
        sourceType: 'RSS',
        contributingSources: [
          {
            providerName: sourceLabel,
            sourceType: 'RSS',
            channelUrl: feedUrl,
            externalId: feedGuid,
            apiIndexedAt: null,
            rssEntryTimestamp,
            titleObserved: title,
            doiObserved: normalizedDoi,
            pubDateObserved: rssPubDate,
          },
        ],
        feedGuid,
        doiHint: normalizedDoi,
        authorsHint: authors,
        abstractHint: cleanedDesc.length >= 20 ? cleanedDesc : null,
        abstractSourceHint: cleanedDesc.length >= 20 ? sourceLabel : null,
        articleTypeHint,
        discoverySource: sourceLabel,
        retrievalMethod: RetrievalMethod.OFFICIAL_RSS,
      });
    });
    return results;
  }

  // Atom fallback
  $('entry').each((_, el) => {
    if (results.length >= maxItems) return;
    const $el = $(el);
    const title = $el.find('title').first().text().replace(/\s+/g, ' ').trim();
    const rawLink = $el.find('link[rel="alternate"]').attr('href') || $el.find('link').attr('href') || '';
    if (!title || !rawLink) return;

    const articleUrl = normalizeCanonicalUrl(rawLink, feedUrl);
    if (seenUrls.has(articleUrl)) return;
    seenUrls.add(articleUrl);

    const summaryRaw = $el.find('summary, content').first().text();
    const cleanedDesc = cheerio.load(summaryRaw).text().replace(/\s+/g, ' ').trim();
    const listingDateText = $el.find('published, updated').first().text().trim() || null;
    const rssPubDate = normalizeLooseDateToIso(listingDateText);
    const rssEntryTimestamp = normalizeLooseTimestampToIsoUtc(listingDateText);
    const feedGuid = $el.find('id').first().text().trim() || articleUrl;
    const normalizedDoi = normalizeDoi(summaryRaw.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/)?.[1] ?? null);

    results.push({
      title,
      subtitle: null,
      articleUrl,
      originalPublisherUrl: articleUrl,
      sourceListingUrl: feedUrl,
      sourceRecordUrl: feedUrl,
      listingDateText,
      rssPubDate,
      rssEntryTimestamp,
      rssFeedUrl: feedUrl,
      sourceType: 'RSS',
      contributingSources: [
        {
          providerName: sourceLabel,
          sourceType: 'RSS',
          channelUrl: feedUrl,
          externalId: feedGuid,
          apiIndexedAt: null,
          rssEntryTimestamp,
          titleObserved: title,
          doiObserved: normalizedDoi,
          pubDateObserved: rssPubDate,
        },
      ],
      feedGuid,
      doiHint: normalizedDoi,
      authorsHint: $el
        .find('author > name')
        .map((__, a) => $(a).text().trim())
        .get()
        .filter(Boolean),
      abstractHint: cleanedDesc.length >= 20 ? cleanedDesc : null,
      abstractSourceHint: cleanedDesc.length >= 20 ? sourceLabel : null,
      articleTypeHint: null,
      discoverySource: sourceLabel,
      retrievalMethod: RetrievalMethod.OFFICIAL_RSS,
    });
  });

  return results;
}

/**
 * Mandatory individual publisher article page verification (Section 7):
 * Opens the publisher's article page for every discovered item, extracts metadata,
 * abstract, and verifies publisher-stated publication date strictly from the article page.
 * NEVER substitutes RSS, PubMed, Crossref, or API dates as publisher-page-verified dates.
 */
export async function fetchAndVerifyIndividualArticle(params: {
  item: DiscoveredListingItem;
  journalName: string;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  enableSupplementaryLookup?: boolean;
}): Promise<RetrievedArticlePayload> {
  const { item, journalName, fetcher, fetchOptions, enableSupplementaryLookup = true } = params;
  const retrievedAtUtc = DateTime.utc().toISO() || new Date().toISOString();

  let pageResponse: HttpResponseData | null = null;
  let pageError: string | null = null;
  let blockedByCloudflare = false;

  try {
    pageResponse = await fetcher.fetchText(item.articleUrl, fetchOptions);
    if (pageResponse.isCloudflareBlock || isCloudflareBlockedResponse(pageResponse.status, pageResponse.body)) {
      blockedByCloudflare = true;
      pageError = pageResponse.blockedReason || `HTTP ${pageResponse.status} — Cloudflare anti-bot protection`;
    } else if (pageResponse.blockedReason) {
      pageError = pageResponse.blockedReason;
    } else if (pageResponse.status >= 400) {
      pageError = `HTTP ${pageResponse.status} هنگام بازکردن صفحه مقاله ناشر`;
    }
  } catch (err) {
    pageError = err instanceof Error ? err.message : String(err);
  }

  // Case 1: Individual publisher article page loaded successfully
  if (pageResponse && !pageError && pageResponse.body) {
    const extracted = extractArticleMetadataFromHtml(
      pageResponse.body,
      pageResponse.finalUrl || item.articleUrl,
      retrievedAtUtc
    );

    let doi = extracted.doi || item.doiHint || null;
    let authors = extracted.authors.length > 0 ? extracted.authors : item.authorsHint || [];
    let abstract = extracted.abstract || item.abstractHint || null;
    let abstractSource: string | null = extracted.abstract
      ? 'Publisher Article Page'
      : item.abstractHint
        ? item.abstractSourceHint || item.discoverySource || 'Listing Metadata'
        : null;
    let abstractStatus: RetrievedArticlePayload['abstractRetrievalStatus'] = abstract
      ? 'AVAILABLE'
      : 'UNAVAILABLE';
    let abstractFailureReason: string | null = abstract
      ? null
      : 'چکیده در ساختار HTML صفحه مقاله یافت نشد.';

    // Supplementary Crossref / OpenAlex / Europe PMC lookup ONLY for missing abstract/authors/DOI — NEVER dates
    if ((!abstract || authors.length === 0) && enableSupplementaryLookup) {
      const supp = await fetchSupplementaryMetadata({
        doi,
        pmid: item.pmidHint || null,
        title: extracted.title || item.title,
        timeoutMs: fetchOptions.timeoutMs,
      });
      if (!doi && supp.doi) {
        doi = supp.doi;
      }
      if (!abstract && supp.abstract) {
        abstract = supp.abstract;
        abstractSource = supp.abstractSource || 'Crossref API';
        abstractStatus = 'SUPPLEMENTARY_ONLY';
        abstractFailureReason = null;
      }
      if (authors.length === 0 && supp.authors.length > 0) {
        authors = supp.authors;
      }
    }

    const defaultSources: SourceProvenanceEntry[] =
      item.contributingSources && item.contributingSources.length > 0
        ? item.contributingSources
        : [
            {
              providerName: item.discoverySource || 'Publisher Website',
              sourceType:
                item.sourceType ||
                (item.retrievalMethod === RetrievalMethod.OFFICIAL_RSS
                  ? 'RSS'
                  : item.retrievalMethod === RetrievalMethod.DIRECT_HTML
                    ? 'DIRECT_HTML'
                    : 'API'),
              channelUrl: item.sourceRecordUrl || item.sourceListingUrl,
              externalId: item.feedGuid || doi,
              apiIndexedAt: item.apiIndexedAt || null,
              rssEntryTimestamp: item.rssEntryTimestamp || null,
              titleObserved: item.title,
              doiObserved: doi,
              pubDateObserved: item.rssPubDate || item.pubmedPubDate || item.crossrefPubDate || null,
            },
          ];

    return {
      title: extracted.title || item.title,
      subtitle: extracted.subtitle || item.subtitle || null,
      journal: journalName,
      doi,
      pmid: item.pmidHint || null,
      pmcid: item.pmcidHint || null,
      canonicalUrl: extracted.canonicalUrl,
      originalPublisherUrl: item.originalPublisherUrl || pageResponse.finalUrl || item.articleUrl,
      individualArticleUrl: pageResponse.finalUrl || item.articleUrl,
      sourceListingUrl: item.sourceListingUrl,
      sourceRecordUrl: item.sourceRecordUrl || item.sourceListingUrl,
      feedGuid: item.feedGuid || null,
      discoverySource: item.discoverySource || 'Publisher Website',
      retrievalMethod: item.retrievalMethod || RetrievalMethod.DIRECT_HTML,
      apiProvider: item.apiProvider || null,
      rssFeedUrl: item.rssFeedUrl || null,
      apiIndexedAt: item.apiIndexedAt || null,
      rssEntryTimestamp: item.rssEntryTimestamp || null,
      contributingSources: defaultSources,
      detectedConflicts: item.detectedConflicts || [],
      authors,
      abstract,
      abstractSource,
      abstractRetrievedAt: abstract ? retrievedAtUtc : null,
      abstractRetrievalStatus: abstractStatus,
      abstractFailureReason,
      articleType: extracted.articleType || item.articleTypeHint || null,
      dateVerification: extracted.dateVerification,
      listingDateText: item.listingDateText || null,
      rssPubDate: item.rssPubDate || null,
      pubmedPubDate: item.pubmedPubDate || null,
      crossrefPubDate: item.crossrefPubDate || null,
    };
  }

  // Case 2: Individual publisher article page could not be accessed (e.g. Cloudflare 403 / timeout)
  // CRITICAL: NEVER substitute listing/RSS, PubMed, Crossref, or API dates as publisher-page-verified dates!
  let doi = item.doiHint || null;
  let authors = item.authorsHint || [];
  let abstract = item.abstractHint || null;
  let abstractSource: string | null = abstract
    ? item.abstractSourceHint || item.discoverySource || 'Fallback Channel'
    : null;
  let abstractStatus: RetrievedArticlePayload['abstractRetrievalStatus'] = abstract
    ? 'AVAILABLE'
    : 'UNAVAILABLE';
  let abstractFailureReason: string | null = abstract
    ? null
    : `عدم دسترسی به صفحه مقاله ناشر برای استخراج چکیده: ${pageError}`;

  if ((!abstract || authors.length === 0) && enableSupplementaryLookup) {
    const supp = await fetchSupplementaryMetadata({
      doi,
      pmid: item.pmidHint || null,
      title: item.title,
      timeoutMs: fetchOptions.timeoutMs,
    });
    if (!doi && supp.doi) {
      doi = supp.doi;
    }
    if (!abstract && supp.abstract) {
      abstract = supp.abstract;
      abstractSource = supp.abstractSource || 'Crossref API';
      abstractStatus = 'SUPPLEMENTARY_ONLY';
      abstractFailureReason = null;
    }
    if (authors.length === 0 && supp.authors.length > 0) {
      authors = supp.authors;
    }
  }

  const unverifiedDate: PublisherDateVerification = {
    publisherArticleUrl: item.articleUrl,
    exactDateText: null,
    normalizedDate: null,
    dateLabel: null,
    publisherTimestampUtc: null,
    hasExplicitTime: false,
    publicationTimezone: null,
    issuePublicationDate: null,
    printPublicationDate: null,
    allDates: [],
    retrievedAtUtc,
    verificationStatus: blockedByCloudflare
      ? DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE
      : DateVerificationStatus.ARTICLE_PAGE_UNREACHABLE,
  };

  const fallbackSources: SourceProvenanceEntry[] =
    item.contributingSources && item.contributingSources.length > 0
      ? item.contributingSources
      : [
          {
            providerName: item.discoverySource || 'Fallback Channel',
            sourceType:
              item.sourceType ||
              (item.retrievalMethod === RetrievalMethod.OFFICIAL_RSS
                ? 'RSS'
                : item.retrievalMethod === RetrievalMethod.DIRECT_HTML
                  ? 'DIRECT_HTML'
                  : 'API'),
            channelUrl: item.sourceRecordUrl || item.sourceListingUrl,
            externalId: item.feedGuid || doi,
            apiIndexedAt: item.apiIndexedAt || null,
            rssEntryTimestamp: item.rssEntryTimestamp || null,
            titleObserved: item.title,
            doiObserved: doi,
            pubDateObserved: item.rssPubDate || item.pubmedPubDate || item.crossrefPubDate || null,
          },
        ];

  return {
    title: item.title,
    subtitle: item.subtitle || null,
    journal: journalName,
    doi,
    pmid: item.pmidHint || null,
    pmcid: item.pmcidHint || null,
    canonicalUrl: normalizeCanonicalUrl(item.articleUrl, item.articleUrl),
    originalPublisherUrl: item.originalPublisherUrl || item.articleUrl,
    individualArticleUrl: item.articleUrl,
    sourceListingUrl: item.sourceListingUrl,
    sourceRecordUrl: item.sourceRecordUrl || item.sourceListingUrl,
    feedGuid: item.feedGuid || null,
    discoverySource: item.discoverySource || 'Fallback Channel',
    retrievalMethod: item.retrievalMethod || RetrievalMethod.HYBRID_FALLBACK,
    apiProvider: item.apiProvider || null,
    rssFeedUrl: item.rssFeedUrl || null,
    apiIndexedAt: item.apiIndexedAt || null,
    rssEntryTimestamp: item.rssEntryTimestamp || null,
    contributingSources: fallbackSources,
    detectedConflicts: item.detectedConflicts || [],
    authors,
    abstract,
    abstractSource,
    abstractRetrievedAt: abstract ? retrievedAtUtc : null,
    abstractRetrievalStatus: abstractStatus,
    abstractFailureReason,
    articleType: item.articleTypeHint || null,
    dateVerification: unverifiedDate,
    listingDateText: item.listingDateText || null,
    rssPubDate: item.rssPubDate || null,
    pubmedPubDate: item.pubmedPubDate || null,
    crossrefPubDate: item.crossrefPubDate || null,
  };
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}

export interface JournalAdapterScanParams {
  source: SourceRecord;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxConcurrency: number;
  maxArticlesPerScan?: number;
  enableSupplementaryLookup?: boolean;
  springerNatureApiKey?: string | null;
  ncbiApiKey?: string | null;
  ncbiToolName?: string;
  ncbiEmail?: string | null;
  crossrefMailto?: string | null;
  apiLookbackDays?: number;
  exactDateRange?: { fromDate: string; toDate: string };
  isReconciliation?: boolean;
  referenceUtc?: Date;
  db?: DatabaseSync;
}

export interface JournalAdapter {
  readonly adapterType: string;
  scan(params: JournalAdapterScanParams): Promise<AdapterScanOutput>;
}
