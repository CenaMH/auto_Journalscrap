import { DateTime } from 'luxon';
import {
  ArticleSummaryDTO,
  CycleWindowInfo,
  DateVerificationStatus,
} from '../../shared/types';

export const TEHRAN_ZONE = 'Asia/Tehran';

export interface TehranClockSnapshot {
  tehranTime: string; // HH:mm
  tehranTimeWithSeconds: string; // HH:mm:ss
  tehranDateFa: string; // Persian-localized calendar date
  tehranDateIso: string; // YYYY-MM-DD in Asia/Tehran
  tehranDateShortEn: string; // e.g. Dec 01, 2026
}

export interface ScheduleDisplay {
  iranStartTime: string;
  iranEndTime: string;
  iranStartDate: string;
  iranEndDate: string;
  iranEndsNextDay: boolean;
  iranRangeCompact: string;
  iranGapRangeLabel: string;
  iranSummaryLine: string;
}

export interface TimeSincePublicationResult {
  isReliable: boolean;
  /** Formatted English phrase such as "Published 2 hours ago", or null when not reliably computable. */
  publishedAgoLabel: string | null;
  /** Clear explanation when exact publication time cannot be computed. */
  uncertaintyMessage: string | null;
  /** True when publisher page provided a verified date (even without time). */
  hasPublisherDate: boolean;
  /** True when only third-party reference dates (RSS/PubMed/Crossref) are present. */
  referenceDateInfo: { source: string; date: string } | null;
}

export interface DailyArticleGroup {
  dateKey: string; // YYYY-MM-DD in Asia/Tehran
  kind: 'today' | 'yesterday' | 'older';
  headerFa: string; // e.g. "امروز — ۱۰ آذر ۱۴۰۵" or "امروز — 2026-12-01"
  subDateEn: string; // e.g. "Dec 01, 2026"
  articles: ArticleSummaryDTO[];
  count: number;
}

function parseUtcNow(nowInput?: Date | string): DateTime {
  if (!nowInput) return DateTime.utc();
  if (nowInput instanceof Date) {
    const dt = DateTime.fromJSDate(nowInput, { zone: 'utc' });
    return dt.isValid ? dt : DateTime.utc();
  }
  const dt = DateTime.fromISO(nowInput, { zone: 'utc' });
  return dt.isValid ? dt : DateTime.utc();
}

function formatPersianCalendarDate(dt: DateTime): string {
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      timeZone: TEHRAN_ZONE,
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(dt.toJSDate());
  } catch {
    return dt.setZone(TEHRAN_ZONE).toFormat('yyyy-MM-dd');
  }
}

function formatShortEnglishDate(dt: DateTime, zone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      month: 'short',
      day: '2-digit',
      year: 'numeric',
    }).format(dt.toJSDate());
  } catch {
    return dt.setZone(zone).toFormat('yyyy-MM-dd');
  }
}

/**
 * Dynamically computes live Iran local clock and date (Asia/Tehran).
 */
export function getTehranClockSnapshot(nowInput?: Date | string): TehranClockSnapshot {
  const utc = parseUtcNow(nowInput);
  const tehran = utc.setZone(TEHRAN_ZONE);

  return {
    tehranTime: tehran.toFormat('HH:mm'),
    tehranTimeWithSeconds: tehran.toFormat('HH:mm:ss'),
    tehranDateFa: formatPersianCalendarDate(utc),
    tehranDateIso: tehran.toFormat('yyyy-MM-dd'),
    tehranDateShortEn: formatShortEnglishDate(utc, TEHRAN_ZONE),
  };
}

/**
 * Formats the current 23h 59m monitoring window strictly in Iran local time (Asia/Tehran).
 */
export function formatScheduleTehran(
  windowInfo: Pick<CycleWindowInfo, 'startUtc' | 'endUtc'>
): ScheduleDisplay {
  const startUtc = DateTime.fromISO(windowInfo.startUtc, { zone: 'utc' });
  const endUtc = DateTime.fromISO(windowInfo.endUtc, { zone: 'utc' });

  const startIr = startUtc.setZone(TEHRAN_ZONE);
  const endIr = endUtc.setZone(TEHRAN_ZONE);

  const iranStartTime = startIr.toFormat('HH:mm');
  const iranEndTime = endIr.toFormat('HH:mm');
  const iranStartDate = formatPersianCalendarDate(startUtc);
  const iranEndDate = formatPersianCalendarDate(endUtc);
  const iranEndsNextDay = startIr.toFormat('yyyy-MM-dd') !== endIr.toFormat('yyyy-MM-dd');

  const iranRangeCompact = `${iranStartTime} → ${iranEndTime} (ایران)`;
  const iranGapRangeLabel = `${iranEndTime} تا ${iranStartTime}`;
  const iranSummaryLine = iranEndsNextDay
    ? `${iranStartTime} تا ${iranEndTime} روز بعد (به وقت ایران)`
    : `${iranStartTime} تا ${iranEndTime} (به وقت ایران)`;

  return {
    iranStartTime,
    iranEndTime,
    iranStartDate,
    iranEndDate,
    iranEndsNextDay,
    iranRangeCompact,
    iranGapRangeLabel,
    iranSummaryLine,
  };
}

export function formatUtcToTehranDateTime(isoUtc: string | null | undefined): string {
  if (!isoUtc) return '—';
  const dt = DateTime.fromISO(isoUtc, { zone: 'utc' });
  if (!dt.isValid) return '—';
  const tehran = dt.setZone(TEHRAN_ZONE);
  return `${tehran.toFormat('yyyy-MM-dd HH:mm')}`;
}

export function formatUtcToTehranTimeOnly(isoUtc: string | null | undefined): string {
  if (!isoUtc) return '—';
  const dt = DateTime.fromISO(isoUtc, { zone: 'utc' });
  if (!dt.isValid) return '—';
  return dt.setZone(TEHRAN_ZONE).toFormat('HH:mm');
}

export function formatUtcToTehranFriendly(isoUtc: string | null | undefined, nowInput?: Date | string): string {
  if (!isoUtc) return '—';
  const dt = DateTime.fromISO(isoUtc, { zone: 'utc' });
  if (!dt.isValid) return '—';
  const tehran = dt.setZone(TEHRAN_ZONE);
  const nowTehran = parseUtcNow(nowInput).setZone(TEHRAN_ZONE);
  const dateKey = tehran.toFormat('yyyy-MM-dd');
  const todayKey = nowTehran.toFormat('yyyy-MM-dd');
  const yesterdayKey = nowTehran.minus({ days: 1 }).toFormat('yyyy-MM-dd');

  if (dateKey === todayKey) {
    return `امروز، ${tehran.toFormat('HH:mm')}`;
  }
  if (dateKey === yesterdayKey) {
    return `دیروز، ${tehran.toFormat('HH:mm')}`;
  }
  return `${formatPersianCalendarDate(dt)}، ${tehran.toFormat('HH:mm')}`;
}

export function formatElapsedEnglish(diffSeconds: number, prefix: 'Published' | 'First detected'): string {
  const safeSeconds = Math.max(0, Math.floor(diffSeconds));
  if (safeSeconds < 60) {
    return `${prefix} just now`;
  }
  const minutes = Math.floor(safeSeconds / 60);
  if (minutes < 60) {
    return `${prefix} ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${prefix} ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  const days = Math.floor(hours / 24);
  return `${prefix} ${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/**
 * Computes "Time Since Publication" strictly following scientific date-provenance rules:
 * - Returns "Published X ago" ONLY when publisher article page provided an explicit
 *   complete timestamp WITH a known timezone AND verification status is publisher-verified.
 * - Never invents a timestamp for date-only records.
 * - Never substitutes First Detected or third-party RSS/PubMed/Crossref dates as "Published X ago".
 */
export function computeTimeSincePublication(
  article: Pick<
    ArticleSummaryDTO,
    | 'publisherPubDate'
    | 'publisherPubTimestamp'
    | 'publisherPubHasTime'
    | 'publisherPubTimezone'
    | 'dateVerificationStatus'
    | 'rssPubDate'
    | 'pubmedPubDate'
    | 'crossrefPubDate'
  >,
  nowInput?: Date | string
): TimeSincePublicationResult {
  const hasPublisherDate = Boolean(article.publisherPubDate);

  let referenceDateInfo: { source: string; date: string } | null = null;
  if (!hasPublisherDate) {
    if (article.rssPubDate) {
      referenceDateInfo = { source: 'RSS', date: article.rssPubDate };
    } else if (article.pubmedPubDate) {
      referenceDateInfo = { source: 'PubMed / Europe PMC', date: article.pubmedPubDate };
    } else if (article.crossrefPubDate) {
      referenceDateInfo = { source: 'Crossref', date: article.crossrefPubDate };
    }
  }

  const isPublisherVerified =
    article.dateVerificationStatus === DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE;
  const hasKnownTimezone = Boolean(
    article.publisherPubTimezone && article.publisherPubTimezone.trim().length > 0
  );

  if (
    isPublisherVerified &&
    article.publisherPubHasTime &&
    article.publisherPubTimestamp &&
    hasKnownTimezone
  ) {
    const pubDt = DateTime.fromISO(article.publisherPubTimestamp, { zone: 'utc' });
    const nowDt = parseUtcNow(nowInput);
    if (pubDt.isValid) {
      const diffSeconds = nowDt.diff(pubDt, 'seconds').seconds;
      // Guard against future-dated publisher timestamps (do not fabricate negative elapsed times)
      if (diffSeconds >= -60) {
        return {
          isReliable: true,
          publishedAgoLabel: formatElapsedEnglish(Math.max(0, diffSeconds), 'Published'),
          uncertaintyMessage: null,
          hasPublisherDate: true,
          referenceDateInfo: null,
        };
      }
    }
  }

  return {
    isReliable: false,
    publishedAgoLabel: null,
    uncertaintyMessage: 'Exact publication time unavailable',
    hasPublisherDate,
    referenceDateInfo,
  };
}

/**
 * Formats how long ago the system first detected the article.
 * Strictly labeled "First detected ..." — never confused with publication time.
 */
export function formatFirstDetectedRelative(
  firstObservedAt: string | null | undefined,
  nowInput?: Date | string
): string | null {
  if (!firstObservedAt) return null;
  const obsDt = DateTime.fromISO(firstObservedAt, { zone: 'utc' });
  if (!obsDt.isValid) return null;
  const nowDt = parseUtcNow(nowInput);
  const diffSeconds = nowDt.diff(obsDt, 'seconds').seconds;
  if (diffSeconds < -60) return null;
  return formatElapsedEnglish(Math.max(0, diffSeconds), 'First detected');
}

export interface EffectivePublicationDateInfo {
  date: string; // YYYY-MM-DD, YYYY-MM, or YYYY
  source: string;
  isPublisherVerified: boolean;
  agreeingCount: number;
}

function extractIsoDateToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const full = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (full) return full[1];
  const ym = raw.trim().match(/^(\d{4}-\d{2})$/);
  if (ym) return ym[1];
  const y = raw.trim().match(/^(\d{4})$/);
  if (y) return y[1];
  return null;
}

/**
 * Resolves the authoritative publication date for display, sorting, grouping, and CSV export.
 * Mirrors server-side consensus rules: Publisher Page -> PubMed / Europe PMC -> RSS -> Crossref,
 * with print-issue re-deposit protection and multi-source agreement counting.
 */
export function getEffectivePublicationDate(
  article: Pick<
    ArticleSummaryDTO,
    | 'publisherPubDate'
    | 'dateVerificationStatus'
    | 'pubmedPubDate'
    | 'rssPubDate'
    | 'crossrefPubDate'
    | 'apiIndexedAt'
  >
): EffectivePublicationDateInfo | null {
  const pubDate = extractIsoDateToken(article.publisherPubDate);
  const pubmedDate = extractIsoDateToken(article.pubmedPubDate);
  const rssDate = extractIsoDateToken(article.rssPubDate);
  const crossrefDate = extractIsoDateToken(article.crossrefPubDate);

  const candidates: Array<{ date: string; source: string; isPublisherVerified: boolean }> = [];
  if (pubDate) {
    candidates.push({
      date: pubDate,
      source: 'Publisher',
      isPublisherVerified:
        article.dateVerificationStatus === DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE,
    });
  }
  if (pubmedDate) {
    candidates.push({ date: pubmedDate, source: 'PubMed / Europe PMC', isPublisherVerified: false });
  }
  if (rssDate) {
    candidates.push({ date: rssDate, source: 'RSS', isPublisherVerified: false });
  }
  if (crossrefDate) {
    candidates.push({ date: crossrefDate, source: 'Crossref', isPublisherVerified: false });
  }

  if (candidates.length === 0) return null;

  // Prefer full YYYY-MM-DD dates over month/year-only partial dates
  const fullCandidates = candidates.filter((c) => /^\d{4}-\d{2}-\d{2}$/.test(c.date));
  const pool = fullCandidates.length > 0 ? fullCandidates : candidates;

  let winner = pool[0];

  // Guard against print-issue re-deposit: if winner is >14 days later than an earlier electronic date, prefer earlier
  if (/^\d{4}-\d{2}-\d{2}$/.test(winner.date)) {
    const winDt = DateTime.fromISO(winner.date, { zone: 'utc' });
    for (const c of pool) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date)) continue;
      const cDt = DateTime.fromISO(c.date, { zone: 'utc' });
      if (winDt.isValid && cDt.isValid && winDt.diff(cDt, 'days').days > 14) {
        winner = c;
      }
    }
  }

  // Count how many distinct sources agree within ±1 day of the winner date
  let agreeingCount = 1;
  if (/^\d{4}-\d{2}-\d{2}$/.test(winner.date)) {
    const winDt = DateTime.fromISO(winner.date, { zone: 'utc' });
    const sourcesSet = new Set<string>([winner.source]);
    for (const c of candidates) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date)) continue;
      const cDt = DateTime.fromISO(c.date, { zone: 'utc' });
      if (winDt.isValid && cDt.isValid && Math.abs(winDt.diff(cDt, 'days').days) <= 1) {
        sourcesSet.add(c.source);
      }
    }
    agreeingCount = sourcesSet.size;
  }

  return {
    date: winner.date,
    source: winner.source,
    isPublisherVerified: winner.isPublisherVerified,
    agreeingCount,
  };
}

/**
 * Groups unique articles chronologically by Iran calendar day (Asia/Tehran)
 * based on `firstObservedAt` (NEVER by publisher publication date).
 */
export function groupArticlesByTehranDay(
  articles: ArticleSummaryDTO[],
  nowInput?: Date | string,
  sortDir: 'desc' | 'asc' = 'desc'
): DailyArticleGroup[] {
  const nowTehran = parseUtcNow(nowInput).setZone(TEHRAN_ZONE);
  const todayKey = nowTehran.toFormat('yyyy-MM-dd');
  const yesterdayKey = nowTehran.minus({ days: 1 }).toFormat('yyyy-MM-dd');

  const seenIds = new Set<number>();
  const buckets = new Map<string, { dtUtc: DateTime; items: ArticleSummaryDTO[] }>();

  for (const article of articles) {
    if (seenIds.has(article.id)) continue;
    seenIds.add(article.id);

    const obsUtc = DateTime.fromISO(article.firstObservedAt, { zone: 'utc' });
    const safeUtc = obsUtc.isValid ? obsUtc : nowTehran.toUTC();
    const tehranDt = safeUtc.setZone(TEHRAN_ZONE);
    const dateKey = tehranDt.toFormat('yyyy-MM-dd');

    const existing = buckets.get(dateKey);
    if (existing) {
      existing.items.push(article);
    } else {
      buckets.set(dateKey, { dtUtc: safeUtc, items: [article] });
    }
  }

  const sortedDateKeys = Array.from(buckets.keys()).sort((a, b) =>
    sortDir === 'asc' ? a.localeCompare(b) : b.localeCompare(a)
  );

  return sortedDateKeys.map((dateKey) => {
    const bucket = buckets.get(dateKey)!;
    const sortedArticles = [...bucket.items].sort((a, b) => {
      if (a.firstObservedAt === b.firstObservedAt) return b.id - a.id;
      return sortDir === 'asc'
        ? a.firstObservedAt.localeCompare(b.firstObservedAt)
        : b.firstObservedAt.localeCompare(a.firstObservedAt);
    });

    const persianDate = formatPersianCalendarDate(bucket.dtUtc);
    const subDateEn = formatShortEnglishDate(bucket.dtUtc, TEHRAN_ZONE);

    let kind: 'today' | 'yesterday' | 'older' = 'older';
    let headerFa = persianDate;
    if (dateKey === todayKey) {
      kind = 'today';
      headerFa = `امروز — ${persianDate}`;
    } else if (dateKey === yesterdayKey) {
      kind = 'yesterday';
      headerFa = `دیروز — ${persianDate}`;
    }

    return {
      dateKey,
      kind,
      headerFa,
      subDateEn,
      articles: sortedArticles,
      count: sortedArticles.length,
    };
  });
}

/**
 * Groups unique articles by their authoritative Publication Date (YYYY-MM-DD),
 * respecting sort direction (newest-first by default) and placing articles with
 * unavailable publication dates at the bottom.
 */
export function groupArticlesByPublicationDate(
  articles: ArticleSummaryDTO[],
  nowInput?: Date | string,
  sortDir: 'desc' | 'asc' = 'desc'
): DailyArticleGroup[] {
  const nowTehran = parseUtcNow(nowInput).setZone(TEHRAN_ZONE);
  const todayIso = nowTehran.toFormat('yyyy-MM-dd');
  const yesterdayIso = nowTehran.minus({ days: 1 }).toFormat('yyyy-MM-dd');

  const seenIds = new Set<number>();
  const buckets = new Map<string, { items: ArticleSummaryDTO[] }>();

  for (const article of articles) {
    if (seenIds.has(article.id)) continue;
    seenIds.add(article.id);

    const eff = getEffectivePublicationDate(article);
    const key = eff ? eff.date : 'unknown';

    const existing = buckets.get(key);
    if (existing) {
      existing.items.push(article);
    } else {
      buckets.set(key, { items: [article] });
    }
  }

  const sortedKeys = Array.from(buckets.keys()).sort((a, b) => {
    if (a === 'unknown') return 1;
    if (b === 'unknown') return -1;
    return sortDir === 'asc' ? a.localeCompare(b) : b.localeCompare(a);
  });

  return sortedKeys.map((dateKey) => {
    const bucket = buckets.get(dateKey)!;
    const sortedArticles = [...bucket.items].sort((a, b) => {
      if (a.firstObservedAt === b.firstObservedAt) return b.id - a.id;
      return b.firstObservedAt.localeCompare(a.firstObservedAt);
    });

    if (dateKey === 'unknown') {
      return {
        dateKey,
        kind: 'older',
        headerFa: 'تاریخ انتشار نامشخص',
        subDateEn: 'Publication Date Unavailable',
        articles: sortedArticles,
        count: sortedArticles.length,
      };
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
      const dtUtc = DateTime.fromISO(`${dateKey}T12:00:00Z`, { zone: 'utc' });
      const persianDate = dtUtc.isValid ? formatPersianCalendarDate(dtUtc) : dateKey;
      const subDateEn = dtUtc.isValid ? formatShortEnglishDate(dtUtc, 'utc') : dateKey;

      let kind: 'today' | 'yesterday' | 'older' = 'older';
      let headerFa = `تاریخ انتشار: ${persianDate}`;
      if (dateKey === todayIso) {
        kind = 'today';
        headerFa = `انتشار امروز — ${persianDate}`;
      } else if (dateKey === yesterdayIso) {
        kind = 'yesterday';
        headerFa = `انتشار دیروز — ${persianDate}`;
      }

      return {
        dateKey,
        kind,
        headerFa,
        subDateEn,
        articles: sortedArticles,
        count: sortedArticles.length,
      };
    }

    return {
      dateKey,
      kind: 'older',
      headerFa: `تاریخ انتشار: ${dateKey}`,
      subDateEn: dateKey,
      articles: sortedArticles,
      count: sortedArticles.length,
    };
  });
}

function escapeCsvCell(raw: string | null | undefined): string {
  let value = raw ?? '';
  // Prevent CSV formula injection in Excel/Sheets
  if (/^[=+\-@\t\r]/.test(value)) {
    value = `'${value}`;
  }
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Generates a UTF-8 BOM CSV string for downloading extracted/filtered eligible articles.
 */
export function buildArticlesCsv(articles: ArticleSummaryDTO[]): string {
  const headers = [
    'Publication Date',
    'Date Source',
    'Journal',
    'Title',
    'Classification Status',
    'Article Categories',
    'DOI',
    'PMID',
    'Verification State',
    'First Detected (UTC)',
    'Article URL',
  ];

  const rows = articles.map((a) => {
    const eff = getEffectivePublicationDate(a);
    return [
      eff?.date || '',
      eff?.source || '',
      a.journal,
      a.title,
      a.effectiveSystematicReviewStatus,
      a.effectiveDetectedCategories.join('; '),
      a.doi || '',
      a.pmid || '',
      a.verificationState,
      a.firstObservedAt,
      a.originalPublisherUrl || a.canonicalUrl,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return `\uFEFF${[headers.map(escapeCsvCell).join(','), ...rows].join('\r\n')}`;
}
