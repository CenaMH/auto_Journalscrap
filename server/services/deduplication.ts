import { DatabaseSync } from 'node:sqlite';
import { normalizeCanonicalUrl, normalizeDoi } from '../extraction/metadata';

export interface DeduplicationCandidate {
  doi: string | null;
  canonicalUrl: string;
  title: string;
  journal: string;
  authors: string[];
}

export interface DeduplicationMatch {
  articleId: number;
  matchedBy: 'DOI' | 'CANONICAL_URL' | 'NORMALIZED_TITLE_JOURNAL_AUTHOR';
  metadataHash: string;
}

export function buildNormalizedTitleKey(title: string, journal: string, authors: string[]): string {
  const normTitle = title
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim();
  const normJournal = journal
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim();
  const firstAuthorLast = (authors[0] || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .pop() || '';
  return `${normTitle}||${normJournal}||${firstAuthorLast}`;
}

export function buildTitleOnlyKey(title: string, journal: string): string {
  const normTitle = title
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim();
  const normJournal = journal
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim();
  return `${normTitle}||${normJournal}||`;
}

/**
 * Finds an existing article using strict matching priority:
 *   1. DOI
 *   2. Canonical article URL
 *   3. Normalized title + journal + author information
 */
export function findExistingArticle(
  db: DatabaseSync,
  candidate: DeduplicationCandidate
): DeduplicationMatch | null {
  const doi = normalizeDoi(candidate.doi);
  const canonicalUrl = normalizeCanonicalUrl(candidate.canonicalUrl, candidate.canonicalUrl);

  // Priority 1: DOI
  if (doi) {
    const row = db
      .prepare('SELECT id, metadata_hash FROM articles WHERE doi = ? LIMIT 1')
      .get(doi) as { id: number; metadata_hash: string } | undefined;
    if (row) {
      return { articleId: row.id, matchedBy: 'DOI', metadataHash: row.metadata_hash };
    }
  }

  // Priority 2: Canonical Article URL
  if (canonicalUrl) {
    const row = db
      .prepare('SELECT id, metadata_hash FROM articles WHERE canonical_url = ? LIMIT 1')
      .get(canonicalUrl) as { id: number; metadata_hash: string } | undefined;
    if (row) {
      return { articleId: row.id, matchedBy: 'CANONICAL_URL', metadataHash: row.metadata_hash };
    }
  }

  // Priority 3: Normalized Title + Journal + Author
  const titleKey = buildNormalizedTitleKey(candidate.title, candidate.journal, candidate.authors);
  const exactRow = db
    .prepare('SELECT id, metadata_hash FROM articles WHERE normalized_title_key = ? LIMIT 1')
    .get(titleKey) as { id: number; metadata_hash: string } | undefined;
  if (exactRow) {
    return {
      articleId: exactRow.id,
      matchedBy: 'NORMALIZED_TITLE_JOURNAL_AUTHOR',
      metadataHash: exactRow.metadata_hash,
    };
  }

  // Also check when one source lacks authors while title+journal match identically
  const prefix = buildTitleOnlyKey(candidate.title, candidate.journal);
  if (prefix.length > 12) {
    const fallbackRow = db
      .prepare('SELECT id, metadata_hash, normalized_title_key FROM articles WHERE normalized_title_key LIKE ? LIMIT 1')
      .get(`${prefix}%`) as { id: number; metadata_hash: string; normalized_title_key: string } | undefined;
    if (fallbackRow) {
      const existingAuthor = fallbackRow.normalized_title_key.split('||')[2] || '';
      const candidateAuthor = titleKey.split('||')[2] || '';
      if (!existingAuthor || !candidateAuthor || existingAuthor === candidateAuthor) {
        return {
          articleId: fallbackRow.id,
          matchedBy: 'NORMALIZED_TITLE_JOURNAL_AUTHOR',
          metadataHash: fallbackRow.metadata_hash,
        };
      }
    }
  }

  return null;
}
