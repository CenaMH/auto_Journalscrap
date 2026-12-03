import * as cheerio from 'cheerio';
import { DateTime } from 'luxon';
import {
  DateVerificationStatus,
  ExtractedDateRecord,
  PublisherDateVerification,
} from '../../shared/types';

interface ParsedDateValue {
  normalizedDate: string | null;
  timestampUtc: string | null;
  hasExplicitTime: boolean;
  timezone: string | null;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const TZ_MAP: Record<string, string> = {
  UTC: 'UTC',
  GMT: 'UTC',
  Z: 'UTC',
  EST: 'America/New_York',
  EDT: 'America/New_York',
  ET: 'America/New_York',
  CST: 'America/Chicago',
  CDT: 'America/Chicago',
  PST: 'America/Los_Angeles',
  PDT: 'America/Los_Angeles',
  BST: 'Europe/London',
  CET: 'Europe/Berlin',
  CEST: 'Europe/Berlin',
};

/**
 * Parses a date or datetime string strictly.
 * Only sets hasExplicitTime=true when an explicit clock time (HH:MM) is present in the text.
 * Never fabricates missing day/time components.
 */
export function parseDateTextStrict(rawInput: string): ParsedDateValue {
  const cleaned = rawInput.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return { normalizedDate: null, timestampUtc: null, hasExplicitTime: false, timezone: null };
  }

  // 1. ISO 8601 with explicit time, e.g. 2026-12-01T14:35:00Z or 2026-12-01T10:15:00-05:00
  const isoDateTimeMatch = cleaned.match(
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2}|[A-Z]{2,4})?$/i
  );
  if (isoDateTimeMatch) {
    const [, y, m, d, hh, mm, ss = '00', tzRaw] = isoDateTimeMatch;
    const normalizedDate = `${y}-${m}-${d}`;
    const tzUpper = tzRaw?.toUpperCase() || null;
    const zone = tzUpper ? TZ_MAP[tzUpper] || tzUpper : 'UTC';
    const isoCandidate = `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
    const dt = tzRaw && /^[+-]\d{2}:?\d{2}$|^Z$/i.test(tzRaw)
      ? DateTime.fromISO(`${isoCandidate}${tzRaw}`, { setZone: true })
      : DateTime.fromISO(isoCandidate, { zone });

    if (dt.isValid) {
      return {
        normalizedDate,
        timestampUtc: dt.toUTC().toISO(),
        hasExplicitTime: true,
        timezone: tzUpper || 'UTC',
      };
    }
  }

  // 2. ISO date only: YYYY-MM-DD or YYYY/MM/DD
  const isoDateMatch = cleaned.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoDateMatch && !/\d{1,2}:\d{2}/.test(cleaned)) {
    const year = Number(isoDateMatch[1]);
    const month = Number(isoDateMatch[2]);
    const day = Number(isoDateMatch[3]);
    const dt = DateTime.utc(year, month, day);
    if (dt.isValid) {
      return {
        normalizedDate: dt.toFormat('yyyy-MM-dd'),
        timestampUtc: null,
        hasExplicitTime: false,
        timezone: null,
      };
    }
  }

  // 3. Human English date with optional explicit time:
  //    "December 1, 2026, 10:14 AM EST" or "1 December 2026 at 14:30 UTC" or "Dec 1, 2026"
  const mdyMatch = cleaned.match(
    /\b([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})(?:[,\s]+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\s*(UTC|GMT|EST|EDT|ET|CST|CDT|PST|PDT|BST|CET|CEST|[+-]\d{2}:?\d{2})?)?/i
  );
  if (mdyMatch) {
    const monthNum = MONTH_MAP[mdyMatch[1].toLowerCase()];
    if (monthNum) {
      const day = Number(mdyMatch[2]);
      const year = Number(mdyMatch[3]);
      return buildParsedResult(year, monthNum, day, mdyMatch[4], mdyMatch[5], mdyMatch[6], mdyMatch[7], mdyMatch[8]);
    }
  }

  const dmyMatch = cleaned.match(
    /\b(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})(?:[,\s]+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\s*(UTC|GMT|EST|EDT|ET|CST|CDT|PST|PDT|BST|CET|CEST|[+-]\d{2}:?\d{2})?)?/i
  );
  if (dmyMatch) {
    const monthNum = MONTH_MAP[dmyMatch[2].toLowerCase()];
    if (monthNum) {
      const day = Number(dmyMatch[1]);
      const year = Number(dmyMatch[3]);
      return buildParsedResult(year, monthNum, day, dmyMatch[4], dmyMatch[5], dmyMatch[6], dmyMatch[7], dmyMatch[8]);
    }
  }

  // 4. YYYY Month DD (e.g. "2026 Dec 1")
  const ymdWordMatch = cleaned.match(/\b(\d{4})\s+([A-Za-z]+)\.?\s+(\d{1,2})\b/i);
  if (ymdWordMatch) {
    const monthNum = MONTH_MAP[ymdWordMatch[2].toLowerCase()];
    if (monthNum) {
      const dt = DateTime.utc(Number(ymdWordMatch[1]), monthNum, Number(ymdWordMatch[3]));
      if (dt.isValid) {
        return {
          normalizedDate: dt.toFormat('yyyy-MM-dd'),
          timestampUtc: null,
          hasExplicitTime: false,
          timezone: null,
        };
      }
    }
  }

  return { normalizedDate: null, timestampUtc: null, hasExplicitTime: false, timezone: null };
}

function buildParsedResult(
  year: number,
  month: number,
  day: number,
  hhRaw?: string,
  mmRaw?: string,
  ssRaw?: string,
  ampmRaw?: string,
  tzRaw?: string
): ParsedDateValue {
  const baseDate = DateTime.utc(year, month, day);
  if (!baseDate.isValid) {
    return { normalizedDate: null, timestampUtc: null, hasExplicitTime: false, timezone: null };
  }
  const normalizedDate = baseDate.toFormat('yyyy-MM-dd');

  if (hhRaw !== undefined && mmRaw !== undefined) {
    let hour = Number(hhRaw);
    const minute = Number(mmRaw);
    const second = ssRaw ? Number(ssRaw) : 0;
    if (ampmRaw) {
      const upper = ampmRaw.toUpperCase();
      if (upper === 'PM' && hour < 12) hour += 12;
      if (upper === 'AM' && hour === 12) hour = 0;
    }
    const tzUpper = tzRaw?.toUpperCase() || null;
    const zone = tzUpper ? TZ_MAP[tzUpper] || tzUpper : 'UTC';
    const dt = DateTime.fromObject({ year, month, day, hour, minute, second }, { zone });
    if (dt.isValid) {
      return {
        normalizedDate,
        timestampUtc: dt.toUTC().toISO(),
        hasExplicitTime: true,
        timezone: tzUpper || 'UTC',
      };
    }
  }

  return {
    normalizedDate,
    timestampUtc: null,
    hasExplicitTime: false,
    timezone: null,
  };
}

function classifyLabelKind(label: string): ExtractedDateRecord['kind'] {
  const l = label.toLowerCase();
  if (/received|submitted/i.test(l)) return 'received';
  if (/accepted/i.test(l)) return 'accepted';
  if (/online|epub|electronic|first published/i.test(l)) return 'online';
  if (/print/i.test(l)) return 'print';
  if (/issue|cover|volume/i.test(l)) return 'issue';
  if (/publish|datepublished|article publication/i.test(l)) return 'published';
  return 'other';
}

function pushDateIfValid(
  records: ExtractedDateRecord[],
  label: string,
  rawText: string,
  sourceMethod: ExtractedDateRecord['sourceMethod'],
  explicitKind?: ExtractedDateRecord['kind']
) {
  const trimmed = rawText.replace(/\s+/g, ' ').trim();
  if (!trimmed) return;
  const parsed = parseDateTextStrict(trimmed);
  if (!parsed.normalizedDate) return;

  const kind = explicitKind ?? classifyLabelKind(label);
  const exists = records.some(
    (r) =>
      r.kind === kind &&
      r.normalizedDate === parsed.normalizedDate &&
      r.timestampUtc === parsed.timestampUtc &&
      r.label.toLowerCase() === label.toLowerCase()
  );
  if (exists) return;

  records.push({
    label: label.trim(),
    rawText: trimmed,
    normalizedDate: parsed.normalizedDate,
    timestampUtc: parsed.timestampUtc,
    hasExplicitTime: parsed.hasExplicitTime,
    timezone: parsed.timezone,
    kind,
    sourceMethod,
  });
}

function extractFromJsonLd($: cheerio.CheerioAPI, records: ExtractedDateRecord[]) {
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text();
    if (!raw?.trim()) return;
    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed)
        ? parsed
        : parsed['@graph'] && Array.isArray(parsed['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        if (typeof node.datePublished === 'string') {
          pushDateIfValid(records, 'Published (JSON-LD)', node.datePublished, 'json-ld', 'published');
        }
        if (typeof node.dateCreated === 'string' && !node.datePublished) {
          pushDateIfValid(records, 'Date Created (JSON-LD)', node.dateCreated, 'json-ld', 'other');
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });
}

function extractFromMetaTags($: cheerio.CheerioAPI, records: ExtractedDateRecord[]) {
  const metaMappings: Array<{ selector: string; label: string; kind: ExtractedDateRecord['kind'] }> = [
    { selector: 'meta[name="citation_online_date"]', label: 'Published Online', kind: 'online' },
    { selector: 'meta[name="article:published_time"], meta[property="article:published_time"]', label: 'Published Online', kind: 'online' },
    { selector: 'meta[name="citation_publication_date"]', label: 'Article Publication Date', kind: 'published' },
    { selector: 'meta[name="citation_date"]', label: 'Publication Date', kind: 'published' },
    { selector: 'meta[name="DC.Date"], meta[name="dc.Date"], meta[name="dc.date"]', label: 'Published', kind: 'published' },
    { selector: 'meta[name="prism.publicationDate"]', label: 'Issue Publication Date', kind: 'issue' },
    { selector: 'meta[name="citation_issue_date"]', label: 'Issue Publication Date', kind: 'issue' },
    { selector: 'meta[name="citation_print_date"]', label: 'Print Publication Date', kind: 'print' },
  ];

  for (const mapping of metaMappings) {
    $(mapping.selector).each((_, el) => {
      const content = $(el).attr('content');
      if (content) {
        pushDateIfValid(records, mapping.label, content, 'meta-tag', mapping.kind);
      }
    });
  }
}

const LABELED_DATE_REGEX =
  /(First\s+Published\s+Online|Published\s+Online|Published\s+Electronically|First\s+Published|Article\s+Publication\s+Date|Issue\s+Publication\s+Date|Print\s+Publication\s+Date|Issue\s+Date|Print\s+Date|Published|Accepted|Received)\s*:?\s*([A-Za-z0-9,:\s./+-]{6,55}?)(?=(?:\s*[;|•·\n]|(?:\s+(?:First\s+Published|Published|Accepted|Received|Issue|Print|DOI)\b)|$))/gi;

function extractFromVisibleHtml($: cheerio.CheerioAPI, records: ExtractedDateRecord[]) {
  // Check explicit <time> elements with contextual labels
  $('time').each((_, el) => {
    const $el = $(el);
    const datetimeAttr = $el.attr('datetime')?.trim();
    const text = $el.text().replace(/\s+/g, ' ').trim();
    const parentText = $el.parent().text().replace(/\s+/g, ' ').trim();
    const labelAttr = $el.attr('data-label') || $el.attr('aria-label') || '';

    let label = labelAttr || 'Published';
    const labelMatch = parentText.match(
      /(First\s+Published\s+Online|Published\s+Online|Published\s+Electronically|First\s+Published|Article\s+Publication\s+Date|Issue\s+Publication\s+Date|Print\s+Publication\s+Date|Issue\s+Date|Print\s+Date|Published|Accepted|Received)/i
    );
    if (labelMatch) {
      label = labelMatch[1];
    }

    const candidateText = datetimeAttr && /\d{2}:\d{2}/.test(datetimeAttr) ? datetimeAttr : text || datetimeAttr || '';
    if (candidateText) {
      pushDateIfValid(records, label, candidateText, 'html-text');
    }
  });

  // Scan structured metadata blocks / header / article history sections for labeled dates
  const candidateContainers = $(
    'header, .article-header, .article-meta, .publication-history, .c-bibliographic-information, .meta-date, .dates, .history, [data-test="article-dates"], dl, ul, p, li, div.date, span.date'
  );

  const seenTextBlocks = new Set<string>();
  candidateContainers.each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!text || text.length > 600 || seenTextBlocks.has(text)) return;
    if (!/(publish|accepted|received|issue|print)/i.test(text)) return;
    seenTextBlocks.add(text);

    LABELED_DATE_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LABELED_DATE_REGEX.exec(text)) !== null) {
      const label = match[1].trim();
      const rawValue = match[2].trim().replace(/[.,;]+$/, '');
      pushDateIfValid(records, label, rawValue, 'html-text');
    }
  });
}

/**
 * Extracts and verifies publisher-stated publication dates strictly from an individual
 * publisher article page HTML. Never uses listing/index or Crossref/PubMed dates.
 */
export function extractPublisherDatesFromArticleHtml(
  html: string,
  publisherArticleUrl: string,
  retrievedAtUtc: string = DateTime.utc().toISO() || new Date().toISOString()
): PublisherDateVerification {
  const $ = cheerio.load(html);
  const allDates: ExtractedDateRecord[] = [];

  extractFromVisibleHtml($, allDates);
  extractFromMetaTags($, allDates);
  extractFromJsonLd($, allDates);

  // Exclude received / accepted dates from being chosen as the publication date
  const publishCandidates = allDates.filter(
    (d) => d.kind === 'online' || d.kind === 'published' || d.kind === 'issue' || d.kind === 'print'
  );

  // Separate issue and print dates
  const issueDateRec = allDates.find((d) => d.kind === 'issue') || null;
  const printDateRec = allDates.find((d) => d.kind === 'print') || null;

  // Priority:
  // 1. Online publication date with explicit time
  // 2. Online publication date (date-only)
  // 3. General Published / Article Publication Date with explicit time
  // 4. General Published / Article Publication Date (HTML text preferred over meta/json-ld when same date)
  // 5. Issue publication date
  // 6. Print publication date
  const scoreRecord = (r: ExtractedDateRecord): number => {
    let score = 0;
    if (r.kind === 'online') score += 400;
    else if (r.kind === 'published') score += 300;
    else if (r.kind === 'issue') score += 150;
    else if (r.kind === 'print') score += 100;

    if (r.hasExplicitTime) score += 50;
    if (r.sourceMethod === 'html-text') score += 20;
    else if (r.sourceMethod === 'meta-tag') score += 15;
    else if (r.sourceMethod === 'json-ld') score += 10;
    return score;
  };

  publishCandidates.sort((a, b) => scoreRecord(b) - scoreRecord(a));
  const primary = publishCandidates[0] || null;

  if (!primary) {
    return {
      publisherArticleUrl,
      exactDateText: null,
      normalizedDate: null,
      dateLabel: null,
      publisherTimestampUtc: null,
      hasExplicitTime: false,
      publicationTimezone: null,
      issuePublicationDate: issueDateRec?.normalizedDate ?? null,
      printPublicationDate: printDateRec?.normalizedDate ?? null,
      allDates,
      retrievedAtUtc,
      verificationStatus: DateVerificationStatus.NOT_AVAILABLE_ON_ARTICLE_PAGE,
    };
  }

  const verificationStatus =
    primary.kind === 'issue' || primary.kind === 'print'
      ? DateVerificationStatus.VERIFIED_ISSUE_DATE_ONLY
      : DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE;

  return {
    publisherArticleUrl,
    exactDateText: primary.rawText,
    normalizedDate: primary.normalizedDate,
    dateLabel: primary.label,
    publisherTimestampUtc: primary.hasExplicitTime ? primary.timestampUtc : null,
    hasExplicitTime: primary.hasExplicitTime,
    publicationTimezone: primary.hasExplicitTime ? primary.timezone : null,
    issuePublicationDate: issueDateRec?.normalizedDate ?? null,
    printPublicationDate: printDateRec?.normalizedDate ?? null,
    allDates,
    retrievedAtUtc,
    verificationStatus,
  };
}
