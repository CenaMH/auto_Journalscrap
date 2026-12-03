import { DateTime } from 'luxon';
import {
  CycleWindowInfo,
  DateVerificationStatus,
  PublisherDateVerification,
  TimingClassification,
} from '../../shared/types';

export const TEHRAN_TZ = 'Asia/Tehran';
export const DEFAULT_TEHRAN_CYCLE_START_TIME = '18:30';

export function normalizeTehranCycleStartTime(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const hm = trimmed.match(/^(\d{1,2}):(\d{1,2})$/);
    if (hm) {
      const h = Number.parseInt(hm[1], 10);
      const m = Number.parseInt(hm[2], 10);
      if (Number.isInteger(h) && h >= 0 && h <= 23 && Number.isInteger(m) && m >= 0 && m <= 59) {
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      }
    }
    const hourOnly = Number.parseInt(trimmed, 10);
    if (Number.isInteger(hourOnly) && hourOnly >= 0 && hourOnly <= 23 && /^\d{1,2}$/.test(trimmed)) {
      return `${String(hourOnly).padStart(2, '0')}:00`;
    }
  } else if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 23) {
    return `${String(raw).padStart(2, '0')}:00`;
  }
  return DEFAULT_TEHRAN_CYCLE_START_TIME;
}

export function parseTehranCycleStartTime(timeStr: string): { hour: number; minute: number; normalized: string } {
  const normalized = normalizeTehranCycleStartTime(timeStr);
  const [hStr, mStr] = normalized.split(':');
  return {
    hour: Number.parseInt(hStr, 10),
    minute: Number.parseInt(mStr, 10),
    normalized,
  };
}

/**
 * Computes the current 23h 59m Iran (Asia/Tehran) daily monitoring cycle window.
 *
 * Default schedule:
 *   Start: 18:30:00 Asia/Tehran (Day N)
 *   End:   18:29:00 Asia/Tehran (Day N+1)  [exclusive upper bound — 23h 59m]
 *   Gap:   18:29:00 -> 18:30:00 Asia/Tehran (1-minute rollover / SQLite backup & archive gap)
 *   Cycle key: YYYY-MM-DD (Tehran calendar date on which the cycle started)
 */
export function getMonitoringWindowInfo(
  referenceUtc?: Date | string,
  startTimeTehran: string = DEFAULT_TEHRAN_CYCLE_START_TIME
): CycleWindowInfo {
  const { hour: startHour, minute: startMinute, normalized: normalizedStartTime } =
    parseTehranCycleStartTime(startTimeTehran);

  const utc = referenceUtc
    ? typeof referenceUtc === 'string'
      ? DateTime.fromISO(referenceUtc, { zone: 'utc' })
      : DateTime.fromJSDate(referenceUtc, { zone: 'utc' })
    : DateTime.utc();

  const nowTehran = utc.setZone(TEHRAN_TZ);

  const todayStartTehran = nowTehran.set({
    hour: startHour,
    minute: startMinute,
    second: 0,
    millisecond: 0,
  });

  // Most recent scheduled cycle start <= nowTehran
  const cycleStartTehran =
    nowTehran >= todayStartTehran ? todayStartTehran : todayStartTehran.minus({ days: 1 });
  const cycleEndTehran = cycleStartTehran.plus({ hours: 23, minutes: 59 });
  const nextCycleStartTehran = cycleStartTehran.plus({ days: 1 });

  const isWindowActive = nowTehran >= cycleStartTehran && nowTehran < cycleEndTehran;
  const isInactiveGap = nowTehran >= cycleEndTehran && nowTehran < nextCycleStartTehran;

  const remainingSeconds = isWindowActive
    ? Math.max(0, Math.floor(cycleEndTehran.diff(nowTehran, 'seconds').seconds))
    : 0;

  const gapRemainingSeconds = isInactiveGap
    ? Math.max(0, Math.ceil(nextCycleStartTehran.diff(nowTehran, 'seconds').seconds))
    : 0;

  const elapsedSeconds = Math.max(
    0,
    Math.floor(nowTehran.diff(cycleStartTehran, 'seconds').seconds)
  );

  const startTehranTimeLabel = cycleStartTehran.toFormat('HH:mm');
  const endTehranTimeLabel = cycleEndTehran.toFormat('HH:mm');

  return {
    cycleKey: cycleStartTehran.toFormat('yyyy-MM-dd'),
    startTimeTehran: normalizedStartTime,
    startTehranTimeLabel,
    endTehranTimeLabel,
    nowUtcIso: utc.toISO() || new Date().toISOString(),
    nowTehranIso: nowTehran.toISO() || '',
    nowTehranFormatted: `${nowTehran.toFormat('yyyy-MM-dd HH:mm:ss')} IRST`,
    timezoneLabel: 'IRST',
    startUtc: cycleStartTehran.toUTC().toISO() || '',
    endUtc: cycleEndTehran.toUTC().toISO() || '',
    startTehranFormatted: `${cycleStartTehran.toFormat('yyyy-MM-dd HH:mm')} IRST`,
    endTehranFormatted: `${cycleEndTehran.toFormat('yyyy-MM-dd HH:mm')} IRST`,
    nextCycleStartUtc: nextCycleStartTehran.toUTC().toISO() || '',
    nextCycleStartTehranFormatted: `${nextCycleStartTehran.toFormat('yyyy-MM-dd HH:mm')} IRST`,
    isWindowActive,
    isInactiveGap,
    remainingSeconds,
    gapRemainingSeconds,
    elapsedSeconds,
  };
}

export function isTimestampWithinWindow(
  timestampIsoUtc: string | null | undefined,
  windowStartUtc: string,
  windowEndUtc: string
): boolean {
  if (!timestampIsoUtc) return false;
  const ts = DateTime.fromISO(timestampIsoUtc, { zone: 'utc' });
  const start = DateTime.fromISO(windowStartUtc, { zone: 'utc' });
  const end = DateTime.fromISO(windowEndUtc, { zone: 'utc' });
  if (!ts.isValid || !start.isValid || !end.isValid) return false;
  return ts >= start && ts < end;
}

/**
 * Compares a date-only string (YYYY-MM-DD or YYYY-MM or YYYY) against the Tehran cycle calendar dates.
 * For example, a Dec 1 18:30 -> Dec 2 18:29 IRST window covers Dec 1 and Dec 2 Tehran calendar dates.
 */
export function compareDateAgainstWindowTehran(
  rawDateStr: string | null | undefined,
  windowStartTehran: DateTime,
  windowEndTehran: DateTime
): 'BEFORE' | 'WITHIN' | 'AFTER' | 'UNKNOWN' {
  if (!rawDateStr) return 'UNKNOWN';
  const trimmed = rawDateStr.trim();

  const startDateKey = windowStartTehran.toFormat('yyyy-MM-dd');
  const endDateKey = windowEndTehran.toFormat('yyyy-MM-dd');
  const startMonthKey = windowStartTehran.toFormat('yyyy-MM');
  const endMonthKey = windowEndTehran.toFormat('yyyy-MM');
  const startYear = windowStartTehran.year;
  const endYear = windowEndTehran.year;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    if (trimmed < startDateKey) return 'BEFORE';
    if (trimmed > endDateKey) return 'AFTER';
    return 'WITHIN';
  }

  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    if (trimmed < startMonthKey) return 'BEFORE';
    if (trimmed > endMonthKey) return 'AFTER';
    return 'UNKNOWN';
  }

  if (/^\d{4}$/.test(trimmed)) {
    const yr = Number.parseInt(trimmed, 10);
    if (yr < startYear) return 'BEFORE';
    if (yr > endYear) return 'AFTER';
    return 'UNKNOWN';
  }

  return 'UNKNOWN';
}

/**
 * Determines whether an article MUST be classified as OUTSIDE_WINDOW (historical / archive)
 * rather than belonging to the active 23h 59m Iran monitoring window.
 *
 * Rejects:
 * 1) Any article whose verified or authoritative API/RSS publication date precedes the cycle window start day
 *    (even if the website blocks publisher date verification or Crossref re-indexed it today!).
 * 2) Any article whose explicit publisher timestamp falls outside [windowStartUtc, windowEndUtc).
 * 3) Any article whose API index / RSS entry timestamp is more than 24h before windowStartUtc.
 */
export function isArticleOutsideCycleWindow(params: {
  windowStartUtc: string;
  windowEndUtc: string;
  publisherPubDate?: string | null;
  publisherTimestampUtc?: string | null;
  publisherHasExplicitTime?: boolean;
  issuePubDate?: string | null;
  printPubDate?: string | null;
  rssPubDate?: string | null;
  pubmedPubDate?: string | null;
  crossrefPubDate?: string | null;
  rssEntryTimestamp?: string | null;
  apiIndexedAt?: string | null;
}): boolean {
  const startUtc = DateTime.fromISO(params.windowStartUtc, { zone: 'utc' });
  const endUtc = DateTime.fromISO(params.windowEndUtc, { zone: 'utc' });
  if (!startUtc.isValid || !endUtc.isValid) return false;

  const startTehran = startUtc.setZone(TEHRAN_TZ);
  const endTehran = endUtc.setZone(TEHRAN_TZ);

  // 1. Explicit publisher timestamp takes highest priority when clock time is present
  if (params.publisherTimestampUtc && params.publisherHasExplicitTime) {
    const pubTs = DateTime.fromISO(params.publisherTimestampUtc, { zone: 'utc' });
    if (pubTs.isValid) {
      return !(pubTs >= startUtc && pubTs < endUtc);
    }
  }

  // 2. Verified publisher calendar date check (when no explicit time was published)
  if (params.publisherPubDate) {
    const pubRel = compareDateAgainstWindowTehran(params.publisherPubDate, startTehran, endTehran);
    if (pubRel === 'BEFORE' || pubRel === 'AFTER') return true;
  }

  // 3. Authoritative API & RSS publication date check
  // Note: If Crossref print/issue re-deposit happened months after PubMed, any BEFORE signal is authoritative.
  const secondaryDateCandidates = [params.pubmedPubDate, params.crossrefPubDate, params.rssPubDate];
  const secondaryRelations = secondaryDateCandidates
    .map((d) => compareDateAgainstWindowTehran(d, startTehran, endTehran))
    .filter((r) => r !== 'UNKNOWN');

  if (secondaryRelations.includes('BEFORE')) {
    return true;
  }

  // 4. Issue / print-only date check when no verified online pubDate exists
  if (
    !params.publisherPubDate &&
    !secondaryRelations.includes('WITHIN')
  ) {
    const issueRel = compareDateAgainstWindowTehran(
      params.issuePubDate || params.printPubDate,
      startTehran,
      endTehran
    );
    if (issueRel === 'BEFORE') return true;
  }

  // 5. Reject stale API/RSS discoveries indexed > 24h before the cycle window started
  // (24h tolerance protects same-day UTC publisher releases prior to the Tehran cycle boundary,
  // e.g. Cochrane/Lancet morning UTC batches without clock time).
  const hasWithinDayDate = secondaryDateCandidates.some(
    (d) => compareDateAgainstWindowTehran(d, startTehran, endTehran) === 'WITHIN'
  );
  const staleThreshold = startUtc.minus({ hours: 24 });

  if (params.rssEntryTimestamp) {
    const rssDt = DateTime.fromISO(params.rssEntryTimestamp, { zone: 'utc' });
    if (rssDt.isValid) {
      if (rssDt < staleThreshold) return true;
      if (rssDt >= endUtc) return true;
      if (!hasWithinDayDate && rssDt < startUtc) {
        const rel = compareDateAgainstWindowTehran(rssDt.setZone(TEHRAN_TZ).toFormat('yyyy-MM-dd'), startTehran, endTehran);
        if (rel === 'BEFORE') return true;
      }
    }
  }

  if (params.apiIndexedAt) {
    const idxDt = DateTime.fromISO(params.apiIndexedAt, { zone: 'utc' });
    if (idxDt.isValid) {
      if (idxDt < staleThreshold) return true;
      if (idxDt >= endUtc) return true;
      if (!hasWithinDayDate && idxDt < startUtc) {
        const rel = compareDateAgainstWindowTehran(idxDt.setZone(TEHRAN_TZ).toFormat('yyyy-MM-dd'), startTehran, endTehran);
        if (rel === 'BEFORE') return true;
      }
    }
  }

  return false;
}

/**
 * Resolves a canonical single publication date (YYYY-MM-DD) for exact-date lookup,
 * sorting, and recent-days filtering without falling back to discovery/observation timestamps.
 * Protects against Crossref print-issue re-deposits by respecting PubMed/apiIndexedAt(created) when earlier.
 */
export function getAuthoritativePublicationDate(params: {
  publisherPubDate?: string | null;
  publisherTimestampUtc?: string | null;
  rssPubDate?: string | null;
  pubmedPubDate?: string | null;
  crossrefPubDate?: string | null;
  rssEntryTimestamp?: string | null;
  apiIndexedAt?: string | null;
}): string | null {
  const candidates: string[] = [];

  if (params.publisherPubDate && /^\d{4}-\d{2}-\d{2}$/.test(params.publisherPubDate.trim())) {
    return params.publisherPubDate.trim();
  }

  const secondary = [params.pubmedPubDate, params.crossrefPubDate, params.rssPubDate]
    .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d.trim())))
    .map((d) => d.trim());

  if (secondary.length > 0) {
    // If multiple secondary sources disagree significantly (>2 days), prefer the earliest real creation/online date
    // so print-issue re-deposits of 3-month-old papers never impersonate today.
    const sorted = [...new Set(secondary)].sort();
    const earliest = DateTime.fromISO(sorted[0], { zone: 'utc' });
    const latest = DateTime.fromISO(sorted[sorted.length - 1], { zone: 'utc' });
    if (earliest.isValid && latest.isValid && latest.diff(earliest, 'days').days > 2) {
      return sorted[0];
    }
    return sorted[0];
  }

  // Fall back to YYYY-MM partial only if no exact date exists
  const partial = [params.pubmedPubDate, params.crossrefPubDate, params.rssPubDate]
    .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}$/.test(d.trim())))
    .map((d) => d.trim());
  if (partial.length > 0) {
    candidates.push(...partial.sort());
    return candidates[0];
  }

  return null;
}

/**
 * Checks whether an article was genuinely published on a specific calendar date (YYYY-MM-DD).
 */
export function isArticlePublishedOnDate(params: {
  targetDate: string;
  publisherPubDate?: string | null;
  publisherTimestampUtc?: string | null;
  rssPubDate?: string | null;
  pubmedPubDate?: string | null;
  crossrefPubDate?: string | null;
  rssEntryTimestamp?: string | null;
  apiIndexedAt?: string | null;
}): boolean {
  const target = params.targetDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(target)) return false;

  const authDate = getAuthoritativePublicationDate(params);
  if (!authDate || authDate.length < 10) return false;

  // Reject print-issue re-deposits whose immutable creation/index timestamp is >7 days earlier
  if (params.apiIndexedAt) {
    const idxDt = DateTime.fromISO(params.apiIndexedAt, { zone: 'utc' });
    const targetDt = DateTime.fromISO(target, { zone: 'utc' });
    if (idxDt.isValid && targetDt.isValid && targetDt.diff(idxDt, 'days').days > 7) {
      return false;
    }
  }

  return authDate === target;
}

/**
 * Checks whether an article was published within [fromDate, toDate] inclusive (YYYY-MM-DD).
 */
export function isArticlePublishedInDateRange(params: {
  fromDate: string;
  toDate: string;
  publisherPubDate?: string | null;
  publisherTimestampUtc?: string | null;
  rssPubDate?: string | null;
  pubmedPubDate?: string | null;
  crossrefPubDate?: string | null;
  rssEntryTimestamp?: string | null;
  apiIndexedAt?: string | null;
}): boolean {
  const from = params.fromDate.trim();
  const to = params.toDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return false;
  const start = from <= to ? from : to;
  const end = from <= to ? to : from;

  const authDate = getAuthoritativePublicationDate(params);
  if (!authDate || authDate.length < 10) return false;

  // Reject print-issue re-deposits whose immutable creation timestamp is >7 days earlier than range end
  if (params.apiIndexedAt) {
    const idxDt = DateTime.fromISO(params.apiIndexedAt, { zone: 'utc' });
    const startDt = DateTime.fromISO(start, { zone: 'utc' });
    if (idxDt.isValid && startDt.isValid && startDt.diff(idxDt, 'days').days > 7) {
      return false;
    }
  }

  return authDate >= start && authDate <= end;
}

/**
 * Checks whether an article was genuinely published within the last `days` calendar days
 * (default 7 days), strictly based on publisher/API/RSS publication dates — NEVER firstObservedAt.
 */
export function isArticlePublishedWithinLastDays(params: {
  days?: number;
  referenceUtc?: Date | string;
  publisherPubDate?: string | null;
  publisherTimestampUtc?: string | null;
  issuePubDate?: string | null;
  printPubDate?: string | null;
  rssPubDate?: string | null;
  pubmedPubDate?: string | null;
  crossrefPubDate?: string | null;
  rssEntryTimestamp?: string | null;
  apiIndexedAt?: string | null;
}): boolean {
  const days = Math.max(1, params.days ?? 7);
  const utc = params.referenceUtc
    ? typeof params.referenceUtc === 'string'
      ? DateTime.fromISO(params.referenceUtc, { zone: 'utc' })
      : DateTime.fromJSDate(params.referenceUtc, { zone: 'utc' })
    : DateTime.utc();

  const refTehran = utc.setZone(TEHRAN_TZ);
  const cutoffDateKey = refTehran.minus({ days }).toFormat('yyyy-MM-dd');
  const tomorrowKey = refTehran.plus({ days: 1 }).toFormat('yyyy-MM-dd');

  const checkDate = (raw: string | null | undefined): 'IN_RANGE' | 'TOO_OLD' | 'UNKNOWN' => {
    if (!raw) return 'UNKNOWN';
    const s = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      if (s < cutoffDateKey) return 'TOO_OLD';
      if (s > tomorrowKey) return 'TOO_OLD';
      return 'IN_RANGE';
    }
    if (/^\d{4}-\d{2}$/.test(s)) {
      if (s < cutoffDateKey.slice(0, 7)) return 'TOO_OLD';
      return 'UNKNOWN';
    }
    if (/^\d{4}$/.test(s)) {
      if (Number.parseInt(s, 10) < Number.parseInt(cutoffDateKey.slice(0, 4), 10)) return 'TOO_OLD';
      return 'UNKNOWN';
    }
    return 'UNKNOWN';
  };

  if (params.publisherPubDate) {
    const pubVerdict = checkDate(params.publisherPubDate);
    if (pubVerdict === 'IN_RANGE') return true;
    if (pubVerdict === 'TOO_OLD') return false;
  }

  const secondaryVerdicts = [params.pubmedPubDate, params.crossrefPubDate, params.rssPubDate].map(checkDate);
  if (secondaryVerdicts.includes('TOO_OLD')) return false;
  if (secondaryVerdicts.includes('IN_RANGE')) return true;

  if (params.publisherTimestampUtc) {
    const ts = DateTime.fromISO(params.publisherTimestampUtc, { zone: 'utc' });
    if (ts.isValid) {
      return checkDate(ts.setZone(TEHRAN_TZ).toFormat('yyyy-MM-dd')) === 'IN_RANGE';
    }
  }

  return false;
}

export function formatUtcToTehran(isoUtc: string | null | undefined): string {
  if (!isoUtc) return '—';
  const dt = DateTime.fromISO(isoUtc, { zone: 'utc' }).setZone(TEHRAN_TZ);
  if (!dt.isValid) return '—';
  return `${dt.toFormat('yyyy-MM-dd HH:mm')} IRST`;
}

export function determineTimingClassification(params: {
  dateVerification: PublisherDateVerification;
  firstObservedUtc: string;
  windowStartUtc: string;
  windowEndUtc: string;
  isBaselineScan: boolean;
  isRecoveryAfterDowntime: boolean;
  rssPubDate?: string | null;
  pubmedPubDate?: string | null;
  crossrefPubDate?: string | null;
  rssEntryTimestamp?: string | null;
  apiIndexedAt?: string | null;
}): TimingClassification {
  const outside = isArticleOutsideCycleWindow({
    windowStartUtc: params.windowStartUtc,
    windowEndUtc: params.windowEndUtc,
    publisherPubDate: params.dateVerification.normalizedDate,
    publisherTimestampUtc: params.dateVerification.publisherTimestampUtc,
    publisherHasExplicitTime: params.dateVerification.hasExplicitTime,
    issuePubDate: params.dateVerification.issuePublicationDate,
    printPubDate: params.dateVerification.printPublicationDate,
    rssPubDate: params.rssPubDate,
    pubmedPubDate: params.pubmedPubDate,
    crossrefPubDate: params.crossrefPubDate,
    rssEntryTimestamp: params.rssEntryTimestamp,
    apiIndexedAt: params.apiIndexedAt,
  });

  if (outside) {
    return TimingClassification.OUTSIDE_WINDOW;
  }

  if (params.dateVerification.publisherTimestampUtc && params.dateVerification.hasExplicitTime) {
    return TimingClassification.CONFIRMED_IN_WINDOW;
  }

  if (params.isBaselineScan) {
    return TimingClassification.INITIAL_SCAN_UNVERIFIED;
  }

  if (params.isRecoveryAfterDowntime) {
    return TimingClassification.RECOVERED_AFTER_DOWNTIME;
  }

  if (params.dateVerification.verificationStatus === DateVerificationStatus.VERIFIED_ISSUE_DATE_ONLY) {
    return TimingClassification.DATE_ONLY_UNCERTAIN;
  }

  return TimingClassification.OBSERVED_IN_WINDOW;
}
