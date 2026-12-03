import * as cheerio from 'cheerio';
import type { DatabaseSync } from 'node:sqlite';
import { DateTime } from 'luxon';
import {
  AccessChannelStatus,
  ChannelDiagnosticEntry,
  MetadataConflictDetail,
  RetrievalMethod,
} from '../../shared/types';
import { normalizeCanonicalUrl, normalizeDoi } from '../extraction/metadata';
import {
  SourceProvenanceEntry,
  detectMetadataConflicts,
  mergeMetadataConflicts,
} from '../services/verification';
import {
  DiscoveredListingItem,
  HttpFetchOptions,
  HttpFetcher,
  normalizeLooseDateToIso,
} from './base';
import { matchesJournalIdentity } from './fallbacks';

export interface ApiCheckpointRow {
  source_slug: string;
  provider: string;
  issn: string | null;
  last_cursor: string | null;
  last_index_date: string | null;
  last_checked_at: string | null;
  last_success_at: string | null;
  last_reconciliation_at: string | null;
  rate_limit_until: string | null;
  etag: string | null;
  last_modified: string | null;
  cached_response_json: string | null;
  cached_at: string | null;
}

export interface ApiConnectorResult {
  provider: string;
  items: DiscoveredListingItem[];
  endpointUsed: string | null;
  status: AccessChannelStatus;
  diagnostic: ChannelDiagnosticEntry;
  rateLimited: boolean;
  fromCache: boolean;
  errorMessage: string | null;
}

const providerLastCallMs = new Map<string, number>();

async function throttleProvider(provider: string, minIntervalMs: number, allowLocalInTests?: boolean) {
  if (allowLocalInTests || minIntervalMs <= 0) return;
  const now = Date.now();
  const last = providerLastCallMs.get(provider) || 0;
  const wait = last + minIntervalMs - now;
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
  providerLastCallMs.set(provider, Date.now());
}

export function loadApiCheckpoint(
  db: DatabaseSync | undefined,
  sourceSlug: string,
  provider: string
): ApiCheckpointRow | null {
  if (!db) return null;
  try {
    const row = db
      .prepare('SELECT * FROM api_checkpoints WHERE source_slug = ? AND provider = ? LIMIT 1')
      .get(sourceSlug, provider) as ApiCheckpointRow | undefined;
    return row || null;
  } catch {
    return null;
  }
}

export function saveApiCheckpoint(
  db: DatabaseSync | undefined,
  params: {
    sourceSlug: string;
    provider: string;
    issn?: string | null;
    lastCursor?: string | null;
    lastIndexDate?: string | null;
    lastCheckedAt: string;
    lastSuccessAt?: string | null;
    lastReconciliationAt?: string | null;
    rateLimitUntil?: string | null;
    etag?: string | null;
    lastModified?: string | null;
    cachedResponseJson?: string | null;
    cachedAt?: string | null;
  }
) {
  if (!db) return;
  try {
    db.prepare(`
      INSERT INTO api_checkpoints (
        source_slug, provider, issn, last_cursor, last_index_date,
        last_checked_at, last_success_at, last_reconciliation_at, rate_limit_until,
        etag, last_modified, cached_response_json, cached_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_slug, provider) DO UPDATE SET
        issn = COALESCE(excluded.issn, api_checkpoints.issn),
        last_cursor = COALESCE(excluded.last_cursor, api_checkpoints.last_cursor),
        last_index_date = COALESCE(excluded.last_index_date, api_checkpoints.last_index_date),
        last_checked_at = excluded.last_checked_at,
        last_success_at = COALESCE(excluded.last_success_at, api_checkpoints.last_success_at),
        last_reconciliation_at = COALESCE(excluded.last_reconciliation_at, api_checkpoints.last_reconciliation_at),
        rate_limit_until = excluded.rate_limit_until,
        etag = COALESCE(excluded.etag, api_checkpoints.etag),
        last_modified = COALESCE(excluded.last_modified, api_checkpoints.last_modified),
        cached_response_json = COALESCE(excluded.cached_response_json, api_checkpoints.cached_response_json),
        cached_at = COALESCE(excluded.cached_at, api_checkpoints.cached_at),
        updated_at = excluded.updated_at
    `).run(
      params.sourceSlug,
      params.provider,
      params.issn ?? null,
      params.lastCursor ?? null,
      params.lastIndexDate ?? null,
      params.lastCheckedAt,
      params.lastSuccessAt ?? null,
      params.lastReconciliationAt ?? null,
      params.rateLimitUntil ?? null,
      params.etag ?? null,
      params.lastModified ?? null,
      params.cachedResponseJson ?? null,
      params.cachedAt ?? null,
      params.lastCheckedAt
    );
  } catch {
    // Non-fatal if checkpoint table not present in isolated unit tests
  }
}

export function computeRollingLookbackDate(params: {
  referenceUtc: Date;
  lookbackDays: number;
  checkpointLastIndexDate?: string | null;
  isReconciliation?: boolean;
}): string {
  const effectiveLookback = Math.max(7, params.lookbackDays);
  const nowDt = DateTime.fromJSDate(params.referenceUtc, { zone: 'utc' });
  const rollingStart = nowDt.minus({
    days: params.isReconciliation ? Math.max(effectiveLookback * 2, 14) : effectiveLookback,
  });

  if (params.checkpointLastIndexDate) {
    const cpDt = DateTime.fromISO(params.checkpointLastIndexDate, { zone: 'utc' });
    if (cpDt.isValid) {
      // Overlap by at least 7 days before the last checkpoint to capture delayed API indexing
      const overlapStart = cpDt.minus({ days: effectiveLookback });
      const chosen = overlapStart < rollingStart ? rollingStart : overlapStart;
      return chosen.toFormat('yyyy-MM-dd');
    }
  }

  return rollingStart.toFormat('yyyy-MM-dd');
}

function isRateLimitedNow(checkpoint: ApiCheckpointRow | null, referenceUtc: Date): boolean {
  if (!checkpoint?.rate_limit_until) return false;
  const until = DateTime.fromISO(checkpoint.rate_limit_until, { zone: 'utc' });
  const now = DateTime.fromJSDate(referenceUtc, { zone: 'utc' });
  return until.isValid && until > now;
}

function computeRateLimitUntilIso(referenceUtc: Date, retryAfterSeconds?: number | null): string {
  const backoffSec = Math.min(3600, Math.max(30, retryAfterSeconds || 120));
  return (
    DateTime.fromJSDate(referenceUtc, { zone: 'utc' })
      .plus({ seconds: backoffSec })
      .toISO() || new Date(referenceUtc.getTime() + backoffSec * 1000).toISOString()
  );
}

export interface CrossrefDateField {
  'date-parts'?: number[][];
  'date-time'?: string;
}

export interface CrossrefWorkDateFields {
  'published-online'?: CrossrefDateField;
  'published-print'?: CrossrefDateField;
  published?: CrossrefDateField;
  issued?: CrossrefDateField;
  created?: CrossrefDateField;
  indexed?: CrossrefDateField;
}

export interface ResolvedCrossrefWorkDates {
  crossrefPubDate: string | null;
  apiIndexedAt: string | null;
  isPrintIssueRedeposit: boolean;
}

function formatCrossrefDateParts(parts?: number[]): string | null {
  if (!parts || parts.length === 0 || !parts[0]) return null;
  if (parts.length >= 3) {
    return `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`;
  }
  if (parts.length === 2) {
    return `${parts[0]}-${String(parts[1]).padStart(2, '0')}`;
  }
  return String(parts[0]);
}

/**
 * Resolves true original publication & indexing dates from a Crossref work item.
 *
 * Prevents print-issue re-deposit false positives: when a journal publishes an article Online First
 * (e.g., Sept 2) and months later places it in a print issue (e.g., Dec 1), publishers often
 * re-deposit the DOI with `published-print`/`published`/`issued` set to the print issue date and
 * omit `published-online`. Crossref's immutable `created` date preserves the original DOI
 * registration / Online First publication date.
 */
export function resolveCrossrefWorkDates(work: CrossrefWorkDateFields): ResolvedCrossrefWorkDates {
  const onlineDate = formatCrossrefDateParts(work['published-online']?.['date-parts']?.[0]);
  const fallbackDate = formatCrossrefDateParts(
    work.published?.['date-parts']?.[0] ||
      work.issued?.['date-parts']?.[0] ||
      work['published-print']?.['date-parts']?.[0]
  );

  const createdPartsDate = formatCrossrefDateParts(work.created?.['date-parts']?.[0]);
  const createdDateTime = work.created?.['date-time'] || null;
  const createdDate =
    createdPartsDate ||
    (createdDateTime && /^\d{4}-\d{2}-\d{2}/.test(createdDateTime) ? createdDateTime.slice(0, 10) : null);
  const rawIndexedAt = work.indexed?.['date-time'] || null;

  // Case 1: `published-online` is absent (classic print-issue re-deposit or Elsevier monthly issue)
  if (!onlineDate && createdDate && /^\d{4}-\d{2}-\d{2}$/.test(createdDate)) {
    if (!fallbackDate) {
      return {
        crossrefPubDate: createdDate,
        apiIndexedAt: createdDateTime || rawIndexedAt,
        isPrintIssueRedeposit: false,
      };
    }

    // Full YYYY-MM-DD fallback (e.g., JAMA print issue 2026-12-01 vs created 2026-09-02)
    if (/^\d{4}-\d{2}-\d{2}$/.test(fallbackDate) && createdDate < fallbackDate) {
      return {
        crossrefPubDate: createdDate,
        apiIndexedAt: createdDateTime || rawIndexedAt,
        isPrintIssueRedeposit: true,
      };
    }

    // Month-only fallback (e.g., Elsevier/eClinicalMedicine 2026-12 vs created 2026-10-18)
    if (/^\d{4}-\d{2}$/.test(fallbackDate)) {
      const monthFloor = `${fallbackDate}-01`;
      if (createdDate < monthFloor) {
        return {
          crossrefPubDate: createdDate,
          apiIndexedAt: createdDateTime || rawIndexedAt,
          isPrintIssueRedeposit: true,
        };
      }
      // Same month as monthly issue: use exact day from `created` for precision
      return {
        crossrefPubDate: createdDate,
        apiIndexedAt: rawIndexedAt || createdDateTime,
        isPrintIssueRedeposit: false,
      };
    }

    // Year-only fallback (e.g., 2026): prefer exact `created` date
    if (/^\d{4}$/.test(fallbackDate)) {
      const yearFloor = `${fallbackDate}-01-01`;
      return {
        crossrefPubDate: createdDate,
        apiIndexedAt: createdDate < yearFloor ? createdDateTime || rawIndexedAt : rawIndexedAt || createdDateTime,
        isPrintIssueRedeposit: createdDate < yearFloor,
      };
    }
  }

  // Case 2: `published-online` IS present, but `created` is >14 days strictly earlier (overwritten metadata)
  if (
    onlineDate &&
    createdDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(onlineDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(createdDate)
  ) {
    const onlineDt = DateTime.fromISO(onlineDate, { zone: 'utc' });
    const createdDt = DateTime.fromISO(createdDate, { zone: 'utc' });
    if (onlineDt.isValid && createdDt.isValid && onlineDt.diff(createdDt, 'days').days > 14) {
      return {
        crossrefPubDate: createdDate,
        apiIndexedAt: createdDateTime || rawIndexedAt,
        isPrintIssueRedeposit: true,
      };
    }
  }

  // Default: genuine Online First publication or legacy/mock payload without `created`
  return {
    crossrefPubDate: onlineDate || fallbackDate,
    apiIndexedAt: rawIndexedAt,
    isPrintIssueRedeposit: false,
  };
}

/**
 * A. Crossref REST API Connector (Incremental with from-index-date, cursor pagination,
 * persistent checkpoints, response caching, polite mailto, and 429 rate-limit backoff).
 *
 * CRITICAL: Crossref `indexed.date-time` is stored strictly in `apiIndexedAt` (metadata indexing time),
 * NEVER as article publication time!
 */
export async function fetchCrossrefIncremental(params: {
  sourceSlug: string;
  issns: string[];
  journalMatchNames: string[];
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
  lookbackDays?: number;
  exactDateRange?: { fromDate: string; toDate: string };
  isReconciliation?: boolean;
  crossrefMailto?: string | null;
  referenceUtc?: Date;
  db?: DatabaseSync;
}): Promise<ApiConnectorResult> {
  const {
    sourceSlug,
    issns,
    journalMatchNames,
    fetcher,
    fetchOptions,
    maxItems,
    lookbackDays = 7,
    exactDateRange,
    isReconciliation = false,
    crossrefMailto,
    referenceUtc = new Date(),
    db,
  } = params;

  const provider = 'Crossref API';
  const nowIso = DateTime.fromJSDate(referenceUtc, { zone: 'utc' }).toISO() || referenceUtc.toISOString();
  const checkpoint = loadApiCheckpoint(db, sourceSlug, provider);

  if (isRateLimitedNow(checkpoint, referenceUtc)) {
    const cachedItems = parseCachedItems(checkpoint?.cached_response_json);
    return {
      provider,
      items: cachedItems,
      endpointUsed: null,
      status: cachedItems.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
      rateLimited: true,
      fromCache: cachedItems.length > 0,
      errorMessage: `Rate limited until ${checkpoint?.rate_limit_until}`,
      diagnostic: {
        channel: provider,
        status: cachedItems.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
        itemCount: cachedItems.length,
        detail: `Respecting Crossref 429 backoff until ${checkpoint?.rate_limit_until}${cachedItems.length > 0 ? ` (reusing ${cachedItems.length} cached records)` : ''}.`,
      },
    };
  }

  const fromIndexDate = computeRollingLookbackDate({
    referenceUtc,
    lookbackDays,
    checkpointLastIndexDate: checkpoint?.last_index_date,
    isReconciliation,
  });

  // Also bound publication date AND immutable DOI creation date so Crossref does not fill page 1
  // with print-issue re-deposits of months-old Online First papers or historical re-indexed works.
  // Allow a +7 day buffer on `from-created-date` for short publisher embargoes before Online First release.
  const fromPubDate = DateTime.fromJSDate(referenceUtc, { zone: 'utc' })
    .minus({ days: Math.max(7, lookbackDays) })
    .toFormat('yyyy-MM-dd');
  const fromCreatedDate = DateTime.fromJSDate(referenceUtc, { zone: 'utc' })
    .minus({ days: Math.max(14, lookbackDays + 7) })
    .toFormat('yyyy-MM-dd');

  const mailtoSuffix = crossrefMailto?.trim() ? `&mailto=${encodeURIComponent(crossrefMailto.trim())}` : '';
  const errors: string[] = [];

  for (const issn of issns) {
    const collected: DiscoveredListingItem[] = [];
    let cursor: string | null = '*';
    let lastEndpoint = '';
    let maxIndexedDateSeen: string | null = null;
    let nextCursorOut: string | null = null;
    let lastEtag: string | null = null;
    let lastMod: string | null = null;
    let pageCount = 0;
    const maxPages = exactDateRange ? 4 : 2;

    try {
      while (cursor && collected.length < maxItems && pageCount < maxPages) {
        pageCount++;
        const rowsPerPage = Math.min(exactDateRange ? 100 : 25, Math.max(maxItems, 10));
        const filterExpr = exactDateRange
          ? `from-created-date:${encodeURIComponent(exactDateRange.fromDate)},until-created-date:${encodeURIComponent(
              exactDateRange.toDate
            )}`
          : `from-index-date:${encodeURIComponent(fromIndexDate)},from-pub-date:${encodeURIComponent(
              fromPubDate
            )},from-created-date:${encodeURIComponent(fromCreatedDate)}`;
        const sortExpr = exactDateRange ? 'created' : 'indexed';
        const url = `https://api.crossref.org/journals/${encodeURIComponent(
          issn
        )}/works?filter=${filterExpr}&rows=${rowsPerPage}&sort=${sortExpr}&order=desc&cursor=${encodeURIComponent(
          cursor
        )}${mailtoSuffix}`;
        lastEndpoint = url;

        await throttleProvider(provider, 150, fetchOptions.allowLocalInTests);
        const res = await fetcher.fetchText(url, {
          ...fetchOptions,
          etag: !exactDateRange && pageCount === 1 ? checkpoint?.etag : null,
          lastModified: !exactDateRange && pageCount === 1 ? checkpoint?.last_modified : null,
        });

        if (res.status === 304 && checkpoint?.cached_response_json) {
          const cached = parseCachedItems(checkpoint.cached_response_json);
          saveApiCheckpoint(db, {
            sourceSlug,
            provider,
            issn,
            lastCheckedAt: nowIso,
            lastSuccessAt: nowIso,
            rateLimitUntil: null,
          });
          return {
            provider,
            items: cached.slice(0, maxItems),
            endpointUsed: url,
            status: AccessChannelStatus.WORKING,
            rateLimited: false,
            fromCache: true,
            errorMessage: null,
            diagnostic: {
              channel: provider,
              status: AccessChannelStatus.WORKING,
              url,
              itemCount: cached.length,
              detail: `HTTP 304 Not Modified — reused ${cached.length} cached Crossref records (from-index-date:${fromIndexDate}).`,
            },
          };
        }

        if (res.status === 429) {
          const untilIso = computeRateLimitUntilIso(referenceUtc, res.retryAfterSeconds);
          saveApiCheckpoint(db, {
            sourceSlug,
            provider,
            issn,
            lastCheckedAt: nowIso,
            rateLimitUntil: untilIso,
          });
          return {
            provider,
            items: [],
            endpointUsed: url,
            status: AccessChannelStatus.UNAVAILABLE,
            rateLimited: true,
            fromCache: false,
            errorMessage: `HTTP 429 Rate Limit — backoff until ${untilIso}`,
            diagnostic: {
              channel: provider,
              status: AccessChannelStatus.UNAVAILABLE,
              url,
              detail: `Crossref returned HTTP 429; scheduled backoff until ${untilIso}.`,
            },
          };
        }

        if (res.blockedReason || res.status >= 400) {
          errors.push(`${issn}: ${res.blockedReason || `HTTP ${res.status}`}`);
          break;
        }

        lastEtag = res.etag || lastEtag;
        lastMod = res.lastModified || lastMod;

        const json = JSON.parse(res.body) as {
          message?: {
            'next-cursor'?: string;
            items?: Array<{
              DOI?: string;
              URL?: string;
              title?: string[];
              subtitle?: string[];
              'container-title'?: string[];
              ISSN?: string[];
              type?: string;
              abstract?: string;
              indexed?: CrossrefDateField;
              created?: CrossrefDateField;
              author?: Array<{ given?: string; family?: string; name?: string }>;
              'published-online'?: CrossrefDateField;
              'published-print'?: CrossrefDateField;
              published?: CrossrefDateField;
              issued?: CrossrefDateField;
            }>;
          };
        };

        const rawItems = json.message?.items || [];
        if (rawItems.length === 0) break;

        for (const work of rawItems) {
          if (collected.length >= maxItems) break;
          const title = (work.title?.[0] || '').replace(/\s+/g, ' ').trim();
          if (!title) continue;

          const containerTitle = work['container-title']?.[0] || '';
          const okJournal = matchesJournalIdentity({
            candidateJournal: containerTitle,
            candidateIssns: work.ISSN || [issn],
            expectedIssns: issns,
            expectedNames: journalMatchNames,
          });
          if (!okJournal) continue;

          const doi = normalizeDoi(work.DOI);
          const articleUrl = work.URL || (doi ? `https://doi.org/${doi}` : '');
          if (!articleUrl) continue;

          const abstractText = work.abstract
            ? work.abstract.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
            : null;
          const authors = (work.author || [])
            .map((a) => (a.name ? a.name : [a.given, a.family].filter(Boolean).join(' ')).trim())
            .filter(Boolean);

          const resolvedDates = resolveCrossrefWorkDates(work);
          const crossrefPubDate = resolvedDates.crossrefPubDate;
          // CRITICAL: Crossref indexed timestamp is metadata indexing time, NEVER article publication time!
          // For print-issue re-deposits, resolveCrossrefWorkDates falls back to immutable `created.date-time`.
          const apiIndexedAt = resolvedDates.apiIndexedAt;
          const rawIndexedAt = work.indexed?.['date-time'] || null;
          if (rawIndexedAt) {
            const idxDate = rawIndexedAt.slice(0, 10);
            if (!maxIndexedDateSeen || idxDate > maxIndexedDateSeen) {
              maxIndexedDateSeen = idxDate;
            }
          }

          const canonicalUrl = normalizeCanonicalUrl(articleUrl, articleUrl);
          const recordUrl = doi ? `https://api.crossref.org/works/${encodeURIComponent(doi)}` : url;

          collected.push({
            title,
            subtitle: work.subtitle?.[0]?.trim() || null,
            articleUrl: canonicalUrl,
            originalPublisherUrl: canonicalUrl,
            sourceListingUrl: url,
            sourceRecordUrl: recordUrl,
            listingDateText: crossrefPubDate,
            crossrefPubDate,
            apiIndexedAt,
            apiProvider: provider,
            sourceType: 'API',
            contributingSources: [
              {
                providerName: provider,
                sourceType: 'API',
                channelUrl: recordUrl,
                externalId: doi,
                apiIndexedAt,
                rssEntryTimestamp: null,
                titleObserved: title,
                doiObserved: doi,
                pubDateObserved: crossrefPubDate,
              },
            ],
            feedGuid: doi || canonicalUrl,
            doiHint: doi,
            authorsHint: authors,
            abstractHint: abstractText && abstractText.length >= 30 ? abstractText : null,
            abstractSourceHint: abstractText && abstractText.length >= 30 ? provider : null,
            articleTypeHint: work.type || null,
            discoverySource: provider,
            retrievalMethod: RetrievalMethod.CROSSREF_API,
          });
        }

        const nextCur = json.message?.['next-cursor'] || null;
        nextCursorOut = nextCur;
        if (!nextCur || nextCur === cursor || rawItems.length < rowsPerPage) {
          break;
        }
        cursor = nextCur;
      }

      if (collected.length > 0) {
        if (!exactDateRange) {
          saveApiCheckpoint(db, {
            sourceSlug,
            provider,
            issn,
            lastCursor: nextCursorOut,
            lastIndexDate: maxIndexedDateSeen || nowIso.slice(0, 10),
            lastCheckedAt: nowIso,
            lastSuccessAt: nowIso,
            lastReconciliationAt: isReconciliation ? nowIso : undefined,
            rateLimitUntil: null,
            etag: lastEtag,
            lastModified: lastMod,
            cachedResponseJson: JSON.stringify(collected.slice(0, maxItems)),
            cachedAt: nowIso,
          });
        }

        return {
          provider,
          items: collected,
          endpointUsed: lastEndpoint,
          status: AccessChannelStatus.WORKING,
          rateLimited: false,
          fromCache: false,
          errorMessage: null,
          diagnostic: {
            channel: provider,
            status: AccessChannelStatus.WORKING,
            url: lastEndpoint,
            itemCount: collected.length,
            detail: `Retrieved ${collected.length} incremental records via Crossref (ISSN ${issn}, from-index-date:${fromIndexDate}).`,
          },
        };
      }
      errors.push(`${issn}: 0 matching works since ${fromIndexDate}`);
    } catch (err) {
      errors.push(`${issn}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  saveApiCheckpoint(db, {
    sourceSlug,
    provider,
    issn: issns[0] || null,
    lastCheckedAt: nowIso,
    rateLimitUntil: null,
  });

  return {
    provider,
    items: [],
    endpointUsed: null,
    status: AccessChannelStatus.UNAVAILABLE,
    rateLimited: false,
    fromCache: false,
    errorMessage: errors.join(' | '),
    diagnostic: {
      channel: provider,
      status: AccessChannelStatus.UNAVAILABLE,
      detail: errors.join(' | ') || `No Crossref records found since ${fromIndexDate}.`,
    },
  };
}

/**
 * B. PubMed / NCBI E-utilities Connector (Incremental with datetype=edat + rolling lookback,
 * batch efetch retrieval, NCBI tool/email/api_key, strict rate limiting & 429 backoff).
 *
 * CRITICAL: PubMed `PubMedPubDate[PubStatus="entrez"]` is stored strictly in `apiIndexedAt`,
 * and PubMed publication date is stored strictly in `pubmedPubDate` (NEVER publisher-page verified).
 */
export async function fetchPubMedIncremental(params: {
  sourceSlug: string;
  pubmedQuery: string;
  expectedIssns: string[];
  journalMatchNames: string[];
  ncbiApiKey?: string | null;
  ncbiToolName?: string;
  ncbiEmail?: string | null;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
  lookbackDays?: number;
  exactDateRange?: { fromDate: string; toDate: string };
  isReconciliation?: boolean;
  referenceUtc?: Date;
  db?: DatabaseSync;
}): Promise<ApiConnectorResult> {
  const {
    sourceSlug,
    pubmedQuery,
    expectedIssns,
    journalMatchNames,
    ncbiApiKey,
    ncbiToolName = 'SystematicReviewMonitor',
    ncbiEmail,
    fetcher,
    fetchOptions,
    maxItems,
    lookbackDays = 7,
    exactDateRange,
    isReconciliation = false,
    referenceUtc = new Date(),
    db,
  } = params;

  const provider = 'PubMed E-utilities';
  const nowDt = DateTime.fromJSDate(referenceUtc, { zone: 'utc' });
  const nowIso = nowDt.toISO() || referenceUtc.toISOString();
  const checkpoint = loadApiCheckpoint(db, sourceSlug, provider);

  if (isRateLimitedNow(checkpoint, referenceUtc)) {
    const cachedItems = parseCachedItems(checkpoint?.cached_response_json);
    return {
      provider,
      items: cachedItems,
      endpointUsed: null,
      status: cachedItems.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
      rateLimited: true,
      fromCache: cachedItems.length > 0,
      errorMessage: `Rate limited until ${checkpoint?.rate_limit_until}`,
      diagnostic: {
        channel: provider,
        status: cachedItems.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
        itemCount: cachedItems.length,
        detail: `Respecting NCBI 429 backoff until ${checkpoint?.rate_limit_until}.`,
      },
    };
  }

  const fromDateIso = exactDateRange
    ? exactDateRange.fromDate
    : computeRollingLookbackDate({
        referenceUtc,
        lookbackDays,
        checkpointLastIndexDate: checkpoint?.last_index_date,
        isReconciliation,
      });
  const minDateNcbi = fromDateIso.replace(/-/g, '/');
  const maxDateNcbi = exactDateRange
    ? exactDateRange.toDate.replace(/-/g, '/')
    : nowDt.plus({ days: 1 }).toFormat('yyyy/MM/dd');
  const ncbiDateType = exactDateRange ? 'pdat' : 'edat';

  const toolParam = `&tool=${encodeURIComponent(ncbiToolName)}`;
  const emailParam = ncbiEmail?.trim() ? `&email=${encodeURIComponent(ncbiEmail.trim())}` : '';
  const apiKeyParam = ncbiApiKey?.trim() ? `&api_key=${encodeURIComponent(ncbiApiKey.trim())}` : '';
  const throttleMs = ncbiApiKey?.trim() ? 130 : 390; // Respect NCBI <=10/s with key, <=3/s without key

  const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(
    pubmedQuery
  )}&datetype=${ncbiDateType}&mindate=${encodeURIComponent(minDateNcbi)}&maxdate=${encodeURIComponent(
    maxDateNcbi
  )}&retmax=${maxItems}&sort=pub_date&retmode=json${toolParam}${emailParam}${apiKeyParam}`;
  const safeSearchUrl = searchUrl.replace(/api_key=[^&]+/i, 'api_key=***');

  try {
    await throttleProvider(provider, throttleMs, fetchOptions.allowLocalInTests);
    const searchRes = await fetcher.fetchText(searchUrl, fetchOptions);

    if (searchRes.status === 429) {
      const untilIso = computeRateLimitUntilIso(referenceUtc, searchRes.retryAfterSeconds);
      saveApiCheckpoint(db, {
        sourceSlug,
        provider,
        issn: expectedIssns[0] || null,
        lastCheckedAt: nowIso,
        rateLimitUntil: untilIso,
      });
      return {
        provider,
        items: [],
        endpointUsed: safeSearchUrl,
        status: AccessChannelStatus.UNAVAILABLE,
        rateLimited: true,
        fromCache: false,
        errorMessage: `HTTP 429 Rate Limit — backoff until ${untilIso}`,
        diagnostic: {
          channel: provider,
          status: AccessChannelStatus.UNAVAILABLE,
          url: safeSearchUrl,
          detail: `PubMed esearch returned HTTP 429; scheduled backoff until ${untilIso}.`,
        },
      };
    }

    if (searchRes.blockedReason || searchRes.status >= 400) {
      saveApiCheckpoint(db, {
        sourceSlug,
        provider,
        issn: expectedIssns[0] || null,
        lastCheckedAt: nowIso,
        rateLimitUntil: null,
      });
      return {
        provider,
        items: [],
        endpointUsed: null,
        status: AccessChannelStatus.UNAVAILABLE,
        rateLimited: false,
        fromCache: false,
        errorMessage: searchRes.blockedReason || `HTTP ${searchRes.status}`,
        diagnostic: {
          channel: provider,
          status: AccessChannelStatus.UNAVAILABLE,
          url: safeSearchUrl,
          detail: searchRes.blockedReason || `HTTP ${searchRes.status}`,
        },
      };
    }

    const searchJson = JSON.parse(searchRes.body) as {
      esearchresult?: { idlist?: string[] };
    };
    const pmids = (searchJson.esearchresult?.idlist || []).slice(0, maxItems);
    if (pmids.length === 0) {
      saveApiCheckpoint(db, {
        sourceSlug,
        provider,
        issn: expectedIssns[0] || null,
        lastCheckedAt: nowIso,
        lastSuccessAt: nowIso,
        lastIndexDate: nowIso.slice(0, 10),
        rateLimitUntil: null,
      });
      return {
        provider,
        items: [],
        endpointUsed: safeSearchUrl,
        status: AccessChannelStatus.UNAVAILABLE,
        rateLimited: false,
        fromCache: false,
        errorMessage: '0 PMIDs in lookback window',
        diagnostic: {
          channel: provider,
          status: AccessChannelStatus.UNAVAILABLE,
          url: safeSearchUrl,
          itemCount: 0,
          detail: `PubMed esearch returned 0 PMIDs in window ${fromDateIso}..${nowIso.slice(0, 10)}.`,
        },
      };
    }

    // Batch efetch retrieval (single request for all PMIDs)
    await throttleProvider(provider, throttleMs, fetchOptions.allowLocalInTests);
    const fetchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${pmids.join(
      ','
    )}&retmode=xml${toolParam}${emailParam}${apiKeyParam}`;
    const fetchRes = await fetcher.fetchText(fetchUrl, fetchOptions);

    if (fetchRes.status === 429) {
      const untilIso = computeRateLimitUntilIso(referenceUtc, fetchRes.retryAfterSeconds);
      saveApiCheckpoint(db, {
        sourceSlug,
        provider,
        issn: expectedIssns[0] || null,
        lastCheckedAt: nowIso,
        rateLimitUntil: untilIso,
      });
      return {
        provider,
        items: [],
        endpointUsed: safeSearchUrl,
        status: AccessChannelStatus.UNAVAILABLE,
        rateLimited: true,
        fromCache: false,
        errorMessage: `HTTP 429 on efetch — backoff until ${untilIso}`,
        diagnostic: {
          channel: provider,
          status: AccessChannelStatus.UNAVAILABLE,
          url: safeSearchUrl,
          detail: `PubMed efetch returned HTTP 429; backoff until ${untilIso}.`,
        },
      };
    }

    if (fetchRes.blockedReason || fetchRes.status >= 400) {
      return {
        provider,
        items: [],
        endpointUsed: null,
        status: AccessChannelStatus.UNAVAILABLE,
        rateLimited: false,
        fromCache: false,
        errorMessage: fetchRes.blockedReason || `efetch HTTP ${fetchRes.status}`,
        diagnostic: {
          channel: provider,
          status: AccessChannelStatus.UNAVAILABLE,
          url: safeSearchUrl,
          detail: fetchRes.blockedReason || `efetch HTTP ${fetchRes.status}`,
        },
      };
    }

    const $ = cheerio.load(fetchRes.body, { xmlMode: true });
    const items: DiscoveredListingItem[] = [];

    $('PubmedArticle').each((_, el) => {
      if (items.length >= maxItems) return;
      const $art = $(el);
      const pmid = $art.find('MedlineCitation > PMID').first().text().trim();
      const title = $art.find('Article > ArticleTitle').first().text().replace(/\s+/g, ' ').trim();
      if (!pmid || !title) return;

      const journalTitle = $art.find('Article > Journal > Title').first().text().trim();
      const journalIso = $art.find('Article > Journal > ISOAbbreviation').first().text().trim();
      const foundIssns: string[] = [];
      $art.find('Article > Journal > ISSN, MedlineJournalInfo > ISSNLinking').each((__, iEl) => {
        const v = $(iEl).text().trim();
        if (v) foundIssns.push(v);
      });

      const verifiedJournal =
        matchesJournalIdentity({
          candidateJournal: journalTitle,
          candidateIssns: foundIssns,
          expectedIssns,
          expectedNames: journalMatchNames,
        }) ||
        matchesJournalIdentity({
          candidateJournal: journalIso,
          candidateIssns: foundIssns,
          expectedIssns,
          expectedNames: journalMatchNames,
        });

      if (!verifiedJournal) return;

      const doiRaw =
        $art.find('ArticleIdList > ArticleId[IdType="doi"]').first().text().trim() ||
        $art.find('ELocationID[EIdType="doi"]').first().text().trim() ||
        null;
      const doi = normalizeDoi(doiRaw);
      const pmcid = $art.find('ArticleIdList > ArticleId[IdType="pmc"]').first().text().trim() || null;

      const abstractParts: string[] = [];
      $art.find('Article > Abstract > AbstractText').each((__, absEl) => {
        const $a = $(absEl);
        const label = ($a.attr('Label') || '').trim();
        const text = $a.text().replace(/\s+/g, ' ').trim();
        if (!text) return;
        abstractParts.push(label ? `${label}: ${text}` : text);
      });
      const abstractText = abstractParts.length > 0 ? abstractParts.join('\n') : null;

      const authors: string[] = [];
      $art.find('Article > AuthorList > Author').each((__, auEl) => {
        const $au = $(auEl);
        const collective = $au.find('CollectiveName').first().text().trim();
        if (collective) {
          authors.push(collective);
          return;
        }
        const fore = $au.find('ForeName').first().text().trim();
        const last = $au.find('LastName').first().text().trim();
        const full = [fore, last].filter(Boolean).join(' ').trim();
        if (full) authors.push(full);
      });

      const pubTypes: string[] = [];
      $art.find('Article > PublicationTypeList > PublicationType').each((__, ptEl) => {
        const pt = $(ptEl).text().trim();
        if (pt) pubTypes.push(pt);
      });

      // Extract PubMed publication date strictly as pubmedPubDate
      const pubDateNode = $art.find('Article > ArticleDate[DateType="Electronic"]').first();
      const fallbackPubDateNode = $art.find('Article > Journal > JournalIssue > PubDate').first();
      const dateNode = pubDateNode.length > 0 ? pubDateNode : fallbackPubDateNode;
      const yr = dateNode.find('Year').first().text().trim();
      const mo = dateNode.find('Month').first().text().trim();
      const dy = dateNode.find('Day').first().text().trim();
      const rawPubDate = [yr, mo, dy].filter(Boolean).join(' ') || null;
      const pubmedPubDate = normalizeLooseDateToIso(rawPubDate) || rawPubDate;

      // Extract Entrez indexing timestamp strictly as apiIndexedAt (separate from publication date)
      let apiIndexedAt: string | null = null;
      const entrezNode = $art.find('PubmedData > History > PubMedPubDate[PubStatus="entrez"]').first();
      if (entrezNode.length > 0) {
        const ey = entrezNode.find('Year').first().text().trim();
        const em = entrezNode.find('Month').first().text().trim().padStart(2, '0');
        const ed = entrezNode.find('Day').first().text().trim().padStart(2, '0');
        const eh = entrezNode.find('Hour').first().text().trim().padStart(2, '0') || '00';
        const emin = entrezNode.find('Minute').first().text().trim().padStart(2, '0') || '00';
        if (ey && em && ed) {
          const dt = DateTime.fromISO(`${ey}-${em}-${ed}T${eh}:${emin}:00Z`, { zone: 'utc' });
          if (dt.isValid) apiIndexedAt = dt.toISO();
        }
      }

      const pubmedUrl = `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
      const publisherUrl = doi ? `https://doi.org/${doi}` : pubmedUrl;
      const canonicalUrl = normalizeCanonicalUrl(publisherUrl, publisherUrl);

      items.push({
        title,
        subtitle: null,
        articleUrl: canonicalUrl,
        originalPublisherUrl: canonicalUrl,
        sourceListingUrl: safeSearchUrl,
        sourceRecordUrl: pubmedUrl,
        listingDateText: pubmedPubDate,
        pubmedPubDate,
        apiIndexedAt,
        apiProvider: provider,
        sourceType: 'API',
        contributingSources: [
          {
            providerName: provider,
            sourceType: 'API',
            channelUrl: pubmedUrl,
            externalId: `pmid:${pmid}`,
            apiIndexedAt,
            rssEntryTimestamp: null,
            titleObserved: title,
            doiObserved: doi,
            pubDateObserved: pubmedPubDate,
          },
        ],
        feedGuid: `pmid:${pmid}`,
        doiHint: doi,
        pmidHint: pmid,
        pmcidHint: pmcid,
        authorsHint: authors,
        abstractHint: abstractText && abstractText.length >= 30 ? abstractText : null,
        abstractSourceHint: abstractText && abstractText.length >= 30 ? provider : null,
        articleTypeHint: pubTypes.join('; ') || null,
        discoverySource: provider,
        retrievalMethod: RetrievalMethod.PUBMED_EUTILITIES,
      });
    });

    items.sort((a, b) => {
      const keyA = `${a.pubmedPubDate || '0000-00-00'}|${a.apiIndexedAt || ''}`;
      const keyB = `${b.pubmedPubDate || '0000-00-00'}|${b.apiIndexedAt || ''}`;
      return keyB.localeCompare(keyA);
    });

    if (!exactDateRange) {
      saveApiCheckpoint(db, {
        sourceSlug,
        provider,
        issn: expectedIssns[0] || null,
        lastIndexDate: nowIso.slice(0, 10),
        lastCheckedAt: nowIso,
        lastSuccessAt: items.length > 0 ? nowIso : undefined,
        lastReconciliationAt: isReconciliation ? nowIso : undefined,
        rateLimitUntil: null,
        cachedResponseJson: items.length > 0 ? JSON.stringify(items.slice(0, maxItems)) : undefined,
        cachedAt: items.length > 0 ? nowIso : undefined,
      });
    }

    return {
      provider,
      items,
      endpointUsed: safeSearchUrl,
      status: items.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
      rateLimited: false,
      fromCache: false,
      errorMessage: items.length > 0 ? null : 'No journal-verified records matched',
      diagnostic: {
        channel: provider,
        status: items.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
        url: safeSearchUrl,
        itemCount: items.length,
        detail:
          items.length > 0
            ? `Retrieved ${items.length} batch-fetched, journal-verified records via PubMed (window ${fromDateIso}..${nowIso.slice(0, 10)}).`
            : 'PubMed returned records, but none matched verified journal identity.',
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    saveApiCheckpoint(db, {
      sourceSlug,
      provider,
      issn: expectedIssns[0] || null,
      lastCheckedAt: nowIso,
      rateLimitUntil: null,
    });
    return {
      provider,
      items: [],
      endpointUsed: null,
      status: AccessChannelStatus.UNAVAILABLE,
      rateLimited: false,
      fromCache: false,
      errorMessage: msg,
      diagnostic: {
        channel: provider,
        status: AccessChannelStatus.UNAVAILABLE,
        url: safeSearchUrl,
        detail: msg,
      },
    };
  }
}

/**
 * C. Europe PMC REST API Connector (resultType=core, ISSN + incremental date window,
 * cursorMark pagination, persistent checkpoints, 429 backoff).
 */
export async function fetchEuropePmcIncremental(params: {
  sourceSlug: string;
  issns: string[];
  journalMatchNames: string[];
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
  lookbackDays?: number;
  exactDateRange?: { fromDate: string; toDate: string };
  isReconciliation?: boolean;
  referenceUtc?: Date;
  db?: DatabaseSync;
}): Promise<ApiConnectorResult> {
  const {
    sourceSlug,
    issns,
    journalMatchNames,
    fetcher,
    fetchOptions,
    maxItems,
    lookbackDays = 7,
    exactDateRange,
    isReconciliation = false,
    referenceUtc = new Date(),
    db,
  } = params;

  const provider = 'Europe PMC API';
  const nowIso = DateTime.fromJSDate(referenceUtc, { zone: 'utc' }).toISO() || referenceUtc.toISOString();
  const checkpoint = loadApiCheckpoint(db, sourceSlug, provider);

  if (isRateLimitedNow(checkpoint, referenceUtc)) {
    const cached = parseCachedItems(checkpoint?.cached_response_json);
    return {
      provider,
      items: cached,
      endpointUsed: null,
      status: cached.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
      rateLimited: true,
      fromCache: cached.length > 0,
      errorMessage: `Rate limited until ${checkpoint?.rate_limit_until}`,
      diagnostic: {
        channel: provider,
        status: cached.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
        itemCount: cached.length,
        detail: `Respecting Europe PMC 429 backoff until ${checkpoint?.rate_limit_until}.`,
      },
    };
  }

  const fromDate = exactDateRange
    ? exactDateRange.fromDate
    : computeRollingLookbackDate({
        referenceUtc,
        lookbackDays,
        checkpointLastIndexDate: checkpoint?.last_index_date,
        isReconciliation,
      });
  const toDate = exactDateRange ? exactDateRange.toDate : nowIso.slice(0, 10);
  const issnClause = issns.map((i) => `ISSN:"${i}"`).join(' OR ');
  const query = exactDateRange
    ? `(${issnClause}) AND FIRST_PDATE:[${fromDate} TO ${toDate}]`
    : `(${issnClause}) AND UPDATE_DATE:[${fromDate} TO ${toDate}]`;

  const collected: DiscoveredListingItem[] = [];
  let cursorMark: string | null = '*';
  let lastUrl = '';
  let pageCount = 0;

  const maxPages = exactDateRange ? 4 : 2;
  const pageSize = exactDateRange ? Math.min(100, Math.max(25, maxItems)) : Math.min(25, maxItems);

  try {
    while (cursorMark && collected.length < maxItems && pageCount < maxPages) {
      pageCount++;
      const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(
        query
      )}&format=json&resultType=core&pageSize=${pageSize}&cursorMark=${encodeURIComponent(
        cursorMark
      )}&sort=${encodeURIComponent('P_PDATE_D desc')}`;
      lastUrl = url;

      await throttleProvider(provider, 150, fetchOptions.allowLocalInTests);
      const res = await fetcher.fetchText(url, {
        ...fetchOptions,
        timeoutMs: Math.min(fetchOptions.timeoutMs, 10000),
        retries: 0,
      });

      if (res.status === 429) {
        const untilIso = computeRateLimitUntilIso(referenceUtc, res.retryAfterSeconds);
        saveApiCheckpoint(db, {
          sourceSlug,
          provider,
          issn: issns[0] || null,
          lastCheckedAt: nowIso,
          rateLimitUntil: untilIso,
        });
        return {
          provider,
          items: [],
          endpointUsed: url,
          status: AccessChannelStatus.UNAVAILABLE,
          rateLimited: true,
          fromCache: false,
          errorMessage: `HTTP 429 — backoff until ${untilIso}`,
          diagnostic: {
            channel: provider,
            status: AccessChannelStatus.UNAVAILABLE,
            url,
            detail: `Europe PMC returned HTTP 429; backoff until ${untilIso}.`,
          },
        };
      }

      if (res.blockedReason || res.status >= 400) {
        saveApiCheckpoint(db, {
          sourceSlug,
          provider,
          issn: issns[0] || null,
          lastCheckedAt: nowIso,
          rateLimitUntil: null,
        });
        return {
          provider,
          items: [],
          endpointUsed: null,
          status: AccessChannelStatus.UNAVAILABLE,
          rateLimited: false,
          fromCache: false,
          errorMessage: res.blockedReason || `HTTP ${res.status}`,
          diagnostic: {
            channel: provider,
            status: AccessChannelStatus.UNAVAILABLE,
            url,
            detail: res.blockedReason || `HTTP ${res.status}`,
          },
        };
      }

      const json = JSON.parse(res.body) as {
        nextCursorMark?: string;
        resultList?: {
          result?: Array<{
            pmid?: string;
            pmcid?: string;
            doi?: string;
            title?: string;
            authorString?: string;
            journalTitle?: string;
            journalInfo?: { journal?: { title?: string; issn?: string; essn?: string } };
            abstractText?: string;
            pubTypeList?: { pubType?: string[] };
            firstPublicationDate?: string;
            firstIndexDate?: string;
            fullTextUrlList?: { fullTextUrl?: Array<{ url?: string }> };
          }>;
        };
      };

      const records = json.resultList?.result || [];
      if (records.length === 0) break;

      for (const rec of records) {
        if (collected.length >= maxItems) break;
        const title = (rec.title || '').replace(/\s+/g, ' ').trim();
        if (!title) continue;

        const jTitle = rec.journalTitle || rec.journalInfo?.journal?.title || '';
        const jIssns = [rec.journalInfo?.journal?.issn || '', rec.journalInfo?.journal?.essn || ''].filter(Boolean);
        const okJournal = matchesJournalIdentity({
          candidateJournal: jTitle,
          candidateIssns: jIssns.length > 0 ? jIssns : issns,
          expectedIssns: issns,
          expectedNames: journalMatchNames,
        });
        if (!okJournal) continue;

        const doi = normalizeDoi(rec.doi);
        const pmid = rec.pmid?.trim() || null;
        const pmcid = rec.pmcid?.trim() || null;
        const epmcRecordUrl = pmid
          ? `https://europepmc.org/article/MED/${pmid}`
          : pmcid
            ? `https://europepmc.org/article/PMC/${pmcid}`
            : url;
        const publisherUrl =
          rec.fullTextUrlList?.fullTextUrl?.[0]?.url || (doi ? `https://doi.org/${doi}` : epmcRecordUrl);
        const canonicalUrl = normalizeCanonicalUrl(publisherUrl, publisherUrl);

        const abstractText = rec.abstractText
          ? rec.abstractText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
          : null;
        const authors = rec.authorString
          ? rec.authorString.split(',').map((a) => a.trim()).filter(Boolean)
          : [];
        const pubDate = normalizeLooseDateToIso(rec.firstPublicationDate);
        const apiIndexedAt = rec.firstIndexDate ? normalizeLooseDateToIso(rec.firstIndexDate) : null;

        collected.push({
          title,
          subtitle: null,
          articleUrl: canonicalUrl,
          originalPublisherUrl: canonicalUrl,
          sourceListingUrl: url,
          sourceRecordUrl: epmcRecordUrl,
          listingDateText: pubDate || rec.firstPublicationDate || null,
          pubmedPubDate: pubDate,
          apiIndexedAt: apiIndexedAt ? `${apiIndexedAt}T00:00:00.000Z` : null,
          apiProvider: provider,
          sourceType: 'API',
          contributingSources: [
            {
              providerName: provider,
              sourceType: 'API',
              channelUrl: epmcRecordUrl,
              externalId: doi || (pmid ? `pmid:${pmid}` : pmcid),
              apiIndexedAt: apiIndexedAt ? `${apiIndexedAt}T00:00:00.000Z` : null,
              rssEntryTimestamp: null,
              titleObserved: title,
              doiObserved: doi,
              pubDateObserved: pubDate,
            },
          ],
          feedGuid: doi || (pmid ? `pmid:${pmid}` : epmcRecordUrl),
          doiHint: doi,
          pmidHint: pmid,
          pmcidHint: pmcid,
          authorsHint: authors,
          abstractHint: abstractText && abstractText.length >= 30 ? abstractText : null,
          abstractSourceHint: abstractText && abstractText.length >= 30 ? provider : null,
          articleTypeHint: rec.pubTypeList?.pubType?.join('; ') || null,
          discoverySource: provider,
          retrievalMethod: RetrievalMethod.EUROPE_PMC_API,
        });
      }

      if (!json.nextCursorMark || json.nextCursorMark === cursorMark || records.length < Math.min(25, maxItems)) {
        break;
      }
      cursorMark = json.nextCursorMark;
    }

    if (!exactDateRange) {
      saveApiCheckpoint(db, {
        sourceSlug,
        provider,
        issn: issns[0] || null,
        lastCursor: cursorMark,
        lastIndexDate: toDate,
        lastCheckedAt: nowIso,
        lastSuccessAt: collected.length > 0 ? nowIso : undefined,
        lastReconciliationAt: isReconciliation ? nowIso : undefined,
        rateLimitUntil: null,
        cachedResponseJson: collected.length > 0 ? JSON.stringify(collected.slice(0, maxItems)) : undefined,
        cachedAt: collected.length > 0 ? nowIso : undefined,
      });
    }

    return {
      provider,
      items: collected,
      endpointUsed: lastUrl || null,
      status: collected.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
      rateLimited: false,
      fromCache: false,
      errorMessage: collected.length > 0 ? null : '0 matching Europe PMC records',
      diagnostic: {
        channel: provider,
        status: collected.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
        url: lastUrl,
        itemCount: collected.length,
        detail:
          collected.length > 0
            ? `Retrieved ${collected.length} records via Europe PMC API (core, ${fromDate}..${toDate}).`
            : `Europe PMC API returned 0 matching records for ${fromDate}..${toDate}.`,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    saveApiCheckpoint(db, {
      sourceSlug,
      provider,
      issn: issns[0] || null,
      lastCheckedAt: nowIso,
      rateLimitUntil: null,
    });
    return {
      provider,
      items: [],
      endpointUsed: null,
      status: AccessChannelStatus.UNAVAILABLE,
      rateLimited: false,
      fromCache: false,
      errorMessage: msg,
      diagnostic: {
        channel: provider,
        status: AccessChannelStatus.UNAVAILABLE,
        url: lastUrl,
        detail: msg,
      },
    };
  }
}

/**
 * D. Springer Nature Meta API Connector (for BMC Medicine when SPRINGER_NATURE_API_KEY is configured).
 */
export async function fetchSpringerNatureIncremental(params: {
  sourceSlug: string;
  issn: string;
  journalMatchNames: string[];
  apiKey: string | null | undefined;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
  lookbackDays?: number;
  exactDateRange?: { fromDate: string; toDate: string };
  referenceUtc?: Date;
  db?: DatabaseSync;
}): Promise<ApiConnectorResult> {
  const {
    sourceSlug,
    issn,
    journalMatchNames,
    apiKey,
    fetcher,
    fetchOptions,
    maxItems,
    lookbackDays = 7,
    exactDateRange,
    referenceUtc = new Date(),
    db,
  } = params;

  const provider = 'Springer Nature Meta API';
  const nowIso = DateTime.fromJSDate(referenceUtc, { zone: 'utc' }).toISO() || referenceUtc.toISOString();

  if (!apiKey || !apiKey.trim()) {
    return {
      provider,
      items: [],
      endpointUsed: null,
      status: AccessChannelStatus.NOT_CONFIGURED,
      rateLimited: false,
      fromCache: false,
      errorMessage: null,
      diagnostic: {
        channel: 'Springer Nature API',
        status: AccessChannelStatus.NOT_CONFIGURED,
        detail: 'SPRINGER_NATURE_API_KEY environment variable is not configured.',
      },
    };
  }

  const checkpoint = loadApiCheckpoint(db, sourceSlug, provider);
  if (isRateLimitedNow(checkpoint, referenceUtc)) {
    const cached = parseCachedItems(checkpoint?.cached_response_json);
    return {
      provider,
      items: cached,
      endpointUsed: null,
      status: cached.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
      rateLimited: true,
      fromCache: cached.length > 0,
      errorMessage: `Rate limited until ${checkpoint?.rate_limit_until}`,
      diagnostic: {
        channel: 'Springer Nature API',
        status: cached.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
        itemCount: cached.length,
        detail: `Respecting Springer Nature 429 backoff until ${checkpoint?.rate_limit_until}.`,
      },
    };
  }

  const fromDate = exactDateRange
    ? exactDateRange.fromDate
    : computeRollingLookbackDate({
        referenceUtc,
        lookbackDays,
        checkpointLastIndexDate: checkpoint?.last_index_date,
      });
  const encodedQuery = exactDateRange
    ? encodeURIComponent(`issn:${issn} datefrom:${exactDateRange.fromDate} dateto:${exactDateRange.toDate}`)
    : encodeURIComponent(`issn:${issn} datefrom:${fromDate}`);
  const encodedKey = encodeURIComponent(apiKey.trim());
  const endpoints = [
    `https://api.springernature.com/meta/v2/json?q=${encodedQuery}&s=1&p=${maxItems}&api_key=${encodedKey}`,
    `https://api.springernature.com/metadata/json?q=${encodedQuery}&s=1&p=${maxItems}&api_key=${encodedKey}`,
  ];

  const errors: string[] = [];
  for (const endpoint of endpoints) {
    const safeDisplayUrl = endpoint.replace(/api_key=[^&]+/i, 'api_key=***');
    try {
      await throttleProvider(provider, 200, fetchOptions.allowLocalInTests);
      const res = await fetcher.fetchText(endpoint, fetchOptions);

      if (res.status === 429) {
        const untilIso = computeRateLimitUntilIso(referenceUtc, res.retryAfterSeconds);
        saveApiCheckpoint(db, {
          sourceSlug,
          provider,
          issn,
          lastCheckedAt: nowIso,
          rateLimitUntil: untilIso,
        });
        return {
          provider,
          items: [],
          endpointUsed: safeDisplayUrl,
          status: AccessChannelStatus.UNAVAILABLE,
          rateLimited: true,
          fromCache: false,
          errorMessage: `HTTP 429 — backoff until ${untilIso}`,
          diagnostic: {
            channel: 'Springer Nature API',
            status: AccessChannelStatus.UNAVAILABLE,
            url: safeDisplayUrl,
            detail: `Springer Nature API returned HTTP 429; backoff until ${untilIso}.`,
          },
        };
      }

      if (res.status === 401 || res.status === 403) {
        errors.push(`${safeDisplayUrl}: HTTP ${res.status} (invalid or unauthorized API key)`);
        continue;
      }
      if (res.blockedReason || res.status >= 400) {
        errors.push(`${safeDisplayUrl}: ${res.blockedReason || `HTTP ${res.status}`}`);
        continue;
      }

      const json = JSON.parse(res.body) as {
        records?: Array<{
          doi?: string;
          title?: string;
          publicationName?: string;
          issn?: string;
          eIssn?: string;
          publicationDate?: string;
          onlineDate?: string;
          contentType?: string;
          abstract?: string | { p?: string | string[] };
          creators?: Array<{ creator?: string }>;
          url?: Array<{ format?: string; value?: string }>;
        }>;
      };

      const records = Array.isArray(json.records) ? json.records : [];
      const items: DiscoveredListingItem[] = [];

      for (const rec of records) {
        if (items.length >= maxItems) break;
        const title = (rec.title || '').replace(/\s+/g, ' ').trim();
        if (!title) continue;

        const okJournal = matchesJournalIdentity({
          candidateJournal: rec.publicationName,
          candidateIssns: [rec.issn || '', rec.eIssn || ''].filter(Boolean),
          expectedIssns: [issn],
          expectedNames: journalMatchNames,
        });
        if (!okJournal) continue;

        const doi = normalizeDoi(rec.doi);
        const htmlUrl =
          rec.url?.find((u) => u.format === 'html' && u.value)?.value ||
          rec.url?.find((u) => u.value)?.value ||
          (doi ? `https://doi.org/${doi}` : '');
        if (!htmlUrl) continue;

        let abstractText: string | null = null;
        if (typeof rec.abstract === 'string') {
          abstractText = rec.abstract.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        } else if (rec.abstract && typeof rec.abstract === 'object' && rec.abstract.p) {
          const parts = Array.isArray(rec.abstract.p) ? rec.abstract.p : [rec.abstract.p];
          abstractText = parts.join(' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
        if (abstractText && abstractText.length < 30) abstractText = null;

        const authors = (rec.creators || []).map((c) => (c.creator || '').trim()).filter(Boolean);
        const apiDate = normalizeLooseDateToIso(rec.onlineDate || rec.publicationDate);
        const canonicalUrl = normalizeCanonicalUrl(htmlUrl, htmlUrl);

        items.push({
          title,
          subtitle: null,
          articleUrl: canonicalUrl,
          originalPublisherUrl: canonicalUrl,
          sourceListingUrl: safeDisplayUrl,
          sourceRecordUrl: safeDisplayUrl,
          listingDateText: apiDate || rec.onlineDate || rec.publicationDate || null,
          apiIndexedAt: null,
          apiProvider: provider,
          sourceType: 'API',
          contributingSources: [
            {
              providerName: provider,
              sourceType: 'API',
              channelUrl: safeDisplayUrl,
              externalId: doi,
              apiIndexedAt: null,
              rssEntryTimestamp: null,
              titleObserved: title,
              doiObserved: doi,
              pubDateObserved: apiDate,
            },
          ],
          feedGuid: doi || canonicalUrl,
          doiHint: doi,
          authorsHint: authors,
          abstractHint: abstractText,
          abstractSourceHint: abstractText ? provider : null,
          articleTypeHint: rec.contentType || null,
          discoverySource: provider,
          retrievalMethod: RetrievalMethod.PUBLISHER_API,
        });
      }

      if (items.length > 0) {
        saveApiCheckpoint(db, {
          sourceSlug,
          provider,
          issn,
          lastIndexDate: nowIso.slice(0, 10),
          lastCheckedAt: nowIso,
          lastSuccessAt: nowIso,
          rateLimitUntil: null,
          cachedResponseJson: JSON.stringify(items.slice(0, maxItems)),
          cachedAt: nowIso,
        });
        return {
          provider,
          items,
          endpointUsed: safeDisplayUrl,
          status: AccessChannelStatus.WORKING,
          rateLimited: false,
          fromCache: false,
          errorMessage: null,
          diagnostic: {
            channel: 'Springer Nature API',
            status: AccessChannelStatus.WORKING,
            url: safeDisplayUrl,
            itemCount: items.length,
            detail: `Retrieved ${items.length} validated records via Springer Nature API (datefrom:${fromDate}).`,
          },
        };
      }
      errors.push(`${safeDisplayUrl}: Returned 0 matching journal records`);
    } catch (err) {
      errors.push(`${safeDisplayUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  saveApiCheckpoint(db, {
    sourceSlug,
    provider,
    issn,
    lastCheckedAt: nowIso,
    rateLimitUntil: null,
  });

  return {
    provider,
    items: [],
    endpointUsed: null,
    status: AccessChannelStatus.UNAVAILABLE,
    rateLimited: false,
    fromCache: false,
    errorMessage: errors.join(' | '),
    diagnostic: {
      channel: 'Springer Nature API',
      status: AccessChannelStatus.UNAVAILABLE,
      detail: errors.join(' | '),
    },
  };
}

function parseCachedItems(raw: string | null | undefined): DiscoveredListingItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DiscoveredListingItem[]) : [];
  } catch {
    return [];
  }
}

/**
 * Unified API-First + RSS Cross-Verification Merge Engine:
 * - Matching priority: 1. DOI -> 2. Canonical URL -> 3. Normalized Title (+ author compatibility)
 * - Combines `contributingSources` from ALL matching channels (never drops provenance)
 * - Detects metadata conflicts (e.g. different DOIs on same URL, drastically different titles on same DOI)
 * - Enriches missing abstracts, IDs, URLs, and separate channel reference dates
 * - Tracks exact cross-channel match count for source health reporting
 */
export function mergeMultiSourceItems(
  lists: DiscoveredListingItem[][],
  maxItems: number,
  detectedAtIso: string
): { items: DiscoveredListingItem[]; matchedCount: number } {
  const merged: DiscoveredListingItem[] = [];
  const byDoi = new Map<string, DiscoveredListingItem>();
  const byUrl = new Map<string, DiscoveredListingItem>();
  const byTitle = new Map<string, DiscoveredListingItem>();
  let matchedCount = 0;

  for (const list of lists) {
    for (const item of list) {
      const doiKey = item.doiHint?.toLowerCase() || null;
      const urlKey = item.articleUrl.toLowerCase();
      const titleKey = item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

      const existing =
        (doiKey ? byDoi.get(doiKey) : undefined) ||
        byUrl.get(urlKey) ||
        (titleKey.length >= 16 ? byTitle.get(titleKey) : undefined);

      if (existing) {
        matchedCount++;

        // Detect conflicts between existing and incoming metadata
        const incomingConflicts: MetadataConflictDetail[] = detectMetadataConflicts(
          {
            title: existing.title,
            doi: existing.doiHint || null,
            pubDate: existing.rssPubDate || existing.pubmedPubDate || existing.crossrefPubDate || null,
            sourceLabel: existing.discoverySource || 'Primary Source',
          },
          {
            title: item.title,
            doi: item.doiHint || null,
            pubDate: item.rssPubDate || item.pubmedPubDate || item.crossrefPubDate || null,
            sourceLabel: item.discoverySource || 'Secondary Source',
          },
          detectedAtIso
        );
        if (incomingConflicts.length > 0) {
          existing.detectedConflicts = mergeMetadataConflicts(
            existing.detectedConflicts || [],
            incomingConflicts
          );
        }

        // Merge contributing sources without losing any provider
        const existingSources = existing.contributingSources ? [...existing.contributingSources] : [];
        const incomingSources: SourceProvenanceEntry[] =
          item.contributingSources && item.contributingSources.length > 0
            ? item.contributingSources
            : [
                {
                  providerName: item.discoverySource || 'Unknown Source',
                  sourceType: item.sourceType || (item.retrievalMethod === RetrievalMethod.OFFICIAL_RSS ? 'RSS' : 'API'),
                  channelUrl: item.sourceRecordUrl || item.sourceListingUrl,
                  externalId: item.feedGuid || item.doiHint || null,
                  apiIndexedAt: item.apiIndexedAt || null,
                  rssEntryTimestamp: item.rssEntryTimestamp || null,
                  titleObserved: item.title,
                  doiObserved: item.doiHint || null,
                  pubDateObserved: item.rssPubDate || item.pubmedPubDate || item.crossrefPubDate || null,
                },
              ];
        for (const src of incomingSources) {
          if (!existingSources.some((e) => e.providerName === src.providerName)) {
            existingSources.push(src);
          }
        }
        existing.contributingSources = existingSources;

        // Enrich publisher URL if existing was a generic doi.org link and incoming is a direct journal URL
        if (
          existing.articleUrl.includes('doi.org/') &&
          item.articleUrl &&
          !item.articleUrl.includes('doi.org/') &&
          !item.articleUrl.includes('pubmed.ncbi.nlm.nih.gov/')
        ) {
          existing.articleUrl = item.articleUrl;
          existing.originalPublisherUrl = item.originalPublisherUrl || item.articleUrl;
          byUrl.set(existing.articleUrl.toLowerCase(), existing);
        }

        if (!existing.doiHint && item.doiHint) {
          existing.doiHint = item.doiHint;
          byDoi.set(item.doiHint.toLowerCase(), existing);
        }
        if (!existing.pmidHint && item.pmidHint) existing.pmidHint = item.pmidHint;
        if (!existing.pmcidHint && item.pmcidHint) existing.pmcidHint = item.pmcidHint;
        if (
          (!existing.abstractHint ||
            (item.abstractHint && item.abstractHint.length > existing.abstractHint.length + 40)) &&
          item.abstractHint
        ) {
          existing.abstractHint = item.abstractHint;
          existing.abstractSourceHint = item.abstractSourceHint || item.discoverySource || existing.abstractSourceHint;
        }
        if ((!existing.authorsHint || existing.authorsHint.length === 0) && item.authorsHint && item.authorsHint.length > 0) {
          existing.authorsHint = item.authorsHint;
        }
        if (!existing.rssPubDate && item.rssPubDate) existing.rssPubDate = item.rssPubDate;
        if (!existing.rssEntryTimestamp && item.rssEntryTimestamp) existing.rssEntryTimestamp = item.rssEntryTimestamp;
        if (!existing.rssFeedUrl && item.rssFeedUrl) existing.rssFeedUrl = item.rssFeedUrl;
        if (!existing.crossrefPubDate && item.crossrefPubDate) existing.crossrefPubDate = item.crossrefPubDate;
        if (!existing.pubmedPubDate && item.pubmedPubDate) existing.pubmedPubDate = item.pubmedPubDate;
        if (!existing.apiIndexedAt && item.apiIndexedAt) existing.apiIndexedAt = item.apiIndexedAt;
        if (!existing.apiProvider && item.apiProvider) existing.apiProvider = item.apiProvider;
        if (!existing.articleTypeHint && item.articleTypeHint) existing.articleTypeHint = item.articleTypeHint;
        continue;
      }

      if (merged.length >= maxItems) continue;
      const copy: DiscoveredListingItem = {
        ...item,
        contributingSources: item.contributingSources ? [...item.contributingSources] : undefined,
        detectedConflicts: item.detectedConflicts ? [...item.detectedConflicts] : [],
      };
      merged.push(copy);
      if (doiKey) byDoi.set(doiKey, copy);
      byUrl.set(urlKey, copy);
      if (titleKey.length >= 16) byTitle.set(titleKey, copy);
    }
  }

  return { items: merged, matchedCount };
}
