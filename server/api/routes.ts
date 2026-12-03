import express, { Request, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { DateTime } from 'luxon';
import {
  ArticleDetailDTO,
  ArticleSourceRecord,
  ArticleSummaryDTO,
  DateVerificationStatus,
  DetectionBasis,
  DiscoverySourceType,
  ExtractedDateRecord,
  HealthCheckConditionMode,
  MetadataConflictDetail,
  MethodologicalIndicatorHit,
  ReviewCategory,
  SourceHealthStatus,
  SystematicReviewStatus,
  TimingClassification,
  VerificationState,
} from '../../shared/types';
import { AppConfig } from '../config';
import {
  createCustomSource,
  createDatabaseBackup,
  deleteAllArticles,
  deleteArticlesByIds,
  deleteCustomSource,
  listDatabaseBackups,
  reclassifyExistingArticleTimings,
} from '../database/db';
import {
  getAuthoritativePublicationDate,
  isArticlePublishedInDateRange,
  isArticlePublishedOnDate,
  isArticlePublishedWithinLastDays,
  normalizeTehranCycleStartTime,
} from '../monitoring/cycleManager';
import { MonitoringEngine, mapSourceRow, safeJsonParse } from '../monitoring/monitor';
import { PersistentMonitoringScheduler } from '../monitoring/scheduler';
import { validateOutboundUrl } from '../scrapers/base';
import { VALID_HEALTH_CHECK_MODES } from '../scrapers/sourceHealthChecker';
import { DEFAULT_DETECTION_DICTIONARY } from '../classification/categories';

const VALID_SR_STATUSES = new Set<string>(Object.values(SystematicReviewStatus));
const VALID_CATEGORIES = new Set<string>(Object.values(ReviewCategory));
const VALID_VERIFICATION_STATES = new Set<string>(Object.values(VerificationState));

function mapArticleSummary(
  row: Record<string, unknown>,
  sourcesMap?: Map<number, string[]>
): ArticleSummaryDTO {
  const id = Number(row.id);
  const detectedCategories = safeJsonParse<ReviewCategory[]>(row.detected_categories_json as string, []);
  const detectionBases = safeJsonParse<DetectionBasis[]>(row.detection_bases_json as string, []);
  const manualOverrideCategories = row.manual_override_categories_json
    ? safeJsonParse<ReviewCategory[]>(row.manual_override_categories_json as string, [])
    : null;
  const manualOverrideStatus = (row.manual_override_status as SystematicReviewStatus) || null;
  const systematicReviewStatus = String(row.systematic_review_status) as SystematicReviewStatus;
  const rawVerificationState = String(row.verification_state || '');
  const verificationState = VALID_VERIFICATION_STATES.has(rawVerificationState)
    ? (rawVerificationState as VerificationState)
    : VerificationState.API_DISCOVERED;
  const discoverySource = (row.discovery_source as string) || null;
  const mappedSources = sourcesMap?.get(id);
  const discoverySourcesList =
    mappedSources && mappedSources.length > 0
      ? mappedSources
      : discoverySource
        ? [discoverySource]
        : [];
  const metadataConflicts = safeJsonParse<MetadataConflictDetail[]>(
    row.metadata_conflicts_json as string,
    []
  );

  return {
    id,
    title: String(row.title),
    subtitle: (row.subtitle as string) || null,
    journal: String(row.journal),
    doi: (row.doi as string) || null,
    pmid: (row.pmid as string) || null,
    pmcid: (row.pmcid as string) || null,
    canonicalUrl: String(row.canonical_url),
    originalPublisherUrl: (row.original_publisher_url as string) || null,
    sourceRecordUrl: (row.source_record_url as string) || null,
    discoverySource,
    retrievalMethod: (row.retrieval_method as string) || null,
    verificationState,
    apiProvider: (row.api_provider as string) || null,
    rssFeedUrl: (row.rss_feed_url as string) || null,
    apiIndexedAt: (row.api_indexed_at as string) || null,
    rssEntryTimestamp: (row.rss_entry_timestamp as string) || null,
    discoverySourcesList,
    metadataConflicts,
    authors: safeJsonParse<string[]>(row.authors_json as string, []),
    abstract: (row.abstract as string) || null,
    abstractSource: (row.abstract_source as string) || null,
    abstractRetrievedAt: (row.abstract_retrieved_at as string) || null,
    abstractRetrievalStatus: String(row.abstract_retrieval_status),
    abstractFailureReason: (row.abstract_failure_reason as string) || null,
    publisherPubDate: (row.publisher_pub_date as string) || null,
    publisherPubDateRaw: (row.publisher_pub_date_raw as string) || null,
    publisherPubDateLabel: (row.publisher_pub_date_label as string) || null,
    publisherPubTimestamp: (row.publisher_pub_timestamp as string) || null,
    publisherPubHasTime: Number(row.publisher_pub_has_time) === 1,
    publisherPubTimezone: (row.publisher_pub_timezone as string) || null,
    issuePubDate: (row.issue_pub_date as string) || null,
    printPubDate: (row.print_pub_date as string) || null,
    rssPubDate: (row.rss_pub_date as string) || null,
    pubmedPubDate: (row.pubmed_pub_date as string) || null,
    crossrefPubDate: (row.crossref_pub_date as string) || null,
    dateRetrievedAt: (row.date_retrieved_at as string) || null,
    dateVerificationStatus: String(row.date_verification_status) as DateVerificationStatus,
    firstObservedAt: String(row.first_observed_at),
    lastObservedAt: String(row.last_observed_at),
    firstCycleId: row.first_cycle_id != null ? Number(row.first_cycle_id) : null,
    firstCycleKey: (row.first_cycle_key as string) || null,
    articleType: (row.article_type as string) || null,
    isFlagged: Number(row.is_flagged) === 1,
    detectedCategories,
    detectionBases,
    systematicReviewStatus,
    effectiveSystematicReviewStatus: manualOverrideStatus || systematicReviewStatus,
    effectiveDetectedCategories: manualOverrideCategories || detectedCategories,
    classificationConfidence: Number(row.classification_confidence || 0),
    classificationExplanation: String(row.classification_explanation || ''),
    timingClassification: String(row.timing_classification) as TimingClassification,
    hasManualOverride: Boolean(manualOverrideStatus || manualOverrideCategories),
    manualOverrideStatus,
    manualOverrideCategories,
    manualOverrideNote: (row.manual_override_note as string) || null,
    manualOverrideAt: (row.manual_override_at as string) || null,
  };
}

export function createApiRouter(params: {
  db: DatabaseSync;
  config: AppConfig;
  engine: MonitoringEngine;
  scheduler: PersistentMonitoringScheduler;
}) {
  const { db, config, engine, scheduler } = params;
  const router = express.Router();

  // 0. Healthcheck (lightweight, read-only)
  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      monitoringRunning: scheduler.isRunning(),
      isScanningNow: engine.getIsScanning(),
      timestamp: DateTime.utc().toISO(),
    });
  });

  // 1. Monitoring Overview
  router.get('/overview', (_req: Request, res: Response) => {
    const cycle = engine.ensureCurrentCycle();
    const windowInfo = cycle.windowInfo;
    const sources = engine.listSources();
    const activeSourcesCount = sources.filter((s) => s.enabled).length;
    const errorSourcesCount = sources.filter(
      (s) => s.enabled && (s.status === SourceHealthStatus.ERROR || s.status === SourceHealthStatus.TEMPORARILY_UNAVAILABLE)
    ).length;

    const allCounts = db
      .prepare(`
        SELECT
          COUNT(*) AS totalArticles,
          SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS totalFlagged,
          SUM(CASE WHEN timing_classification != ? THEN 1 ELSE 0 END) AS inWindowArticles,
          SUM(CASE WHEN is_flagged = 1 AND timing_classification != ? THEN 1 ELSE 0 END) AS inWindowFlagged,
          SUM(CASE WHEN is_flagged = 1 AND timing_classification = ? THEN 1 ELSE 0 END) AS outsideWindowFlagged,
          SUM(CASE WHEN timing_classification != ? AND COALESCE(manual_override_status, systematic_review_status) = ? THEN 1 ELSE 0 END) AS confirmed,
          SUM(CASE WHEN timing_classification != ? AND COALESCE(manual_override_status, systematic_review_status) = ? THEN 1 ELSE 0 END) AS probable,
          SUM(CASE WHEN timing_classification != ? AND COALESCE(manual_override_status, systematic_review_status) = ? THEN 1 ELSE 0 END) AS manualReview,
          SUM(CASE WHEN is_flagged = 1 AND timing_classification != ? AND COALESCE(manual_override_status, systematic_review_status) = ? THEN 1 ELSE 0 END) AS otherSynthesis,
          SUM(CASE WHEN is_flagged = 1 AND timing_classification != ? AND (
            date_verification_status IN (?, ?, ?) OR
            timing_classification IN (?, ?, ?)
          ) THEN 1 ELSE 0 END) AS uncertainDates
        FROM articles
      `)
      .get(
        TimingClassification.OUTSIDE_WINDOW,
        TimingClassification.OUTSIDE_WINDOW,
        TimingClassification.OUTSIDE_WINDOW,
        TimingClassification.OUTSIDE_WINDOW,
        SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED,
        TimingClassification.OUTSIDE_WINDOW,
        SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE,
        TimingClassification.OUTSIDE_WINDOW,
        SystematicReviewStatus.MANUAL_REVIEW_REQUIRED,
        TimingClassification.OUTSIDE_WINDOW,
        SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW,
        TimingClassification.OUTSIDE_WINDOW,
        DateVerificationStatus.NOT_AVAILABLE_ON_ARTICLE_PAGE,
        DateVerificationStatus.ARTICLE_PAGE_UNREACHABLE,
        DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE,
        TimingClassification.DATE_ONLY_UNCERTAIN,
        TimingClassification.INITIAL_SCAN_UNVERIFIED,
        TimingClassification.RECOVERED_AFTER_DOWNTIME
      ) as Record<string, number | null>;

    const cycleCounts = engine.getCycleStats(cycle.cycleId);
    const last7DaysTotals = engine.getRecentDaysStats(7);
    const lastSuccessRow = db
      .prepare("SELECT MAX(ended_at) AS lastSuccess FROM scan_runs WHERE status = 'SUCCESS'")
      .get() as { lastSuccess: string | null };

    const cycleRow = db
      .prepare('SELECT scan_count, baseline_completed, status, downtime_json FROM monitoring_cycles WHERE id = ?')
      .get(cycle.cycleId) as Record<string, unknown> | undefined;

    res.json({
      monitoringRunning: scheduler.isRunning(),
      isScanningNow: engine.getIsScanning(),
      windowInfo,
      activeCycle: {
        id: cycle.cycleId,
        cycleKey: cycle.cycleKey,
        status: cycleRow?.status || (windowInfo.isWindowActive ? 'ACTIVE' : 'COMPLETED'),
        scanCount: Number(cycleRow?.scan_count || 0),
        baselineCompleted: Number(cycleRow?.baseline_completed || 0) === 1,
        downtimes: safeJsonParse<Array<Record<string, unknown>>>(cycleRow?.downtime_json as string, []),
      },
      nextScheduledScanUtc: scheduler.getNextScheduledScanUtc(),
      lastSuccessfulScanUtc: lastSuccessRow?.lastSuccess || null,
      sourcesSummary: {
        totalConfigured: sources.length,
        activeSources: activeSourcesCount,
        errorSources: errorSourcesCount,
      },
      totals: {
        totalDiscovered: Number(allCounts.inWindowArticles || 0),
        totalFlagged: Number(allCounts.inWindowFlagged || 0),
        confirmedSystematicReviews: Number(allCounts.confirmed || 0),
        probableSystematicReviews: Number(allCounts.probable || 0),
        manualReviewRequired: Number(allCounts.manualReview || 0),
        otherEvidenceSynthesis: Number(allCounts.otherSynthesis || 0),
        uncertainPublicationDates: Number(allCounts.uncertainDates || 0),
      },
      archiveTotals: {
        totalDiscovered: Number(allCounts.totalArticles || 0),
        totalFlagged: Number(allCounts.totalFlagged || 0),
        outsideWindowFlagged: Number(allCounts.outsideWindowFlagged || 0),
      },
      last7DaysTotals,
      currentCycleTotals: cycleCounts,
      lastScanSummary: engine.getLastScanSummary(),
      aiConfigured: Boolean(config.geminiApiKey),
      aiEnabled: engine.getRuntimeSettings().aiClassificationEnabled,
    });
  });

  // 2. Monitoring Controls
  router.post('/monitoring/start', (_req: Request, res: Response) => {
    scheduler.start(false);
    res.json({ ok: true, monitoringRunning: scheduler.isRunning(), nextScheduledScanUtc: scheduler.getNextScheduledScanUtc() });
  });

  router.post('/monitoring/stop', (_req: Request, res: Response) => {
    scheduler.stop();
    res.json({ ok: true, monitoringRunning: scheduler.isRunning() });
  });

  router.post('/monitoring/scan-now', async (_req: Request, res: Response) => {
    try {
      const summary = await engine.runScanAllSources({ triggerType: 'MANUAL_SCAN_NOW' });
      res.json({ ok: true, summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(409).json({ ok: false, error: msg });
    }
  });

  router.post('/monitoring/scan-last-7-days', async (req: Request, res: Response) => {
    try {
      const rawDays = Number((req.body as { days?: unknown } | undefined)?.days ?? 7);
      const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(30, Math.floor(rawDays))) : 7;
      const summary = await engine.runRecentDaysScan({ days });
      res.json({ ok: true, summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(409).json({ ok: false, error: msg });
    }
  });

  router.post('/monitoring/extract-by-date', async (req: Request, res: Response) => {
    const rawDate = typeof (req.body as { date?: unknown } | undefined)?.date === 'string'
      ? (req.body as { date: string }).date.trim()
      : '';

    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      res.status(400).json({ ok: false, error: 'فرمت تاریخ نامعتبر است. لطفاً یک تاریخ معتبر به‌صورت YYYY-MM-DD انتخاب کنید.' });
      return;
    }

    const parsedDate = DateTime.fromISO(rawDate, { zone: 'utc' });
    const tomorrowUtc = DateTime.utc().plus({ days: 1 }).endOf('day');
    if (!parsedDate.isValid || rawDate < '2000-01-01' || parsedDate > tomorrowUtc) {
      res.status(400).json({ ok: false, error: 'تاریخ انتخاب‌شده باید بین سال ۲۰۰۰ تا امروز باشد.' });
      return;
    }

    try {
      const summary = await engine.runExactDateScan({ targetDate: rawDate });
      res.json({ ok: true, summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(409).json({ ok: false, error: msg });
    }
  });

  router.post('/monitoring/extract-by-range', async (req: Request, res: Response) => {
    const body = (req.body || {}) as { fromDate?: unknown; toDate?: unknown };
    const fromDate = typeof body.fromDate === 'string' ? body.fromDate.trim() : '';
    const toDate = typeof body.toDate === 'string' ? body.toDate.trim() : '';

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      res.status(400).json({
        ok: false,
        error: 'فرمت بازه تاریخی نامعتبر است. لطفاً تاریخ شروع و پایان را به‌صورت YYYY-MM-DD انتخاب کنید.',
      });
      return;
    }

    const parsedFrom = DateTime.fromISO(fromDate, { zone: 'utc' });
    const parsedTo = DateTime.fromISO(toDate, { zone: 'utc' });
    const tomorrowUtc = DateTime.utc().plus({ days: 1 }).endOf('day');
    if (
      !parsedFrom.isValid ||
      !parsedTo.isValid ||
      fromDate < '2000-01-01' ||
      parsedFrom > parsedTo ||
      parsedTo > tomorrowUtc
    ) {
      res.status(400).json({
        ok: false,
        error: 'بازه تاریخی باید بین سال ۲۰۰۰ تا امروز بوده و تاریخ شروع قبل یا مساوی تاریخ پایان باشد.',
      });
      return;
    }

    const spanDays = Math.max(1, Math.round(parsedTo.diff(parsedFrom, 'days').days) + 1);
    if (spanDays > 180) {
      res.status(400).json({
        ok: false,
        error: 'حداکثر طول بازه جستجوی تاریخی ۱۸۰ روز است.',
      });
      return;
    }

    try {
      const summary = await engine.runDateRangeScan({ fromDate, toDate });
      res.json({ ok: true, summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(409).json({ ok: false, error: msg });
    }
  });

  // 3. Sources Management (9 core journals + unlimited user-added custom journals)
  router.get('/sources', (_req: Request, res: Response) => {
    res.json({ sources: engine.listSources() });
  });

  router.post('/sources/health-check', async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawMode = typeof body.mode === 'string' ? body.mode.trim() : 'standard';
    if (!VALID_HEALTH_CHECK_MODES.includes(rawMode as HealthCheckConditionMode)) {
      res.status(400).json({ error: 'حالت بررسی دسترسی انتخاب‌شده معتبر نیست.' });
      return;
    }

    let sourceId: number | undefined;
    if (body.sourceId !== undefined && body.sourceId !== null && body.sourceId !== '') {
      const parsedId = Number(body.sourceId);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        res.status(400).json({ error: 'شناسه منبع نامعتبر است.' });
        return;
      }
      const exists = engine.listSources().some((s) => s.id === parsedId);
      if (!exists) {
        res.status(404).json({ error: 'منبع مورد نظر یافت نشد.' });
        return;
      }
      sourceId = parsedId;
    }

    const onlyEnabled = typeof body.onlyEnabled === 'boolean' ? body.onlyEnabled : true;
    let timeoutMs: number | undefined;
    if (body.timeoutMs !== undefined && body.timeoutMs !== null && body.timeoutMs !== '') {
      const parsedTimeout = Number(body.timeoutMs);
      if (!Number.isFinite(parsedTimeout) || parsedTimeout < 1500 || parsedTimeout > 30000) {
        res.status(400).json({ error: 'مقدار تایم‌اوت باید بین ۱۵۰۰ تا ۳۰۰۰۰ میلی‌ثانیه باشد.' });
        return;
      }
      timeoutMs = Math.floor(parsedTimeout);
    }

    try {
      const report = await engine.runSourcesHealthCheck({
        sourceId,
        mode: rawMode as HealthCheckConditionMode,
        onlyEnabled,
        timeoutMs,
      });
      res.json({ ok: true, report });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: `خطا در بررسی وضعیت دسترسی منابع: ${msg}` });
    }
  });

  router.post('/sources', (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const journalName = typeof body.journalName === 'string' ? body.journalName.trim().slice(0, 140) : '';
    if (journalName.length < 2) {
      res.status(400).json({ error: 'نام مجله / منبع علمی باید حداقل ۲ کاراکتر باشد.' });
      return;
    }

    const websiteUrl = typeof body.websiteUrl === 'string' ? body.websiteUrl.trim() : '';
    if (websiteUrl) {
      try {
        validateOutboundUrl(websiteUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'نشانی وب‌سایت نامعتبر است.' });
        return;
      }
    }

    const cfg = body.configJson && typeof body.configJson === 'object' ? (body.configJson as Record<string, unknown>) : {};
    const rawRss = typeof body.rssUrl === 'string' ? body.rssUrl : typeof cfg.rssUrl === 'string' ? cfg.rssUrl : '';
    const rssUrl = rawRss.trim();
    if (rssUrl) {
      try {
        validateOutboundUrl(rssUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'نشانی فید RSS نامعتبر است.' });
        return;
      }
    }

    const rawIssn = typeof body.issn === 'string' ? body.issn : typeof cfg.issn === 'string' ? cfg.issn : '';
    const issn = rawIssn.trim().slice(0, 32);
    if (issn && !/^\d{4}-?\d{3}[\dXx]$/.test(issn)) {
      res.status(400).json({ error: 'فرمت ISSN معتبر نیست (مثال: 1469-493X).' });
      return;
    }

    const rawPubmedQuery =
      typeof body.pubmedQuery === 'string' ? body.pubmedQuery : typeof cfg.pubmedQuery === 'string' ? cfg.pubmedQuery : '';
    const pubmedQuery = rawPubmedQuery.trim().slice(0, 240);

    const rawSelector =
      typeof body.articleLinkSelector === 'string'
        ? body.articleLinkSelector
        : typeof cfg.articleLinkSelector === 'string'
          ? cfg.articleLinkSelector
          : '';
    const articleLinkSelector = rawSelector.trim().slice(0, 200);

    if (!websiteUrl && !rssUrl && !issn && !pubmedQuery) {
      res.status(400).json({
        error: 'حداقل یکی از موارد نشانی وب‌سایت، فید RSS، ISSN یا عبارت PubMed را برای پایش مجله وارد کنید.',
      });
      return;
    }

    let pollingIntervalMinutes: number | null = null;
    if (body.pollingIntervalMinutes !== undefined && body.pollingIntervalMinutes !== null && body.pollingIntervalMinutes !== '') {
      const parsed = Number(body.pollingIntervalMinutes);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1440) {
        res.status(400).json({ error: 'بازه پایش منبع باید بین ۱ تا ۱۴۴۰ دقیقه باشد.' });
        return;
      }
      pollingIntervalMinutes = Math.floor(parsed);
    }

    const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;

    const newId = createCustomSource(db, {
      journalName,
      websiteUrl,
      rssUrl,
      issn,
      pubmedQuery,
      articleLinkSelector,
      enabled,
      pollingIntervalMinutes,
    });

    const created = db.prepare('SELECT * FROM sources WHERE id = ?').get(newId) as Record<string, unknown>;
    engine.logEvent({
      severity: 'INFO',
      component: 'SOURCES',
      sourceSlug: String(created.slug),
      eventType: 'CUSTOM_SOURCE_ADDED',
      message: `منبع علمی جدید «${journalName}» به فهرست پایش اضافه شد.`,
    });

    res.status(201).json({ source: mapSourceRow(created) });
  });

  router.patch('/sources/:id', (req: Request, res: Response) => {
    const sourceId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'شناسه منبع نامعتبر است.' });
      return;
    }

    const existing = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'منبع مورد نظر یافت نشد.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const current = mapSourceRow(existing);
    const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : current.enabled;
    let nextName = current.journalName;
    let nextUrl = current.websiteUrl;
    let nextInterval = current.pollingIntervalMinutes;
    const nextConfig = { ...current.configJson };

    if (typeof body.journalName === 'string' && body.journalName.trim().length > 0) {
      nextName = body.journalName.trim().slice(0, 140);
    }

    if (typeof body.websiteUrl === 'string') {
      const trimmedUrl = body.websiteUrl.trim();
      if (trimmedUrl.length > 0) {
        try {
          validateOutboundUrl(trimmedUrl);
          nextUrl = trimmedUrl;
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'نشانی وب‌سایت نامعتبر است.' });
          return;
        }
      } else {
        nextUrl = '';
      }
    }

    if (body.pollingIntervalMinutes === null || body.pollingIntervalMinutes === '') {
      nextInterval = null;
    } else if (body.pollingIntervalMinutes !== undefined) {
      const parsed = Number(body.pollingIntervalMinutes);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1440) {
        res.status(400).json({ error: 'بازه پایش منبع باید بین ۱ تا ۱۴۴۰ دقیقه باشد.' });
        return;
      }
      nextInterval = Math.floor(parsed);
    }

    if (body.configJson && typeof body.configJson === 'object') {
      const cfg = body.configJson as Record<string, unknown>;
      if (typeof cfg.rssUrl === 'string') {
        const rssTrimmed = cfg.rssUrl.trim();
        if (rssTrimmed.length > 0) {
          try {
            validateOutboundUrl(rssTrimmed);
            nextConfig.rssUrl = rssTrimmed;
          } catch (err) {
            res.status(400).json({ error: err instanceof Error ? err.message : 'نشانی فید RSS نامعتبر است.' });
            return;
          }
        } else {
          nextConfig.rssUrl = '';
        }
      }
      if (typeof cfg.articleLinkSelector === 'string') {
        nextConfig.articleLinkSelector = cfg.articleLinkSelector.trim().slice(0, 200);
      }
      if (typeof cfg.issn === 'string') {
        const issnTrimmed = cfg.issn.trim().slice(0, 32);
        if (issnTrimmed && !/^\d{4}-?\d{3}[\dXx]$/.test(issnTrimmed)) {
          res.status(400).json({ error: 'فرمت ISSN معتبر نیست (مثال: 1469-493X).' });
          return;
        }
        nextConfig.issn = issnTrimmed;
      }
      if (typeof cfg.pubmedQuery === 'string') {
        nextConfig.pubmedQuery = cfg.pubmedQuery.trim().slice(0, 240);
      }
    }

    const hasCustomChannel =
      Boolean(nextUrl) ||
      Boolean(typeof nextConfig.rssUrl === 'string' && nextConfig.rssUrl.trim()) ||
      Boolean(typeof nextConfig.issn === 'string' && nextConfig.issn.trim()) ||
      Boolean(typeof nextConfig.pubmedQuery === 'string' && nextConfig.pubmedQuery.trim());

    if (nextEnabled && current.isCustomSource && !hasCustomChannel) {
      res.status(400).json({ error: 'برای فعال‌سازی منبع سفارشی، حداقل نشانی وب‌سایت، فید RSS، ISSN یا عبارت PubMed را وارد کنید.' });
      return;
    }

    const nextStatus = nextEnabled
      ? current.status === SourceHealthStatus.DISABLED
        ? SourceHealthStatus.WORKING
        : current.status
      : SourceHealthStatus.DISABLED;

    const now = DateTime.utc().toISO() || new Date().toISOString();
    db.prepare(`
      UPDATE sources
      SET journal_name = ?, website_url = ?, enabled = ?, polling_interval_minutes = ?,
          status = ?, config_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
      nextName,
      nextUrl,
      nextEnabled ? 1 : 0,
      nextInterval,
      nextStatus,
      JSON.stringify(nextConfig),
      now,
      sourceId
    );

    const updated = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId) as Record<string, unknown>;
    res.json({ source: mapSourceRow(updated) });
  });

  router.delete('/sources/:id', (req: Request, res: Response) => {
    const sourceId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'شناسه منبع نامعتبر است.' });
      return;
    }

    const outcome = deleteCustomSource(db, sourceId);
    if (!outcome.ok) {
      if (outcome.reason === 'NOT_FOUND') {
        res.status(404).json({ error: 'منبع مورد نظر یافت نشد.' });
        return;
      }
      res.status(403).json({ error: 'حذف ۹ مجله اصلی سامانه مجاز نیست؛ می‌توانید آن را غیرفعال کنید.' });
      return;
    }

    engine.logEvent({
      severity: 'INFO',
      component: 'SOURCES',
      sourceSlug: outcome.slug,
      eventType: 'CUSTOM_SOURCE_REMOVED',
      message: `منبع سفارشی «${outcome.journalName}» از فهرست پایش حذف شد.`,
    });

    res.json({ ok: true, deletedId: sourceId });
  });

  // 4. Flagged & Discovered Articles Table (Searchable, Sortable, Filterable)
  router.get('/articles', (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const flaggedOnly = req.query.flaggedOnly !== 'false';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const srStatus = typeof req.query.srStatus === 'string' ? req.query.srStatus.trim() : '';
    const verificationState = typeof req.query.verificationState === 'string' ? req.query.verificationState.trim() : '';
    const journal = typeof req.query.journal === 'string' ? req.query.journal.trim() : '';
    const cycleIdParam = typeof req.query.cycleId === 'string' ? req.query.cycleId.trim() : '';
    const currentCycleOnly = req.query.currentCycleOnly === 'true';
    const windowScope = typeof req.query.windowScope === 'string' ? req.query.windowScope.trim() : '';
    const targetDate = typeof req.query.targetDate === 'string' ? req.query.targetDate.trim() : '';
    const rangeFrom = typeof req.query.rangeFrom === 'string' ? req.query.rangeFrom.trim() : '';
    const rangeTo = typeof req.query.rangeTo === 'string' ? req.query.rangeTo.trim() : '';
    const uncertainDatesOnly = req.query.uncertainDatesOnly === 'true';
    const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
    const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
    const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'publication_date';
    const sortDir = req.query.sortDir === 'asc' ? 'ASC' : 'DESC';

    const where: string[] = [];
    const args: Array<string | number> = [];

    if (flaggedOnly) {
      where.push('a.is_flagged = 1');
    }

    if (q) {
      where.push('(a.title LIKE ? OR COALESCE(a.subtitle, \'\') LIKE ? OR COALESCE(a.doi, \'\') LIKE ? OR a.journal LIKE ? OR COALESCE(a.abstract, \'\') LIKE ?)');
      const like = `%${q}%`;
      args.push(like, like, like, like, like);
    }

    if (category && VALID_CATEGORIES.has(category)) {
      where.push("COALESCE(a.manual_override_categories_json, a.detected_categories_json) LIKE ?");
      args.push(`%"${category}"%`);
    }

    if (srStatus && VALID_SR_STATUSES.has(srStatus)) {
      where.push('COALESCE(a.manual_override_status, a.systematic_review_status) = ?');
      args.push(srStatus);
    }

    if (verificationState && VALID_VERIFICATION_STATES.has(verificationState)) {
      where.push('a.verification_state = ?');
      args.push(verificationState);
    }

    if (journal) {
      where.push('a.journal = ?');
      args.push(journal);
    }

    if (windowScope === 'active_window') {
      const cycle = engine.ensureCurrentCycle();
      where.push('a.first_cycle_id = ?');
      args.push(cycle.cycleId);
      where.push('a.timing_classification != ?');
      args.push(TimingClassification.OUTSIDE_WINDOW);
    } else if (windowScope === 'all_in_window') {
      where.push('a.timing_classification != ?');
      args.push(TimingClassification.OUTSIDE_WINDOW);
    } else if (currentCycleOnly) {
      const cycle = engine.ensureCurrentCycle();
      where.push('a.first_cycle_id = ?');
      args.push(cycle.cycleId);
      if (windowScope !== 'all') {
        where.push('a.timing_classification != ?');
        args.push(TimingClassification.OUTSIDE_WINDOW);
      }
    } else if (cycleIdParam) {
      const parsedCycleId = Number.parseInt(cycleIdParam, 10);
      if (Number.isFinite(parsedCycleId)) {
        where.push('a.first_cycle_id = ?');
        args.push(parsedCycleId);
      }
    }

    if (uncertainDatesOnly) {
      where.push(`(
        a.date_verification_status IN (?, ?, ?) OR
        a.timing_classification IN (?, ?, ?)
      )`);
      args.push(
        DateVerificationStatus.NOT_AVAILABLE_ON_ARTICLE_PAGE,
        DateVerificationStatus.ARTICLE_PAGE_UNREACHABLE,
        DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE,
        TimingClassification.DATE_ONLY_UNCERTAIN,
        TimingClassification.INITIAL_SCAN_UNVERIFIED,
        TimingClassification.RECOVERED_AFTER_DOWNTIME
      );
    }

    if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
      where.push('COALESCE(a.publisher_pub_date, substr(a.first_observed_at, 1, 10)) >= ?');
      args.push(dateFrom);
    }
    if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
      where.push('COALESCE(a.publisher_pub_date, substr(a.first_observed_at, 1, 10)) <= ?');
      args.push(dateTo);
    }

    const effectivePubDateSql =
      "COALESCE(a.publisher_pub_date, a.pubmed_pub_date, a.rss_pub_date, a.crossref_pub_date, '')";
    const allowedSortColumns: Record<string, string> = {
      publication_date: effectivePubDateSql,
      publisher_pub_date: effectivePubDateSql,
      first_observed_at: 'a.first_observed_at',
      title: 'a.title',
      journal: 'a.journal',
      systematic_review_status: 'COALESCE(a.manual_override_status, a.systematic_review_status)',
      classification_confidence: 'a.classification_confidence',
    };
    const orderCol = allowedSortColumns[sortBy] || effectivePubDateSql;
    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const queryLimit =
      windowScope === 'last_7_days' || windowScope === 'specific_date' || windowScope === 'date_range'
        ? 2500
        : 500;

    const rawRows = db
      .prepare(`
        SELECT a.*, mc.cycle_key AS first_cycle_key
        FROM articles a
        LEFT JOIN monitoring_cycles mc ON mc.id = a.first_cycle_id
        ${whereClause}
        ORDER BY ${orderCol} ${sortDir}, a.first_observed_at DESC, a.id DESC
        LIMIT ${queryLimit}
      `)
      .all(...args) as Array<Record<string, unknown>>;

    let rows = rawRows;
    if (windowScope === 'last_7_days') {
      rows = rawRows.filter((r) =>
        isArticlePublishedWithinLastDays({
          days: 7,
          publisherPubDate: (r.publisher_pub_date as string | null) || null,
          publisherTimestampUtc: (r.publisher_pub_timestamp as string | null) || null,
          rssPubDate: (r.rss_pub_date as string | null) || null,
          pubmedPubDate: (r.pubmed_pub_date as string | null) || null,
          crossrefPubDate: (r.crossref_pub_date as string | null) || null,
          rssEntryTimestamp: (r.rss_entry_timestamp as string | null) || null,
          apiIndexedAt: (r.api_indexed_at as string | null) || null,
        })
      );
    } else if (windowScope === 'specific_date') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        rows = rawRows.filter((r) =>
          isArticlePublishedOnDate({
            targetDate,
            publisherPubDate: (r.publisher_pub_date as string | null) || null,
            publisherTimestampUtc: (r.publisher_pub_timestamp as string | null) || null,
            rssPubDate: (r.rss_pub_date as string | null) || null,
            pubmedPubDate: (r.pubmed_pub_date as string | null) || null,
            crossrefPubDate: (r.crossref_pub_date as string | null) || null,
            rssEntryTimestamp: (r.rss_entry_timestamp as string | null) || null,
            apiIndexedAt: (r.api_indexed_at as string | null) || null,
          })
        );
      } else {
        rows = [];
      }
    } else if (windowScope === 'date_range') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(rangeFrom) && /^\d{4}-\d{2}-\d{2}$/.test(rangeTo)) {
        rows = rawRows.filter((r) =>
          isArticlePublishedInDateRange({
            fromDate: rangeFrom,
            toDate: rangeTo,
            publisherPubDate: (r.publisher_pub_date as string | null) || null,
            publisherTimestampUtc: (r.publisher_pub_timestamp as string | null) || null,
            rssPubDate: (r.rss_pub_date as string | null) || null,
            pubmedPubDate: (r.pubmed_pub_date as string | null) || null,
            crossrefPubDate: (r.crossref_pub_date as string | null) || null,
            rssEntryTimestamp: (r.rss_entry_timestamp as string | null) || null,
            apiIndexedAt: (r.api_indexed_at as string | null) || null,
          })
        );
      } else {
        rows = [];
      }
    }

    if (sortBy === 'publication_date' || sortBy === 'publisher_pub_date') {
      rows = [...rows].sort((a, b) => {
        const authA = getAuthoritativePublicationDate({
          publisherPubDate: (a.publisher_pub_date as string | null) || null,
          publisherTimestampUtc: (a.publisher_pub_timestamp as string | null) || null,
          rssPubDate: (a.rss_pub_date as string | null) || null,
          pubmedPubDate: (a.pubmed_pub_date as string | null) || null,
          crossrefPubDate: (a.crossref_pub_date as string | null) || null,
          rssEntryTimestamp: (a.rss_entry_timestamp as string | null) || null,
          apiIndexedAt: (a.api_indexed_at as string | null) || null,
        });
        const authB = getAuthoritativePublicationDate({
          publisherPubDate: (b.publisher_pub_date as string | null) || null,
          publisherTimestampUtc: (b.publisher_pub_timestamp as string | null) || null,
          rssPubDate: (b.rss_pub_date as string | null) || null,
          pubmedPubDate: (b.pubmed_pub_date as string | null) || null,
          crossrefPubDate: (b.crossref_pub_date as string | null) || null,
          rssEntryTimestamp: (b.rss_entry_timestamp as string | null) || null,
          apiIndexedAt: (b.api_indexed_at as string | null) || null,
        });

        // Always keep articles with unknown publication dates at the bottom
        if (!authA && !authB) {
          return String(b.first_observed_at || '').localeCompare(String(a.first_observed_at || ''));
        }
        if (!authA) return 1;
        if (!authB) return -1;

        if (authA !== authB) {
          return sortDir === 'ASC' ? authA.localeCompare(authB) : authB.localeCompare(authA);
        }

        const obsCmp = String(b.first_observed_at || '').localeCompare(String(a.first_observed_at || ''));
        if (obsCmp !== 0) return obsCmp;
        return Number(b.id) - Number(a.id);
      });
    }

    if (rows.length > 500) {
      rows = rows.slice(0, 500);
    }

    const sourcesMap = new Map<number, string[]>();
    if (rows.length > 0) {
      const ids = rows.map((r) => Number(r.id)).filter((id) => Number.isFinite(id));
      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(', ');
        const srcRows = db
          .prepare(`
            SELECT article_id, provider_name
            FROM article_sources
            WHERE article_id IN (${placeholders})
            ORDER BY discovered_at ASC, id ASC
          `)
          .all(...ids) as Array<{ article_id: number; provider_name: string }>;
        for (const sr of srcRows) {
          const list = sourcesMap.get(sr.article_id) || [];
          if (!list.includes(sr.provider_name)) {
            list.push(sr.provider_name);
          }
          sourcesMap.set(sr.article_id, list);
        }
      }
    }

    res.json({ articles: rows.map((r) => mapArticleSummary(r, sourcesMap)), total: rows.length });
  });

  // 4a. Delete Selected Articles or Clear All Stored Articles
  router.delete('/articles', (req: Request, res: Response) => {
    const body = (req.body || {}) as { ids?: unknown; deleteAll?: unknown };
    const now = DateTime.utc().toISO() || new Date().toISOString();

    if (body.deleteAll === true) {
      const deletedCount = deleteAllArticles(db);
      engine.logEvent({
        severity: 'INFO',
        component: 'DATABASE',
        eventType: 'ARTICLES_CLEARED_ALL',
        message: `تمامی مقالات ذخیره‌شده (${deletedCount} مقاله) توسط کاربر پاک‌سازی شدند.`,
        details: { deletedCount },
        timestamp: now,
      });
      res.json({ ok: true, deletedCount });
      return;
    }

    if (!Array.isArray(body.ids) || body.ids.length === 0) {
      res.status(400).json({ ok: false, error: 'لطفاً حداقل یک مقاله برای حذف انتخاب کنید.' });
      return;
    }

    if (body.ids.length > 1000) {
      res.status(400).json({ ok: false, error: 'حداکثر ۱۰۰۰ مقاله در هر درخواست قابل حذف است.' });
      return;
    }

    const validIds = body.ids.filter(
      (id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0
    );
    if (validIds.length === 0) {
      res.status(400).json({ ok: false, error: 'شناسه مقالات انتخاب‌شده نامعتبر است.' });
      return;
    }

    const deletedCount = deleteArticlesByIds(db, validIds);
    engine.logEvent({
      severity: 'INFO',
      component: 'DATABASE',
      eventType: 'ARTICLES_DELETED_SELECTED',
      message: `${deletedCount} مقاله انتخاب‌شده توسط کاربر حذف شد.`,
      details: { deletedCount, requestedIdsCount: validIds.length },
      timestamp: now,
    });
    res.json({ ok: true, deletedCount });
  });

  // 4b. Analytics & Charts (Real SQLite deduplicated daily discovery counts in Asia/Tehran)
  router.get('/analytics', (req: Request, res: Response) => {
    const rangeParam = typeof req.query.range === 'string' ? req.query.range : '30d';
    const fromParam = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const toParam = typeof req.query.to === 'string' ? req.query.to.trim() : '';

    const TEHRAN = 'Asia/Tehran';
    const nowTehran = DateTime.utc().setZone(TEHRAN).startOf('day');

    let startTehran: DateTime;
    let endTehran: DateTime = nowTehran;
    let activeRange = rangeParam;

    if (
      rangeParam === 'custom' &&
      /^\d{4}-\d{2}-\d{2}$/.test(fromParam) &&
      /^\d{4}-\d{2}-\d{2}$/.test(toParam)
    ) {
      const parsedFrom = DateTime.fromISO(fromParam, { zone: TEHRAN }).startOf('day');
      const parsedTo = DateTime.fromISO(toParam, { zone: TEHRAN }).startOf('day');
      if (parsedFrom.isValid && parsedTo.isValid && parsedFrom <= parsedTo) {
        startTehran = parsedFrom;
        endTehran = parsedTo;
        // Clamp custom span to max 365 days
        if (endTehran.diff(startTehran, 'days').days > 365) {
          startTehran = endTehran.minus({ days: 365 });
        }
      } else {
        activeRange = '30d';
        startTehran = nowTehran.minus({ days: 29 });
      }
    } else if (rangeParam === '7d') {
      activeRange = '7d';
      startTehran = nowTehran.minus({ days: 6 });
    } else if (rangeParam === '90d') {
      activeRange = '90d';
      startTehran = nowTehran.minus({ days: 89 });
    } else {
      activeRange = '30d';
      startTehran = nowTehran.minus({ days: 29 });
    }

    const totalDays = Math.max(1, Math.round(endTehran.diff(startTehran, 'days').days) + 1);
    const prevEndTehran = startTehran.minus({ days: 1 });
    const prevStartTehran = prevEndTehran.minus({ days: totalDays - 1 });

    // Default scope is 'all' so articles extracted via specific-date or date-range scans
    // appear alongside always-on monitored articles; 'in_window' narrows strictly to live active-window items.
    const rawScope = typeof req.query.scope === 'string' ? req.query.scope.trim() : '';
    const scope: 'all' | 'in_window' =
      rawScope === 'in_window' || req.query.includeOutsideWindow === 'false' ? 'in_window' : 'all';
    const rawGroupBy = typeof req.query.groupBy === 'string' ? req.query.groupBy.trim() : '';
    const groupBy: 'publication_date' | 'observed_at' =
      rawGroupBy === 'observed_at' ? 'observed_at' : 'publication_date';

    const flaggedRows = (
      scope === 'all'
        ? db
            .prepare(`
              SELECT
                id,
                first_observed_at,
                publisher_pub_date,
                publisher_pub_timestamp,
                rss_pub_date,
                pubmed_pub_date,
                crossref_pub_date,
                rss_entry_timestamp,
                api_indexed_at,
                COALESCE(manual_override_status, systematic_review_status) AS effective_status,
                COALESCE(manual_override_categories_json, detected_categories_json) AS effective_categories_json
              FROM articles
              WHERE is_flagged = 1
            `)
            .all()
        : db
            .prepare(`
              SELECT
                id,
                first_observed_at,
                publisher_pub_date,
                publisher_pub_timestamp,
                rss_pub_date,
                pubmed_pub_date,
                crossref_pub_date,
                rss_entry_timestamp,
                api_indexed_at,
                COALESCE(manual_override_status, systematic_review_status) AS effective_status,
                COALESCE(manual_override_categories_json, detected_categories_json) AS effective_categories_json
              FROM articles
              WHERE is_flagged = 1 AND timing_classification != ?
            `)
            .all(TimingClassification.OUTSIDE_WINDOW)
    ) as Array<{
      id: number;
      first_observed_at: string;
      publisher_pub_date: string | null;
      publisher_pub_timestamp: string | null;
      rss_pub_date: string | null;
      pubmed_pub_date: string | null;
      crossref_pub_date: string | null;
      rss_entry_timestamp: string | null;
      api_indexed_at: string | null;
      effective_status: string;
      effective_categories_json: string;
    }>;

    // Build day buckets across [startTehran..endTehran]
    const dailyMap = new Map<
      string,
      {
        dateKey: string;
        shortLabel: string;
        persianLabel: string;
        totalFlagged: number;
        confirmedSR: number;
        probableSR: number;
        manualReview: number;
      }
    >();

    for (let i = 0; i < totalDays; i++) {
      const d = startTehran.plus({ days: i });
      const key = d.toFormat('yyyy-MM-dd');
      let persianLabel = key;
      try {
        persianLabel = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
          timeZone: TEHRAN,
          month: 'short',
          day: 'numeric',
        }).format(d.toJSDate());
      } catch {
        persianLabel = d.toFormat('MM/dd');
      }
      dailyMap.set(key, {
        dateKey: key,
        shortLabel: d.toFormat('MMM dd'),
        persianLabel,
        totalFlagged: 0,
        confirmedSR: 0,
        probableSR: 0,
        manualReview: 0,
      });
    }

    const startKey = startTehran.toFormat('yyyy-MM-dd');
    const endKey = endTehran.toFormat('yyyy-MM-dd');
    const prevStartKey = prevStartTehran.toFormat('yyyy-MM-dd');
    const prevEndKey = prevEndTehran.toFormat('yyyy-MM-dd');

    const categoryCounts = new Map<ReviewCategory, number>();
    for (const cat of Object.values(ReviewCategory)) {
      categoryCounts.set(cat, 0);
    }

    let periodTotalFlagged = 0;
    let periodConfirmed = 0;
    let periodProbable = 0;
    let periodManualReview = 0;
    let previousPeriodFlagged = 0;
    const daysWithDataSet = new Set<string>();

    for (const row of flaggedRows) {
      let bucketDateKey: string | null = null;
      if (groupBy === 'publication_date') {
        const authDate = getAuthoritativePublicationDate({
          publisherPubDate: row.publisher_pub_date,
          publisherTimestampUtc: row.publisher_pub_timestamp,
          rssPubDate: row.rss_pub_date,
          pubmedPubDate: row.pubmed_pub_date,
          crossrefPubDate: row.crossref_pub_date,
          rssEntryTimestamp: row.rss_entry_timestamp,
          apiIndexedAt: row.api_indexed_at,
        });
        if (authDate && /^\d{4}-\d{2}-\d{2}$/.test(authDate)) {
          bucketDateKey = authDate;
        }
      }
      if (!bucketDateKey) {
        const obsUtc = DateTime.fromISO(row.first_observed_at, { zone: 'utc' });
        if (!obsUtc.isValid) continue;
        bucketDateKey = obsUtc.setZone(TEHRAN).toFormat('yyyy-MM-dd');
      }

      if (bucketDateKey >= prevStartKey && bucketDateKey <= prevEndKey) {
        previousPeriodFlagged += 1;
      }

      if (bucketDateKey >= startKey && bucketDateKey <= endKey) {
        const bucket = dailyMap.get(bucketDateKey);
        if (bucket) {
          bucket.totalFlagged += 1;
          periodTotalFlagged += 1;
          daysWithDataSet.add(bucketDateKey);

          if (row.effective_status === SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED) {
            bucket.confirmedSR += 1;
            periodConfirmed += 1;
          } else if (row.effective_status === SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE) {
            bucket.probableSR += 1;
            periodProbable += 1;
          } else if (row.effective_status === SystematicReviewStatus.MANUAL_REVIEW_REQUIRED) {
            bucket.manualReview += 1;
            periodManualReview += 1;
          }
        }

        const cats = safeJsonParse<ReviewCategory[]>(row.effective_categories_json, []);
        const uniqueCats = new Set<ReviewCategory>(cats);
        for (const cat of uniqueCats) {
          if (categoryCounts.has(cat)) {
            categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
          }
        }
      }
    }

    const dailySeries = Array.from(dailyMap.values());
    const categoryDistribution = Object.values(ReviewCategory)
      .map((cat) => ({
        category: cat,
        count: categoryCounts.get(cat) || 0,
      }))
      .sort((a, b) => b.count - a.count);

    res.json({
      range: activeRange,
      scope,
      groupBy,
      from: startKey,
      to: endKey,
      timezone: TEHRAN,
      totalDays,
      daysWithData: daysWithDataSet.size,
      totalStoredFlagged: flaggedRows.length,
      summary: {
        totalFlagged: periodTotalFlagged,
        confirmedSR: periodConfirmed,
        probableSR: periodProbable,
        manualReview: periodManualReview,
        previousPeriodFlagged,
      },
      dailySeries,
      categoryDistribution,
    });
  });

  // 5. Article Detail View (with Date Audit Trail, Evidence, Observation History, Classification Audit)
  router.get('/articles/:id', (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'شناسه مقاله نامعتبر است.' });
      return;
    }

    const row = db
      .prepare(`
        SELECT a.*, mc.cycle_key AS first_cycle_key
        FROM articles a
        LEFT JOIN monitoring_cycles mc ON mc.id = a.first_cycle_id
        WHERE a.id = ?
      `)
      .get(id) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'مقاله یافت نشد.' });
      return;
    }

    const evidenceRows = db
      .prepare('SELECT * FROM classification_evidence WHERE article_id = ? ORDER BY id ASC')
      .all(id) as Array<Record<string, unknown>>;

    const observationRows = db
      .prepare(`
        SELECT o.*, s.journal_name AS source_name, mc.cycle_key AS cycle_key
        FROM article_observations o
        JOIN sources s ON s.id = o.source_id
        LEFT JOIN monitoring_cycles mc ON mc.id = o.cycle_id
        WHERE o.article_id = ?
        ORDER BY o.observed_at DESC
      `)
      .all(id) as Array<Record<string, unknown>>;

    const auditRows = db
      .prepare('SELECT * FROM classification_audit WHERE article_id = ? ORDER BY created_at DESC')
      .all(id) as Array<Record<string, unknown>>;

    const sourceHistoryRows = db
      .prepare('SELECT * FROM article_sources WHERE article_id = ? ORDER BY discovered_at ASC, id ASC')
      .all(id) as Array<Record<string, unknown>>;

    const sourceHistory: ArticleSourceRecord[] = sourceHistoryRows.map((sh) => ({
      id: Number(sh.id),
      articleId: Number(sh.article_id),
      providerName: String(sh.provider_name),
      sourceType: (String(sh.source_type || 'API') as DiscoverySourceType),
      channelUrl: (sh.channel_url as string) || null,
      externalId: (sh.external_id as string) || null,
      apiIndexedAt: (sh.api_indexed_at as string) || null,
      rssEntryTimestamp: (sh.rss_entry_timestamp as string) || null,
      titleObserved: (sh.title_observed as string) || null,
      doiObserved: (sh.doi_observed as string) || null,
      pubDateObserved: (sh.pub_date_observed as string) || null,
      discoveredAt: String(sh.discovered_at),
      lastSeenAt: String(sh.last_seen_at),
    }));

    const detailSourcesMap = new Map<number, string[]>([
      [id, Array.from(new Set(sourceHistory.map((sh) => sh.providerName)))],
    ]);

    const detail: ArticleDetailDTO = {
      ...mapArticleSummary(row, detailSourcesMap),
      allDates: safeJsonParse<ExtractedDateRecord[]>(row.all_dates_json as string, []),
      methodologicalIndicators: safeJsonParse<MethodologicalIndicatorHit[]>(
        row.methodological_indicators_json as string,
        []
      ),
      sourceHistory,
      evidence: evidenceRows.map((e) => ({
        id: Number(e.id),
        classificationSource: String(e.classification_source),
        detectedCategory: (e.detected_category as string) || null,
        detectionBasis: String(e.detection_basis),
        matchedPhrase: (e.matched_phrase as string) || null,
        supportingSentences: safeJsonParse<string[]>(e.supporting_sentences_json as string, []),
        methodologicalAssessment: (e.methodological_assessment as string) || null,
        confidence: e.confidence != null ? Number(e.confidence) : null,
        explanation: (e.explanation as string) || null,
        createdAt: String(e.created_at),
      })),
      observations: observationRows.map((o) => ({
        id: Number(o.id),
        sourceId: Number(o.source_id),
        sourceName: String(o.source_name),
        cycleId: o.cycle_id != null ? Number(o.cycle_id) : null,
        cycleKey: (o.cycle_key as string) || null,
        observedAt: String(o.observed_at),
        sourceListingUrl: (o.source_listing_url as string) || null,
        individualArticleUrl: String(o.individual_article_url),
        isBaseline: Number(o.is_baseline) === 1,
        isRecovery: Number(o.is_recovery) === 1,
        details: safeJsonParse<Record<string, unknown>>(o.details_json as string, {}),
      })),
      classificationAudit: auditRows.map((a) => ({
        id: Number(a.id),
        previousStatus: String(a.previous_status),
        newStatus: String(a.new_status),
        previousCategories: safeJsonParse<string[]>(a.previous_categories_json as string, []),
        newCategories: safeJsonParse<string[]>(a.new_categories_json as string, []),
        changedBy: String(a.changed_by),
        note: (a.note as string) || null,
        createdAt: String(a.created_at),
      })),
    };

    res.json({ article: detail });
  });

  // 6. Manual Classification Correction (preserves original machine-generated classification in audit history)
  router.patch('/articles/:id/classification', (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'شناسه مقاله نامعتبر است.' });
      return;
    }

    const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) {
      res.status(404).json({ error: 'مقاله یافت نشد.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const newStatus = typeof body.systematicReviewStatus === 'string' ? body.systematicReviewStatus : '';
    if (!VALID_SR_STATUSES.has(newStatus)) {
      res.status(400).json({ error: 'وضعیت طبقه‌بندی انتخاب‌شده معتبر نیست.' });
      return;
    }

    const rawCategories = Array.isArray(body.detectedCategories)
      ? body.detectedCategories.filter((c): c is string => typeof c === 'string' && VALID_CATEGORIES.has(c))
      : safeJsonParse<string[]>(
          (row.manual_override_categories_json as string) || (row.detected_categories_json as string),
          []
        );

    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : null;
    const now = DateTime.utc().toISO() || new Date().toISOString();

    const prevStatus = String(row.manual_override_status || row.systematic_review_status);
    const prevCategories = safeJsonParse<string[]>(
      (row.manual_override_categories_json as string) || (row.detected_categories_json as string),
      []
    );

    db.prepare(`
      INSERT INTO classification_audit (
        article_id, previous_status, new_status, previous_categories_json, new_categories_json, changed_by, note, created_at
      ) VALUES (?, ?, ?, ?, ?, 'USER', ?, ?)
    `).run(
      id,
      prevStatus,
      newStatus,
      JSON.stringify(prevCategories),
      JSON.stringify(rawCategories),
      note,
      now
    );

    // Keep original machine-generated columns untouched; write override columns
    const isFlagged = rawCategories.length > 0 || newStatus !== SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW ? 1 : Number(row.is_flagged);
    db.prepare(`
      UPDATE articles
      SET manual_override_status = ?,
          manual_override_categories_json = ?,
          manual_override_note = ?,
          manual_override_at = ?,
          is_flagged = ?,
          updated_at = ?
      WHERE id = ?
    `).run(newStatus, JSON.stringify(rawCategories), note, now, isFlagged, now, id);

    engine.logEvent({
      severity: 'INFO',
      component: 'MANUAL_REVIEW',
      articleId: id,
      eventType: 'CLASSIFICATION_OVERRIDDEN',
      message: `طبقه‌بندی مقاله «${row.title}» به‌صورت دستی از ${prevStatus} به ${newStatus} اصلاح شد.`,
      details: { note, previousStatus: prevStatus, newStatus },
      timestamp: now,
    });

    res.json({ ok: true });
  });

  // 7. Live Chronological Discovery Log
  router.get('/activity-log', (req: Request, res: Response) => {
    const type = typeof req.query.type === 'string' ? req.query.type : 'ALL';
    const limit = Math.min(200, Math.max(10, Number.parseInt(String(req.query.limit || '60'), 10) || 60));

    const rows =
      type === 'DISCOVERIES'
        ? (db
            .prepare(`
              SELECT * FROM application_logs
              WHERE event_type = 'ARTICLE_DISCOVERED'
              ORDER BY timestamp DESC, id DESC
              LIMIT ?
            `)
            .all(limit) as Array<Record<string, unknown>>)
        : (db
            .prepare(`
              SELECT * FROM application_logs
              ORDER BY timestamp DESC, id DESC
              LIMIT ?
            `)
            .all(limit) as Array<Record<string, unknown>>);

    res.json({
      logs: rows.map((r) => ({
        id: Number(r.id),
        timestamp: String(r.timestamp),
        severity: String(r.severity),
        component: String(r.component),
        sourceSlug: (r.source_slug as string) || null,
        articleId: r.article_id != null ? Number(r.article_id) : null,
        eventType: String(r.event_type),
        message: String(r.message),
        details: safeJsonParse<Record<string, unknown>>(r.details_json as string, {}),
      })),
    });
  });

  // 8. Monitoring History (Cycles, Scan Runs, Downtime, Backups)
  router.get('/history', (_req: Request, res: Response) => {
    const cycles = db
      .prepare('SELECT * FROM monitoring_cycles ORDER BY start_utc DESC LIMIT 30')
      .all() as Array<Record<string, unknown>>;

    const scanRuns = db
      .prepare(`
        SELECT sr.*, s.journal_name, s.slug, mc.cycle_key
        FROM scan_runs sr
        JOIN sources s ON s.id = sr.source_id
        LEFT JOIN monitoring_cycles mc ON mc.id = sr.cycle_id
        ORDER BY sr.started_at DESC, sr.id DESC
        LIMIT 80
      `)
      .all() as Array<Record<string, unknown>>;

    res.json({
      cycles: cycles.map((c) => ({
        id: Number(c.id),
        cycleKey: String(c.cycle_key),
        startUtc: String(c.start_utc),
        endUtc: String(c.end_utc),
        status: String(c.status),
        scanCount: Number(c.scan_count || 0),
        baselineCompleted: Number(c.baseline_completed) === 1,
        newArticlesCount: Number(c.new_articles_count || 0),
        flaggedArticlesCount: Number(c.flagged_articles_count || 0),
        downtimes: safeJsonParse<Array<Record<string, unknown>>>(c.downtime_json as string, []),
        lastHeartbeatUtc: (c.last_heartbeat_utc as string) || null,
      })),
      scanRuns: scanRuns.map((sr) => ({
        id: Number(sr.id),
        cycleId: sr.cycle_id != null ? Number(sr.cycle_id) : null,
        cycleKey: (sr.cycle_key as string) || null,
        sourceId: Number(sr.source_id),
        sourceSlug: String(sr.slug),
        journalName: String(sr.journal_name),
        triggerType: String(sr.trigger_type),
        startedAt: String(sr.started_at),
        endedAt: (sr.ended_at as string) || null,
        status: String(sr.status),
        articlesDiscovered: Number(sr.articles_discovered || 0),
        newArticlesCount: Number(sr.new_articles_count || 0),
        flaggedCount: Number(sr.flagged_count || 0),
        errorMessage: (sr.error_message as string) || null,
      })),
      backups: listDatabaseBackups(config.backupDir),
    });
  });

  router.post('/backups/create', (_req: Request, res: Response) => {
    try {
      const backup = createDatabaseBackup(config.dbPath, config.backupDir);
      engine.logEvent({
        severity: 'INFO',
        component: 'BACKUP',
        eventType: 'MANUAL_BACKUP',
        message: `نسخه پشتیبان دستی پایگاه داده ایجاد شد: ${backup.fileName}`,
      });
      res.json({ ok: true, backup, backups: listDatabaseBackups(config.backupDir) });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 9. Settings (Polling, HTTP, Concurrency, Iran Cycle Start Time, AI toggle, Detection Phrase Dictionary)
  router.get('/settings', (_req: Request, res: Response) => {
    const rt = engine.getRuntimeSettings();
    res.json({
      pollIntervalMinutes: rt.pollIntervalMinutes,
      httpTimeoutMs: rt.httpTimeoutMs,
      httpRetries: rt.httpRetries,
      maxConcurrency: rt.maxConcurrency,
      apiLookbackDays: rt.apiLookbackDays,
      cycleStartTimeTehran: rt.cycleStartTimeTehran,
      aiClassificationEnabled: rt.aiClassificationEnabled,
      aiApiKeyConfigured: Boolean(config.geminiApiKey),
      aiModel: config.geminiModel,
      detectionDictionary: rt.customDictionary || DEFAULT_DETECTION_DICTIONARY,
    });
  });

  router.patch('/settings', (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const now = DateTime.utc().toISO() || new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);

    if (body.pollIntervalMinutes !== undefined) {
      const val = Number(body.pollIntervalMinutes);
      if (!Number.isFinite(val) || val < 1 || val > 1440) {
        res.status(400).json({ error: 'بازه زمانی پایش باید بین ۱ تا ۱۴۴۰ دقیقه باشد.' });
        return;
      }
      upsert.run('pollIntervalMinutes', String(Math.floor(val)), now);
    }

    if (body.httpTimeoutMs !== undefined) {
      const val = Number(body.httpTimeoutMs);
      if (!Number.isFinite(val) || val < 2000 || val > 120000) {
        res.status(400).json({ error: 'مهلت زمانی HTTP باید بین ۲۰۰۰ تا ۱۲۰۰۰۰ میلی‌ثانیه باشد.' });
        return;
      }
      upsert.run('httpTimeoutMs', String(Math.floor(val)), now);
    }

    if (body.httpRetries !== undefined) {
      const val = Number(body.httpRetries);
      if (!Number.isFinite(val) || val < 0 || val > 5) {
        res.status(400).json({ error: 'تعداد تلاش مجدد باید بین ۰ تا ۵ باشد.' });
        return;
      }
      upsert.run('httpRetries', String(Math.floor(val)), now);
    }

    if (body.maxConcurrency !== undefined) {
      const val = Number(body.maxConcurrency);
      if (!Number.isFinite(val) || val < 1 || val > 16) {
        res.status(400).json({ error: 'حداکثر درخواست هم‌زمان باید بین ۱ تا ۱۶ باشد.' });
        return;
      }
      upsert.run('maxConcurrency', String(Math.floor(val)), now);
    }

    if (body.apiLookbackDays !== undefined) {
      const val = Number(body.apiLookbackDays);
      if (!Number.isFinite(val) || val < 1 || val > 90) {
        res.status(400).json({ error: 'بازه بازنگری API باید بین ۱ تا ۹۰ روز باشد (حداقل ۷ روز توصیه می‌شود).' });
        return;
      }
      upsert.run('apiLookbackDays', String(Math.floor(val)), now);
    }

    let cycleTimeUpdated = false;
    let nextCycleTimeTehran: string | undefined;
    if (body.cycleStartTimeTehran !== undefined) {
      const rawStr = typeof body.cycleStartTimeTehran === 'string' ? body.cycleStartTimeTehran.trim() : '';
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(rawStr)) {
        res.status(400).json({ error: 'ساعت شروع چرخه روزانه ایران باید در قالب HH:mm (مثال: 18:30) باشد.' });
        return;
      }
      nextCycleTimeTehran = normalizeTehranCycleStartTime(rawStr);
      upsert.run('cycleStartTimeTehran', nextCycleTimeTehran, now);
      cycleTimeUpdated = true;
    }

    if (typeof body.aiClassificationEnabled === 'boolean') {
      upsert.run('aiClassificationEnabled', String(body.aiClassificationEnabled), now);
    }

    if (body.detectionDictionary && typeof body.detectionDictionary === 'object') {
      const incoming = body.detectionDictionary as Record<string, unknown>;
      const sanitized: Record<string, string[]> = {};
      for (const cat of Object.values(ReviewCategory)) {
        const list = incoming[cat];
        if (Array.isArray(list)) {
          sanitized[cat] = list
            .filter((item): item is string => typeof item === 'string')
            .map((s) => s.trim())
            .filter((s) => s.length >= 2 && s.length <= 120);
        } else {
          sanitized[cat] = DEFAULT_DETECTION_DICTIONARY[cat];
        }
      }
      upsert.run('detectionDictionary', JSON.stringify(sanitized), now);
    }

    if (cycleTimeUpdated && nextCycleTimeTehran !== undefined) {
      reclassifyExistingArticleTimings(db, nextCycleTimeTehran);
      engine.ensureCurrentCycle();
    }

    scheduler.rescheduleAfterSettingsChange();
    engine.logEvent({
      severity: 'INFO',
      component: 'SETTINGS',
      eventType: 'SETTINGS_UPDATED',
      message: 'تنظیمات پایش و فرهنگ عبارات تشخیص ذخیره شد.',
      timestamp: now,
    });

    const updated = engine.getRuntimeSettings();
    res.json({
      ok: true,
      settings: {
        ...updated,
        aiApiKeyConfigured: Boolean(config.geminiApiKey),
        aiModel: config.geminiModel,
        detectionDictionary: updated.customDictionary || DEFAULT_DETECTION_DICTIONARY,
      },
    });
  });

  return router;
}
