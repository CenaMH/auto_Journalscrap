import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ArticleSummaryDTO,
  DateVerificationStatus,
  ReviewCategory,
  SystematicReviewStatus,
  TimingClassification,
  VerificationState,
} from '../shared/types';
import {
  CATEGORY_LABELS,
  SR_STATUS_LABELS,
} from '../shared/terminology';
import {
  buildArticlesCsv,
  computeTimeSincePublication,
  formatFirstDetectedRelative,
  formatScheduleTehran,
  formatUtcToTehranDateTime,
  getEffectivePublicationDate,
  getTehranClockSnapshot,
  groupArticlesByPublicationDate,
  groupArticlesByTehranDay,
} from '../src/utils/time';

function makeArticle(overrides: Partial<ArticleSummaryDTO> = {}): ArticleSummaryDTO {
  return {
    id: 1,
    title: 'Sample Systematic Review and Meta-Analysis',
    subtitle: null,
    journal: 'The Lancet',
    doi: '10.1016/example',
    pmid: null,
    pmcid: null,
    canonicalUrl: 'https://www.thelancet.com/example',
    originalPublisherUrl: 'https://www.thelancet.com/example',
    sourceRecordUrl: null,
    discoverySource: 'Official RSS',
    retrievalMethod: 'OFFICIAL_RSS',
    verificationState: VerificationState.API_AND_RSS_MATCHED,
    apiProvider: 'PubMed E-utilities',
    rssFeedUrl: 'https://www.thelancet.com/rssfeed/lancet_online.xml',
    apiIndexedAt: '2026-12-01T14:55:00.000Z',
    rssEntryTimestamp: '2026-12-01T14:58:00.000Z',
    discoverySourcesList: ['PubMed E-utilities', 'The Lancet Official RSS'],
    metadataConflicts: [],
    authors: ['Author A'],
    abstract: 'A systematic review and meta-analysis.',
    abstractSource: 'Publisher Page',
    abstractRetrievedAt: '2026-12-01T15:00:00.000Z',
    abstractRetrievalStatus: 'AVAILABLE',
    abstractFailureReason: null,
    publisherPubDate: '2026-12-01',
    publisherPubDateRaw: '2026-12-01',
    publisherPubDateLabel: 'Published Online',
    publisherPubTimestamp: null,
    publisherPubHasTime: false,
    publisherPubTimezone: null,
    issuePubDate: null,
    printPubDate: null,
    rssPubDate: null,
    pubmedPubDate: null,
    crossrefPubDate: null,
    dateRetrievedAt: '2026-12-01T15:00:00.000Z',
    dateVerificationStatus: DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE,
    firstObservedAt: '2026-12-01T15:00:00.000Z',
    lastObservedAt: '2026-12-01T15:00:00.000Z',
    firstCycleId: 1,
    firstCycleKey: '2026-12-01',
    articleType: 'Review',
    isFlagged: true,
    detectedCategories: [ReviewCategory.SYSTEMATIC_REVIEW],
    detectionBases: [],
    systematicReviewStatus: SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED,
    effectiveSystematicReviewStatus: SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED,
    effectiveDetectedCategories: [ReviewCategory.SYSTEMATIC_REVIEW],
    classificationConfidence: 0.92,
    classificationExplanation: 'Confirmed SR.',
    timingClassification: TimingClassification.OBSERVED_IN_WINDOW,
    hasManualOverride: false,
    manualOverrideStatus: null,
    manualOverrideCategories: null,
    manualOverrideNote: null,
    manualOverrideAt: null,
    ...overrides,
  };
}

test('Iran clock snapshot computes Asia/Tehran local time and calendar rollover accurately', () => {
  // Dec 01, 2026 18:15 UTC -> Tehran (+03:30) = 21:45 on 2026-12-01
  const decEvening = getTehranClockSnapshot('2026-12-01T18:15:00.000Z');
  assert.equal(decEvening.tehranTime, '21:45');
  assert.equal(decEvening.tehranDateIso, '2026-12-01');

  // Jul 15, 2026 17:15 UTC -> Tehran (+03:30) = 20:45
  const julyEvening = getTehranClockSnapshot('2026-07-15T17:15:00.000Z');
  assert.equal(julyEvening.tehranTime, '20:45');
  assert.equal(julyEvening.tehranDateIso, '2026-07-15');

  // Date rollover test: 2026-12-01 22:00 UTC -> Tehran is already Dec 02 (01:30)
  const rollover = getTehranClockSnapshot('2026-12-01T22:00:00.000Z');
  assert.equal(rollover.tehranDateIso, '2026-12-02');
  assert.equal(rollover.tehranTime, '01:30');
});

test('monitoring schedule formats 18:30 -> 18:29 Iran local 23h 59m cycle cleanly', () => {
  // Dec 1 15:00 UTC = 18:30 Tehran; Dec 2 14:59 UTC = 18:29 Tehran next day
  const schedule = formatScheduleTehran({
    startUtc: '2026-12-01T15:00:00.000Z',
    endUtc: '2026-12-02T14:59:00.000Z',
  });
  assert.equal(schedule.iranStartTime, '18:30');
  assert.equal(schedule.iranEndTime, '18:29');
  assert.equal(schedule.iranEndsNextDay, true);
  assert.equal(schedule.iranRangeCompact, '18:30 → 18:29 (ایران)');
  assert.equal(schedule.iranGapRangeLabel, '18:29 تا 18:30');
});

test('computeTimeSincePublication returns Published X ago ONLY when publisher timestamp and timezone are verified', () => {
  const now = '2026-12-01T18:00:00.000Z';

  // Verified exact timestamp with timezone -> 30 seconds ago
  const justNow = computeTimeSincePublication(
    makeArticle({
      publisherPubTimestamp: '2026-12-01T17:59:30.000Z',
      publisherPubHasTime: true,
      publisherPubTimezone: 'UTC',
      dateVerificationStatus: DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE,
    }),
    now
  );
  assert.equal(justNow.isReliable, true);
  assert.equal(justNow.publishedAgoLabel, 'Published just now');

  // Verified exact timestamp -> 1 minute ago (singular) vs 15 minutes ago (plural)
  const oneMin = computeTimeSincePublication(
    makeArticle({
      publisherPubTimestamp: '2026-12-01T17:59:00.000Z',
      publisherPubHasTime: true,
      publisherPubTimezone: 'America/New_York',
    }),
    now
  );
  assert.equal(oneMin.publishedAgoLabel, 'Published 1 minute ago');

  const fifteenMins = computeTimeSincePublication(
    makeArticle({
      publisherPubTimestamp: '2026-12-01T17:45:00.000Z',
      publisherPubHasTime: true,
      publisherPubTimezone: 'UTC',
    }),
    now
  );
  assert.equal(fifteenMins.publishedAgoLabel, 'Published 15 minutes ago');

  // Verified exact timestamp -> 2 hours ago & 3 days ago
  const twoHours = computeTimeSincePublication(
    makeArticle({
      publisherPubTimestamp: '2026-12-01T16:00:00.000Z',
      publisherPubHasTime: true,
      publisherPubTimezone: 'UTC',
    }),
    now
  );
  assert.equal(twoHours.publishedAgoLabel, 'Published 2 hours ago');

  const threeDays = computeTimeSincePublication(
    makeArticle({
      publisherPubTimestamp: '2026-11-28T17:00:00.000Z',
      publisherPubHasTime: true,
      publisherPubTimezone: 'UTC',
    }),
    now
  );
  assert.equal(threeDays.publishedAgoLabel, 'Published 3 days ago');

  // Date-only publisher record -> MUST NOT invent a time
  const dateOnly = computeTimeSincePublication(
    makeArticle({
      publisherPubDate: '2026-12-01',
      publisherPubTimestamp: null,
      publisherPubHasTime: false,
      publisherPubTimezone: null,
    }),
    now
  );
  assert.equal(dateOnly.isReliable, false);
  assert.equal(dateOnly.publishedAgoLabel, null);
  assert.equal(dateOnly.uncertaintyMessage, 'Exact publication time unavailable');

  // Missing timezone even if timestamp string present -> MUST NOT claim exact elapsed time
  const unknownTz = computeTimeSincePublication(
    makeArticle({
      publisherPubTimestamp: '2026-12-01T16:00:00.000Z',
      publisherPubHasTime: true,
      publisherPubTimezone: null,
    }),
    now
  );
  assert.equal(unknownTz.isReliable, false);
  assert.equal(unknownTz.publishedAgoLabel, null);

  // Cloudflare-blocked with RSS date -> MUST NOT claim Published X ago; attributes RSS clearly
  const blockedWithRss = computeTimeSincePublication(
    makeArticle({
      publisherPubDate: null,
      publisherPubTimestamp: null,
      publisherPubHasTime: false,
      dateVerificationStatus: DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE,
      rssPubDate: '2026-12-01',
    }),
    now
  );
  assert.equal(blockedWithRss.isReliable, false);
  assert.equal(blockedWithRss.publishedAgoLabel, null);
  assert.deepEqual(blockedWithRss.referenceDateInfo, { source: 'RSS', date: '2026-12-01' });
});

test('formatFirstDetectedRelative never labels detection as Published', () => {
  const rel = formatFirstDetectedRelative('2026-12-01T17:00:00.000Z', '2026-12-01T18:00:00.000Z');
  assert.equal(rel, 'First detected 1 hour ago');
  assert.equal(rel?.includes('Published'), false);
});

test('formatUtcToTehranDateTime formats UTC timestamps strictly in Asia/Tehran', () => {
  assert.equal(formatUtcToTehranDateTime('2026-12-01T22:00:00.000Z'), '2026-12-02 01:30');
  assert.equal(formatUtcToTehranDateTime('2026-07-15T16:43:00.000Z'), '2026-07-15 20:13');
  assert.equal(formatUtcToTehranDateTime(null), '—');
});

test('groupArticlesByTehranDay deduplicates, groups by Asia/Tehran firstObservedAt, and sorts newest first', () => {
  // Now: 2026-12-02 10:00 UTC -> Tehran is 2026-12-02 13:30
  const now = '2026-12-02T10:00:00.000Z';

  // Article A observed at 2026-12-01 21:00 UTC -> Tehran is ALREADY 2026-12-02 00:30 (Today!)
  const a1 = makeArticle({ id: 101, firstObservedAt: '2026-12-01T21:00:00.000Z' });
  // Duplicate of 101 should be ignored
  const a1Dup = makeArticle({ id: 101, firstObservedAt: '2026-12-01T21:00:00.000Z' });
  // Article B observed at 2026-12-02 08:00 UTC -> Tehran is 2026-12-02 11:30 (Today, newer than A)
  const a2 = makeArticle({ id: 102, firstObservedAt: '2026-12-02T08:00:00.000Z' });
  // Article C observed at 2026-12-01 18:00 UTC -> Tehran is 2026-12-01 21:30 (Yesterday!)
  const a3 = makeArticle({ id: 103, firstObservedAt: '2026-12-01T18:00:00.000Z' });
  // Article D observed 4 days ago (Older)
  const a4 = makeArticle({ id: 104, firstObservedAt: '2026-11-28T12:00:00.000Z' });

  const groups = groupArticlesByTehranDay([a1, a1Dup, a3, a4, a2], now);
  assert.equal(groups.length, 3);

  assert.equal(groups[0].dateKey, '2026-12-02');
  assert.equal(groups[0].kind, 'today');
  assert.ok(groups[0].headerFa.startsWith('امروز'));
  assert.equal(groups[0].count, 2);
  assert.deepEqual(
    groups[0].articles.map((a) => a.id),
    [102, 101]
  );

  assert.equal(groups[1].dateKey, '2026-12-01');
  assert.equal(groups[1].kind, 'yesterday');
  assert.ok(groups[1].headerFa.startsWith('دیروز'));
  assert.equal(groups[1].count, 1);

  assert.equal(groups[2].dateKey, '2026-11-28');
  assert.equal(groups[2].kind, 'older');
  assert.equal(groups[2].count, 1);
});

test('centralized scientific terminology uses English terms with zero awkward Persian translations', () => {
  const forbidden = [
    'نظام‌مند',
    'چتری',
    'فراتحلیل',
    'مرور دامنه‌ای',
    'علامت‌گذاری‌شده',
    'نیازمند بررسی دستی',
  ];

  const allValues = [
    ...Object.values(CATEGORY_LABELS),
    ...Object.values(SR_STATUS_LABELS),
  ];

  for (const val of allValues) {
    for (const bad of forbidden) {
      assert.equal(
        val.includes(bad),
        false,
        `Found forbidden Persian translation "${bad}" in "${val}"`
      );
    }
  }

  assert.equal(CATEGORY_LABELS[ReviewCategory.SYSTEMATIC_REVIEW], 'Systematic Review');
  assert.equal(CATEGORY_LABELS[ReviewCategory.META_ANALYSIS], 'Meta-Analysis');
  assert.equal(CATEGORY_LABELS[ReviewCategory.NETWORK_META_ANALYSIS], 'Network Meta-Analysis');
  assert.equal(CATEGORY_LABELS[ReviewCategory.SCOPING_REVIEW], 'Scoping Review');
  assert.equal(CATEGORY_LABELS[ReviewCategory.UMBRELLA_REVIEW], 'Umbrella Review');
  assert.equal(CATEGORY_LABELS[ReviewCategory.OVERVIEW_OF_REVIEWS], 'Overview of Reviews');
  assert.equal(SR_STATUS_LABELS[SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED], 'Confirmed');
  assert.equal(SR_STATUS_LABELS[SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE], 'Probable');
  assert.equal(
    SR_STATUS_LABELS[SystematicReviewStatus.MANUAL_REVIEW_REQUIRED],
    'Manual Review Required'
  );
  assert.equal(
    SR_STATUS_LABELS[SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW],
    'Not Systematic Review'
  );
});

test('getEffectivePublicationDate & groupArticlesByPublicationDate sort accurately (desc/asc) and place unknown dates last', () => {
  const now = '2026-12-01T18:00:00.000Z';

  const aNewest = makeArticle({
    id: 1,
    publisherPubDate: '2026-12-01',
    pubmedPubDate: '2026-12-01',
    crossrefPubDate: '2026-12-01',
  });
  const aMid = makeArticle({
    id: 2,
    publisherPubDate: null,
    pubmedPubDate: '2026-11-26',
    crossrefPubDate: '2026-11-26',
  });
  const aOldRedeposit = makeArticle({
    id: 3,
    publisherPubDate: null,
    pubmedPubDate: '2026-09-02',
    crossrefPubDate: '2026-12-01',
  });
  const aUnknown = makeArticle({
    id: 4,
    publisherPubDate: null,
    pubmedPubDate: null,
    rssPubDate: null,
    crossrefPubDate: null,
  });

  // Multi-source consensus counting & print re-deposit protection
  const effNewest = getEffectivePublicationDate(aNewest);
  assert.equal(effNewest?.date, '2026-12-01');
  assert.equal(effNewest?.agreeingCount, 3);

  const effRedeposit = getEffectivePublicationDate(aOldRedeposit);
  assert.equal(effRedeposit?.date, '2026-09-02');

  assert.equal(getEffectivePublicationDate(aUnknown), null);

  // Descending (newest first, unknown last)
  const descGroups = groupArticlesByPublicationDate([aUnknown, aOldRedeposit, aMid, aNewest], now, 'desc');
  assert.deepEqual(
    descGroups.map((g) => g.dateKey),
    ['2026-12-01', '2026-11-26', '2026-09-02', 'unknown']
  );

  // Ascending (oldest first, unknown still last)
  const ascGroups = groupArticlesByPublicationDate([aUnknown, aNewest, aMid, aOldRedeposit], now, 'asc');
  assert.deepEqual(
    ascGroups.map((g) => g.dateKey),
    ['2026-09-02', '2026-11-26', '2026-12-01', 'unknown']
  );
});

test('buildArticlesCsv generates UTF-8 BOM CSV and neutralizes formula injection cells', () => {
  const csv = buildArticlesCsv([
    makeArticle({
      id: 9,
      title: '=HYPERLINK("http://evil","Click") Review',
      journal: 'BMJ',
      publisherPubDate: '2026-11-26',
      doi: '10.1136/bmj-2026-0001',
    }),
  ]);

  assert.ok(csv.startsWith('\uFEFF'), 'CSV should include UTF-8 BOM for Excel compatibility');
  assert.ok(csv.includes('Publication Date,Date Source,Journal,Title'), 'CSV should include headers');
  assert.ok(csv.includes("'=HYPERLINK"), 'Formula-starting title must be escaped with leading apostrophe');
  assert.ok(csv.includes('2026-11-26'), 'CSV must include authoritative publication date');
});

