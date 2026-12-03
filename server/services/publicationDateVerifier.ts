import { DateTime } from 'luxon';
import {
  DateVerificationStatus,
  ExtractedDateRecord,
  MetadataConflictDetail,
} from '../../shared/types';
import { HttpFetchOptions, HttpFetcher } from '../scrapers/base';
import { resolveCrossrefWorkDates } from '../scrapers/apiConnectors';

export type DateSignalSource =
  | 'PUBLISHER_PAGE'
  | 'PUBMED_ELECTRONIC'
  | 'EUROPE_PMC'
  | 'CROSSREF_ONLINE'
  | 'RSS_FEED'
  | 'CROSSREF_CREATED'
  | 'CROSSREF_FALLBACK';

export type DateConsensusConfidence = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNVERIFIED';

export interface PublicationDateSignal {
  source: DateSignalSource;
  label: string;
  date: string; // YYYY-MM-DD, YYYY-MM, or YYYY
  timestampUtc?: string | null;
  isPrintOrIssueOnly?: boolean;
}

export interface PublicationDateConsensusResult {
  /** Best authoritative publication date (YYYY-MM-DD preferred, or YYYY-MM / YYYY) */
  bestPublicationDate: string | null;
  /** Primary source that established bestPublicationDate */
  bestSource: DateSignalSource | null;
  /** Confidence level based on source authority and cross-source agreement */
  confidence: DateConsensusConfidence;
  /** Number of independent scholarly sources agreeing on the resolved date (within ±1 day) */
  agreeingSourcesCount: number;
  /** List of agreeing source labels */
  agreeingSources: string[];
  /** True when a later print/issue re-deposit date was detected and rejected */
  printIssueRedepositDetected: boolean;
  /** Human-readable explanation of how the publication date was verified */
  verificationSummary: string;
  /** Structured discrepancy conflict if Tier 1/2 sources disagree by > 1 day */
  conflict: MetadataConflictDetail | null;
  /** Normalized date audit records for transparency in article detail modal */
  auditRecords: ExtractedDateRecord[];
}

function normalizeDateToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const full = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (full) return `${full[1]}-${full[2]}-${full[3]}`;
  const ym = trimmed.match(/^(\d{4})-(\d{2})$/);
  if (ym) return `${ym[1]}-${ym[2]}`;
  const y = trimmed.match(/^(\d{4})$/);
  if (y) return y[1];
  return null;
}

function isFullDate(d: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(d);
}

function daysBetween(earlierIso: string, laterIso: string): number {
  const a = DateTime.fromISO(earlierIso, { zone: 'utc' });
  const b = DateTime.fromISO(laterIso, { zone: 'utc' });
  if (!a.isValid || !b.isValid) return 0;
  return b.diff(a, 'days').days;
}

const SOURCE_PRIORITY: Record<DateSignalSource, number> = {
  PUBLISHER_PAGE: 100,
  PUBMED_ELECTRONIC: 85,
  EUROPE_PMC: 82,
  CROSSREF_ONLINE: 80,
  RSS_FEED: 70,
  CROSSREF_CREATED: 60,
  CROSSREF_FALLBACK: 40,
};

/**
 * Pure multi-source consensus resolver for scientific article publication dates.
 *
 * Scientific accuracy rules:
 * 1. Full YYYY-MM-DD dates always supersede ambiguous month-only (YYYY-MM) or year-only (YYYY) dates.
 * 2. Publisher Article Page Online Date has highest authority UNLESS contradicted by an earlier
 *    immutable scholarly electronic/DOI-creation record > 14 days older (e.g. page switched to print issue date).
 * 3. Print-issue re-deposit protection: if a fallback/print date (e.g. 2026-12-01) is > 7 days later
 *    than an electronic date (PubMed Epub, Europe PMC firstPublicationDate) or Crossref immutable `created`
 *    date (e.g. 2026-09-02), the later print date is rejected and flagged.
 * 4. Multi-source agreement (±1 calendar day for timezone offsets) upgrades confidence to HIGH.
 * 5. Genuine disagreements (> 1 day) among authoritative sources are preserved as a conflict note.
 */
export function resolveConsensusPublicationDate(params: {
  publisherPubDate?: string | null;
  publisherDateVerified?: boolean;
  pubmedPubDate?: string | null;
  europePmcPubDate?: string | null;
  crossrefOnlineDate?: string | null;
  crossrefCreatedDate?: string | null;
  crossrefFallbackDate?: string | null;
  rssPubDate?: string | null;
}): PublicationDateConsensusResult {
  const signals: PublicationDateSignal[] = [];

  const addSignal = (
    source: DateSignalSource,
    label: string,
    rawDate: string | null | undefined,
    isPrintOrIssueOnly = false
  ) => {
    const norm = normalizeDateToken(rawDate);
    if (!norm) return;
    signals.push({ source, label, date: norm, isPrintOrIssueOnly });
  };

  if (params.publisherPubDate) {
    addSignal(
      params.publisherDateVerified !== false ? 'PUBLISHER_PAGE' : 'CROSSREF_FALLBACK',
      'Publisher Article Page',
      params.publisherPubDate
    );
  }
  addSignal('PUBMED_ELECTRONIC', 'PubMed Electronic Date', params.pubmedPubDate);
  addSignal('EUROPE_PMC', 'Europe PMC First Publication Date', params.europePmcPubDate);
  addSignal('CROSSREF_ONLINE', 'Crossref Online Date', params.crossrefOnlineDate);
  addSignal('RSS_FEED', 'Official RSS Feed', params.rssPubDate);
  addSignal('CROSSREF_CREATED', 'Crossref DOI Created Date', params.crossrefCreatedDate);
  addSignal('CROSSREF_FALLBACK', 'Crossref Issue/Print Date', params.crossrefFallbackDate, true);

  if (signals.length === 0) {
    return {
      bestPublicationDate: null,
      bestSource: null,
      confidence: 'UNVERIFIED',
      agreeingSourcesCount: 0,
      agreeingSources: [],
      printIssueRedepositDetected: false,
      verificationSummary: 'No publication date signal available from publisher or scholarly APIs.',
      conflict: null,
      auditRecords: [],
    };
  }

  const fullSignals = signals.filter((s) => isFullDate(s.date));
  let printIssueRedepositDetected = false;

  // Detect earliest credible electronic/registration anchor among full dates
  const electronicOrCreatedFull = fullSignals.filter(
    (s) =>
      s.source === 'PUBMED_ELECTRONIC' ||
      s.source === 'EUROPE_PMC' ||
      s.source === 'CROSSREF_ONLINE' ||
      s.source === 'CROSSREF_CREATED'
  );
  const earliestAnchor = electronicOrCreatedFull.reduce<PublicationDateSignal | null>(
    (min, cur) => (!min || cur.date < min.date ? cur : min),
    null
  );

  // Filter out print-issue re-deposit outliers:
  // - Any CROSSREF_FALLBACK / RSS_FEED date > 7 days later than earliestAnchor
  // - Any PUBLISHER_PAGE / CROSSREF_ONLINE date > 14 days later than earliestAnchor
  const validFullSignals: PublicationDateSignal[] = [];
  for (const sig of fullSignals) {
    if (earliestAnchor && sig !== earliestAnchor) {
      const gap = daysBetween(earliestAnchor.date, sig.date);
      if ((sig.source === 'CROSSREF_FALLBACK' || sig.source === 'RSS_FEED') && gap > 7) {
        printIssueRedepositDetected = true;
        continue;
      }
      if ((sig.source === 'PUBLISHER_PAGE' || sig.source === 'CROSSREF_ONLINE') && gap > 14) {
        printIssueRedepositDetected = true;
        continue;
      }
    }
    validFullSignals.push(sig);
  }

  // Also flag month-only fallback if earliest full electronic/created date is in an earlier month
  const monthOnlyFallbacks = signals.filter((s) => /^\d{4}-\d{2}$/.test(s.date));
  if (earliestAnchor && monthOnlyFallbacks.length > 0) {
    for (const m of monthOnlyFallbacks) {
      if (earliestAnchor.date < `${m.date}-01`) {
        printIssueRedepositDetected = true;
      }
    }
  }

  // Pick winning signal: prefer full dates over partial dates, then highest authority priority
  let winner: PublicationDateSignal;
  if (validFullSignals.length > 0) {
    // Check if multiple independent Tier 1/2 sources agree on an exact date (majority consensus)
    const ranked = [...validFullSignals].sort((a, b) => {
      const prioDiff = SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source];
      if (prioDiff !== 0) return prioDiff;
      return a.date.localeCompare(b.date); // tie-break: earlier date (Online First before print)
    });
    winner = ranked[0];
  } else {
    // Only partial (YYYY-MM or YYYY) dates exist
    const partialRanked = [...signals].sort((a, b) => {
      if (b.date.length !== a.date.length) return b.date.length - a.date.length;
      return SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source];
    });
    winner = partialRanked[0];
  }

  // Count independent agreeing sources (within ±1 calendar day for UTC/EST timezone shift)
  const agreeingSet = new Set<string>();
  const disagreeingAuthoritative: PublicationDateSignal[] = [];

  for (const sig of signals) {
    if (isFullDate(winner.date) && isFullDate(sig.date)) {
      const diff = Math.abs(daysBetween(winner.date, sig.date));
      if (diff <= 1) {
        agreeingSet.add(sig.label);
      } else if (
        sig.source !== 'CROSSREF_FALLBACK' &&
        sig.source !== 'CROSSREF_CREATED' &&
        !printIssueRedepositDetected
      ) {
        disagreeingAuthoritative.push(sig);
      }
    } else if (sig.date === winner.date) {
      agreeingSet.add(sig.label);
    }
  }

  const agreeingSources = Array.from(agreeingSet);
  const agreeingSourcesCount = agreeingSources.length;

  // Build conflict detail if print-issue re-deposit OR authoritative source mismatch occurred
  let conflict: MetadataConflictDetail | null = null;
  const detectedAt = DateTime.utc().toISO() || new Date().toISOString();
  if (printIssueRedepositDetected) {
    const rejectedSignals = signals.filter((s) => s.date !== winner.date);
    const firstRejected = rejectedSignals[0];
    const rejectedDates = rejectedSignals.map((s) => `${s.label}: ${s.date}`);
    conflict = {
      field: 'publication_date',
      existingValue: winner.date,
      incomingValue: firstRejected ? firstRejected.date : winner.date,
      existingSource: winner.label,
      incomingSource: firstRejected ? firstRejected.label : 'Print/Issue Metadata',
      detectedAt,
      note: `Print/issue re-deposit detected; resolved to original publication date ${winner.date} (${winner.label}) instead of later issue metadata (${rejectedDates.join(', ')}).`,
    };
  } else if (disagreeingAuthoritative.length > 0) {
    const firstDisagree = disagreeingAuthoritative[0];
    conflict = {
      field: 'publication_date',
      existingValue: winner.date,
      incomingValue: firstDisagree.date,
      existingSource: winner.label,
      incomingSource: firstDisagree.label,
      detectedAt,
      note: `Publication date differs across sources (${winner.label}: ${winner.date} vs ${disagreeingAuthoritative
        .map((d) => `${d.label}: ${d.date}`)
        .join(', ')}).`,
    };
  }

  let confidence: DateConsensusConfidence = 'LOW';
  if (isFullDate(winner.date)) {
    if (
      (winner.source === 'PUBLISHER_PAGE' && disagreeingAuthoritative.length === 0) ||
      agreeingSourcesCount >= 2
    ) {
      confidence = 'HIGH';
    } else if (
      winner.source === 'PUBMED_ELECTRONIC' ||
      winner.source === 'EUROPE_PMC' ||
      winner.source === 'CROSSREF_ONLINE' ||
      winner.source === 'RSS_FEED'
    ) {
      confidence = 'MEDIUM';
    } else {
      confidence = 'LOW';
    }
  } else {
    confidence = 'LOW';
  }

  const verificationSummary = printIssueRedepositDetected
    ? `Verified original Online First date ${winner.date} via ${winner.label} (rejected later print-issue re-deposit).`
    : agreeingSourcesCount >= 2
      ? `Cross-verified publication date ${winner.date} across ${agreeingSourcesCount} independent sources (${agreeingSources.join(', ')}).`
      : `Resolved publication date ${winner.date} from ${winner.label} (${confidence} confidence).`;

  const auditRecords: ExtractedDateRecord[] = signals.map((s) => ({
    label: s.label,
    rawText: s.date,
    normalizedDate: s.date,
    timestampUtc: s.timestampUtc || null,
    hasExplicitTime: false,
    timezone: null,
    kind: s.isPrintOrIssueOnly ? 'print' : 'online',
    sourceMethod: 'api-consensus',
  }));

  return {
    bestPublicationDate: winner.date,
    bestSource: winner.source,
    confidence,
    agreeingSourcesCount,
    agreeingSources,
    printIssueRedepositDetected,
    verificationSummary,
    conflict,
    auditRecords,
  };
}

export interface LiveDateEnrichmentResult {
  europePmcPubDate: string | null;
  crossrefOnlineDate: string | null;
  crossrefCreatedDate: string | null;
  crossrefFallbackDate: string | null;
  crossrefCreatedDateTime: string | null;
  pmidFound: string | null;
  pmcidFound: string | null;
  abstractFound: string | null;
  consensus: PublicationDateConsensusResult;
}

/**
 * Performs live multi-source scholarly cross-verification of an article's publication date
 * using Europe PMC REST API (DOI lookup) and Crossref Works API (DOI lookup) when available,
 * then computes a consensus publication date via `resolveConsensusPublicationDate`.
 */
export async function verifyArticlePublicationDateMultiSource(params: {
  doi: string | null;
  pmid?: string | null;
  publisherPubDate?: string | null;
  dateVerificationStatus?: DateVerificationStatus;
  pubmedPubDate?: string | null;
  crossrefPubDate?: string | null;
  rssPubDate?: string | null;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  crossrefMailto?: string | null;
}): Promise<LiveDateEnrichmentResult> {
  const {
    doi,
    pmid,
    publisherPubDate,
    dateVerificationStatus,
    pubmedPubDate,
    crossrefPubDate,
    rssPubDate,
    fetcher,
    fetchOptions,
    crossrefMailto,
  } = params;

  let europePmcPubDate: string | null = null;
  let crossrefOnlineDate: string | null = null;
  let crossrefCreatedDate: string | null = null;
  let crossrefFallbackDate: string | null = null;
  let crossrefCreatedDateTime: string | null = null;
  let pmidFound: string | null = pmid || null;
  let pmcidFound: string | null = null;
  let abstractFound: string | null = null;

  const shortOptions: HttpFetchOptions = {
    ...fetchOptions,
    timeoutMs: Math.min(fetchOptions.timeoutMs || 8000, 7000),
    retries: 0,
  };

  // 1. Europe PMC exact DOI/PMID lookup (fast, free, gives exact firstPublicationDate & electronicPublicationDate)
  if (doi || pmid) {
    try {
      const q = doi ? `DOI:"${doi}"` : `EXT_ID:${pmid} AND SRC:MED`;
      const epmcUrl = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(
        q
      )}&format=json&resultType=core&pageSize=1`;
      const res = await fetcher.fetchText(epmcUrl, shortOptions);
      if (res.status === 200 && res.body) {
        const json = JSON.parse(res.body) as {
          resultList?: {
            result?: Array<{
              pmid?: string;
              pmcid?: string;
              firstPublicationDate?: string;
              electronicPublicationDate?: string;
              abstractText?: string;
            }>;
          };
        };
        const hit = json.resultList?.result?.[0];
        if (hit) {
          europePmcPubDate = normalizeDateToken(
            hit.electronicPublicationDate || hit.firstPublicationDate
          );
          if (!pmidFound && hit.pmid) pmidFound = String(hit.pmid);
          if (hit.pmcid) pmcidFound = String(hit.pmcid);
          if (hit.abstractText && hit.abstractText.trim().length >= 30) {
            abstractFound = hit.abstractText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          }
        }
      }
    } catch {
      // Non-fatal: continue with other signals
    }
  }

  // 2. Crossref Works DOI lookup (gets immutable `created` + `published-online` vs `published-print`)
  if (doi) {
    try {
      const mailto = crossrefMailto?.trim() ? `?mailto=${encodeURIComponent(crossrefMailto.trim())}` : '';
      const crUrl = `https://api.crossref.org/works/${encodeURIComponent(doi)}${mailto}`;
      const res = await fetcher.fetchText(crUrl, shortOptions);
      if (res.status === 200 && res.body) {
        const json = JSON.parse(res.body) as {
          message?: {
            'published-online'?: { 'date-parts'?: number[][] };
            'published-print'?: { 'date-parts'?: number[][] };
            published?: { 'date-parts'?: number[][] };
            issued?: { 'date-parts'?: number[][] };
            created?: { 'date-parts'?: number[][]; 'date-time'?: string };
            indexed?: { 'date-parts'?: number[][]; 'date-time'?: string };
          };
        };
        const work = json.message;
        if (work) {
          const fmt = (p?: number[]) =>
            p && p.length >= 3
              ? `${p[0]}-${String(p[1]).padStart(2, '0')}-${String(p[2]).padStart(2, '0')}`
              : p && p.length === 2
                ? `${p[0]}-${String(p[1]).padStart(2, '0')}`
                : p && p.length === 1
                  ? String(p[0])
                  : null;
          crossrefOnlineDate = fmt(work['published-online']?.['date-parts']?.[0]);
          crossrefCreatedDate =
            fmt(work.created?.['date-parts']?.[0]) ||
            (work.created?.['date-time'] ? work.created['date-time'].slice(0, 10) : null);
          crossrefCreatedDateTime = work.created?.['date-time'] || null;
          const resolved = resolveCrossrefWorkDates(work);
          crossrefFallbackDate = resolved.isPrintIssueRedeposit
            ? fmt(work.published?.['date-parts']?.[0] || work['published-print']?.['date-parts']?.[0])
            : resolved.crossrefPubDate;
        }
      }
    } catch {
      // Non-fatal: continue with remaining signals
    }
  }

  const consensus = resolveConsensusPublicationDate({
    publisherPubDate,
    publisherDateVerified:
      dateVerificationStatus === DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE,
    pubmedPubDate,
    europePmcPubDate,
    crossrefOnlineDate,
    crossrefCreatedDate,
    crossrefFallbackDate: crossrefFallbackDate || (!crossrefOnlineDate ? crossrefPubDate : null),
    rssPubDate,
  });

  return {
    europePmcPubDate,
    crossrefOnlineDate,
    crossrefCreatedDate,
    crossrefFallbackDate,
    crossrefCreatedDateTime,
    pmidFound,
    pmcidFound,
    abstractFound,
    consensus,
  };
}
