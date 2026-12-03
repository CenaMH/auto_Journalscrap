import {
  DiscoverySourceType,
  MetadataConflictDetail,
  VerificationState,
} from '../../shared/types';
import { normalizeDoi } from '../extraction/metadata';

export interface SourceProvenanceEntry {
  providerName: string;
  sourceType: DiscoverySourceType;
  channelUrl: string | null;
  externalId: string | null;
  apiIndexedAt: string | null;
  rssEntryTimestamp: string | null;
  titleObserved: string | null;
  doiObserved: string | null;
  pubDateObserved: string | null;
}

export interface ConflictComparisonSide {
  title: string;
  doi: string | null;
  pubDate: string | null;
  sourceLabel: string;
}

function normalizeTitleWords(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

/**
 * Computes Jaccard word-set similarity in [0, 1] between two article titles.
 * Ignores punctuation, case, and short stopwords so formatting differences
 * between API and RSS do not trigger false-positive conflicts.
 */
export function computeTitleWordSimilarity(titleA: string, titleB: string): number {
  const wordsA = new Set(normalizeTitleWords(titleA));
  const wordsB = new Set(normalizeTitleWords(titleB));
  if (wordsA.size === 0 || wordsB.size === 0) return 1;
  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }
  const union = new Set([...wordsA, ...wordsB]).size;
  return union > 0 ? intersection / union : 1;
}

function extractYear(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const m = dateStr.match(/\b(19|20)\d{2}\b/);
  if (!m) return null;
  return Number.parseInt(m[0], 10);
}

/**
 * Detects genuine metadata conflicts across two observations of the same article
 * (e.g., API vs RSS or Crossref vs PubMed):
 *  - Conflicting DOIs on the same URL/article
 *  - Significantly different titles (word similarity < 0.45) for the same DOI/URL
 *  - Publication years differing by more than 1 year (allowing Dec/Jan online-vs-issue rollover)
 */
export function detectMetadataConflicts(
  existing: ConflictComparisonSide,
  incoming: ConflictComparisonSide,
  detectedAtIso: string
): MetadataConflictDetail[] {
  const conflicts: MetadataConflictDetail[] = [];

  const existingDoi = normalizeDoi(existing.doi);
  const incomingDoi = normalizeDoi(incoming.doi);
  if (existingDoi && incomingDoi && existingDoi !== incomingDoi) {
    conflicts.push({
      field: 'doi',
      existingValue: existingDoi,
      incomingValue: incomingDoi,
      existingSource: existing.sourceLabel,
      incomingSource: incoming.sourceLabel,
      detectedAt: detectedAtIso,
    });
  }

  if (existing.title && incoming.title) {
    const similarity = computeTitleWordSimilarity(existing.title, incoming.title);
    if (similarity < 0.45) {
      conflicts.push({
        field: 'title',
        existingValue: existing.title,
        incomingValue: incoming.title,
        existingSource: existing.sourceLabel,
        incomingSource: incoming.sourceLabel,
        detectedAt: detectedAtIso,
      });
    }
  }

  const existingYear = extractYear(existing.pubDate);
  const incomingYear = extractYear(incoming.pubDate);
  if (existingYear !== null && incomingYear !== null && Math.abs(existingYear - incomingYear) > 1) {
    conflicts.push({
      field: 'publication_year',
      existingValue: String(existingYear),
      incomingValue: String(incomingYear),
      existingSource: existing.sourceLabel,
      incomingSource: incoming.sourceLabel,
      detectedAt: detectedAtIso,
    });
  }

  return conflicts;
}

/**
 * Computes the unified VerificationState from all recorded discovery sources
 * and any detected metadata conflicts.
 */
export function computeVerificationState(params: {
  sources: Array<{ sourceType: DiscoverySourceType; providerName: string }>;
  hasMetadataConflict: boolean;
  requiresManualVerification?: boolean;
}): VerificationState {
  if (params.hasMetadataConflict) {
    return VerificationState.SOURCE_METADATA_CONFLICT;
  }
  if (params.requiresManualVerification) {
    return VerificationState.MANUAL_VERIFICATION_REQUIRED;
  }

  const distinctApiProviders = new Set<string>();
  let hasRss = false;

  for (const s of params.sources) {
    if (s.sourceType === 'API') {
      distinctApiProviders.add(s.providerName.trim().toLowerCase());
    } else if (s.sourceType === 'RSS') {
      hasRss = true;
    }
  }

  if (distinctApiProviders.size > 0 && hasRss) {
    return VerificationState.API_AND_RSS_MATCHED;
  }
  if (distinctApiProviders.size >= 2) {
    return VerificationState.MULTIPLE_API_SOURCES_MATCHED;
  }
  if (distinctApiProviders.size === 1) {
    return VerificationState.API_DISCOVERED;
  }
  if (hasRss) {
    return VerificationState.RSS_ONLY;
  }

  return VerificationState.API_DISCOVERED;
}

/**
 * Deduplicates conflict records by field + existingValue + incomingValue.
 */
export function mergeMetadataConflicts(
  existing: MetadataConflictDetail[],
  incoming: MetadataConflictDetail[]
): MetadataConflictDetail[] {
  const map = new Map<string, MetadataConflictDetail>();
  for (const c of [...existing, ...incoming]) {
    const key = `${c.field}::${c.existingValue}::${c.incomingValue}`;
    if (!map.has(key)) {
      map.set(key, c);
    }
  }
  return Array.from(map.values());
}
