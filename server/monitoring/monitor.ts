import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DateTime } from 'luxon';
import {
  AccessChannelStatus,
  CATEGORY_LABELS_FA,
  ChannelDiagnosticEntry,
  DateVerificationStatus,
  DiscoverySourceType,
  EffectiveMonitoringStatus,
  HealthCheckConditionMode,
  MetadataConflictDetail,
  ReviewCategory,
  SR_STATUS_LABELS_FA,
  SourceHealthCheckReport,
  SourceHealthStatus,
  SourceRecord,
  SystematicReviewStatus,
  TimingClassification,
  VerificationState,
} from '../../shared/types';
import { AppConfig } from '../config';
import { classifyArticleRuleBased } from '../classification/rules';
import { enhanceClassificationWithAI } from '../classification/aiClassifier';
import {
  DEFAULT_TEHRAN_CYCLE_START_TIME,
  determineTimingClassification,
  getMonitoringWindowInfo,
  isArticleOutsideCycleWindow,
  isArticlePublishedInDateRange,
  isArticlePublishedOnDate,
  isArticlePublishedWithinLastDays,
  normalizeTehranCycleStartTime,
} from './cycleManager';
import {
  buildNormalizedTitleKey,
  findExistingArticle,
} from '../services/deduplication';
import {
  computeVerificationState,
  detectMetadataConflicts,
  mergeMetadataConflicts,
} from '../services/verification';
import {
  resolveConsensusPublicationDate,
  verifyArticlePublicationDateMultiSource,
} from '../services/publicationDateVerifier';
import {
  DefaultHttpFetcher,
  HttpFetcher,
  RetrievedArticlePayload,
  SourceAccessError,
} from '../scrapers/base';
import { getJournalAdapter } from '../scrapers/adapters';
import { runSourceHealthChecks } from '../scrapers/sourceHealthChecker';

export interface ScanSummaryResult {
  cycleId: number;
  cycleKey: string;
  triggerType: 'SCHEDULED' | 'MANUAL_SCAN_NOW' | 'BASELINE' | 'RECOVERY';
  startedAt: string;
  endedAt: string;
  sourcesScanned: number;
  sourcesSucceeded: number;
  sourcesFailed: number;
  articlesDiscoveredInScan: number;
  newArticlesInScan: number;
  newFlaggedInScan: number;
  currentCycleTotalFlagged: number;
  currentCyclePreviouslyDiscovered: number;
  currentCycleManualReviewCount: number;
  currentCycleUncertainDateCount: number;
  sourceResults: Array<{
    sourceId: number;
    slug: string;
    journalName: string;
    status: SourceHealthStatus;
    articlesDiscovered: number;
    newArticles: number;
    flaggedArticles: number;
    error: string | null;
  }>;
}

export interface RecentDaysScanResult extends ScanSummaryResult {
  days: number;
  recentDaysTotalArticles: number;
  recentDaysTotalFlagged: number;
  recentDaysConfirmed: number;
  recentDaysProbable: number;
  recentDaysManualReview: number;
}

export interface ExactDateScanResult extends ScanSummaryResult {
  targetDate: string;
  totalArticlesOnDate: number;
  eligibleFlaggedCount: number;
  confirmedCount: number;
  probableCount: number;
  manualReviewCount: number;
}

export interface DateRangeScanResult extends ScanSummaryResult {
  fromDate: string;
  toDate: string;
  totalArticlesInRange: number;
  eligibleFlaggedCount: number;
  confirmedCount: number;
  probableCount: number;
  manualReviewCount: number;
}

export interface MonitoringEngineOptions {
  db: DatabaseSync;
  config: AppConfig;
  fetcher?: HttpFetcher;
  allowLocalInTests?: boolean;
  enableSupplementaryLookup?: boolean;
  maxArticlesPerScan?: number;
}

export class MonitoringEngine {
  private readonly db: DatabaseSync;
  private readonly config: AppConfig;
  private readonly fetcher: HttpFetcher;
  private readonly allowLocalInTests: boolean;
  private readonly enableSupplementaryLookup: boolean;
  private readonly maxArticlesPerScan: number;
  private isScanningNow = false;
  private lastScanSummary: ScanSummaryResult | null = null;

  constructor(options: MonitoringEngineOptions) {
    this.db = options.db;
    this.config = options.config;
    this.fetcher = options.fetcher || new DefaultHttpFetcher();
    this.allowLocalInTests = options.allowLocalInTests ?? false;
    this.enableSupplementaryLookup = options.enableSupplementaryLookup ?? true;
    this.maxArticlesPerScan = options.maxArticlesPerScan ?? 25;
  }

  getIsScanning(): boolean {
    return this.isScanningNow;
  }

  getLastScanSummary(): ScanSummaryResult | null {
    return this.lastScanSummary;
  }

  getSetting(key: string, fallback: string): string {
    const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : fallback;
  }

  getRuntimeSettings() {
    let customDictionary: Partial<Record<ReviewCategory, string[]>> | undefined;
    try {
      const raw = this.getSetting('detectionDictionary', '');
      if (raw) customDictionary = JSON.parse(raw);
    } catch {
      customDictionary = undefined;
    }

    return {
      pollIntervalMinutes: Number.parseInt(this.getSetting('pollIntervalMinutes', String(this.config.defaultPollIntervalMinutes)), 10) || 5,
      httpTimeoutMs: Number.parseInt(this.getSetting('httpTimeoutMs', String(this.config.defaultHttpTimeoutMs)), 10) || 15000,
      httpRetries: Number.parseInt(this.getSetting('httpRetries', String(this.config.defaultHttpRetries)), 10) || 2,
      maxConcurrency: Number.parseInt(this.getSetting('maxConcurrency', String(this.config.defaultMaxConcurrency)), 10) || 4,
      apiLookbackDays: Math.max(
        1,
        Number.parseInt(this.getSetting('apiLookbackDays', String(this.config.defaultApiLookbackDays)), 10) || 7
      ),
      cycleStartTimeTehran: normalizeTehranCycleStartTime(
        this.getSetting('cycleStartTimeTehran', DEFAULT_TEHRAN_CYCLE_START_TIME)
      ),
      aiClassificationEnabled: this.getSetting('aiClassificationEnabled', String(this.config.aiClassificationEnabled)) === 'true',
      customDictionary,
    };
  }

  logEvent(params: {
    severity: 'INFO' | 'WARNING' | 'ERROR';
    component: string;
    sourceSlug?: string | null;
    articleId?: number | null;
    eventType?: string;
    message: string;
    details?: Record<string, unknown>;
    timestamp?: string;
  }) {
    const ts = params.timestamp || DateTime.utc().toISO() || new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO application_logs (
          timestamp, severity, component, source_slug, article_id, event_type, message, details_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        ts,
        params.severity,
        params.component,
        params.sourceSlug ?? null,
        params.articleId ?? null,
        params.eventType ?? 'SYSTEM',
        params.message,
        JSON.stringify(params.details ?? {})
      );
  }

  listSources(): SourceRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM sources ORDER BY id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapSourceRow);
  }

  async runSourcesHealthCheck(params?: {
    sourceId?: number;
    mode?: HealthCheckConditionMode;
    onlyEnabled?: boolean;
    timeoutMs?: number;
  }): Promise<SourceHealthCheckReport> {
    const rt = this.getRuntimeSettings();
    const mode: HealthCheckConditionMode = params?.mode || 'standard';
    const allSources = this.listSources();
    const targetSources =
      typeof params?.sourceId === 'number'
        ? allSources.filter((s) => s.id === params.sourceId)
        : allSources;
    const onlyEnabled =
      typeof params?.sourceId === 'number' ? false : (params?.onlyEnabled ?? true);

    const report = await runSourceHealthChecks({
      sources: targetSources,
      mode,
      onlyEnabled,
      pollIntervalMinutes: rt.pollIntervalMinutes,
      timeoutMs: params?.timeoutMs ?? rt.httpTimeoutMs,
      retries: rt.httpRetries,
      maxConcurrency: rt.maxConcurrency,
      fetcher: this.fetcher,
      springerNatureApiKey: this.config.springerNatureApiKey,
      ncbiApiKey: this.config.ncbiApiKey,
      ncbiToolName: this.config.ncbiToolName,
      ncbiEmail: this.config.ncbiEmail,
      crossrefMailto: this.config.crossrefMailto,
      allowLocalInTests: this.allowLocalInTests,
      db: this.db,
    });

    this.logEvent({
      severity: 'INFO',
      component: 'SOURCES',
      sourceSlug: targetSources.length === 1 ? targetSources[0].slug : null,
      eventType: 'SOURCES_HEALTH_CHECK',
      message: `بررسی وضعیت دسترسی منابع (${mode}) انجام شد: ${report.summary.openSources} باز، ${report.summary.partialSources} دسترسی نسبی، ${report.summary.blockedSources} مسدود، ${report.summary.unavailableSources} ناموفق.`,
      details: {
        mode,
        onlyEnabled,
        summary: report.summary,
      },
    });

    return report;
  }

  /**
   * Ensures the current Asia/Tehran monitoring cycle exists in SQLite.
   * Detects and records downtime intervals if the application restarted mid-cycle.
   */
  ensureCurrentCycle(referenceUtc?: Date): {
    cycleId: number;
    cycleKey: string;
    startUtc: string;
    endUtc: string;
    isBaselineNeeded: boolean;
    isRecoveryNeeded: boolean;
    windowInfo: ReturnType<typeof getMonitoringWindowInfo>;
  } {
    const nowDt = referenceUtc ? DateTime.fromJSDate(referenceUtc, { zone: 'utc' }) : DateTime.utc();
    const nowIso = nowDt.toISO() || new Date().toISOString();
    const settings = this.getRuntimeSettings();
    const windowInfo = getMonitoringWindowInfo(nowIso, settings.cycleStartTimeTehran);

    // Close any older ACTIVE cycles whose end_utc has passed
    this.db
      .prepare(`
        UPDATE monitoring_cycles
        SET status = 'COMPLETED', updated_at = ?
        WHERE status = 'ACTIVE' AND cycle_key != ? AND end_utc <= ?
      `)
      .run(nowIso, windowInfo.cycleKey, nowIso);

    const existing = this.db
      .prepare('SELECT * FROM monitoring_cycles WHERE cycle_key = ? LIMIT 1')
      .get(windowInfo.cycleKey) as Record<string, unknown> | undefined;

    const downtimeThresholdSec = Math.max(settings.pollIntervalMinutes * 60 * 2.5, 600);
    const startTimeLabel = settings.cycleStartTimeTehran;

    if (!existing) {
      // Check if we started significantly after the configured Tehran start time (>10 min after cycle start)
      const cycleStartDt = DateTime.fromISO(windowInfo.startUtc, { zone: 'utc' });
      const lateStartSeconds = Math.floor(nowDt.diff(cycleStartDt, 'seconds').seconds);
      const isLateStart = windowInfo.isWindowActive && lateStartSeconds > 600;
      const downtimeList = isLateStart
        ? [
            {
              fromUtc: windowInfo.startUtc,
              toUtc: nowIso,
              durationSeconds: lateStartSeconds,
              reason: `شروع برنامه پس از آغاز رسمی چرخه ${startTimeLabel} به وقت ایران`,
            },
          ]
        : [];

      const res = this.db
        .prepare(`
          INSERT INTO monitoring_cycles (
            cycle_key, start_utc, end_utc, status, scan_count, baseline_completed,
            new_articles_count, flagged_articles_count, downtime_json, last_heartbeat_utc, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, ?)
        `)
        .run(
          windowInfo.cycleKey,
          windowInfo.startUtc,
          windowInfo.endUtc,
          windowInfo.isWindowActive ? 'ACTIVE' : 'COMPLETED',
          JSON.stringify(downtimeList),
          nowIso,
          nowIso,
          nowIso
        );

      const cycleId = Number(res.lastInsertRowid);
      this.logEvent({
        severity: isLateStart ? 'WARNING' : 'INFO',
        component: 'CYCLE_MANAGER',
        eventType: 'CYCLE_INITIALIZED',
        message: isLateStart
          ? `چرخه پایش ${windowInfo.cycleKey} با تأخیر ${Math.round(lateStartSeconds / 60)} دقیقه‌ای پس از ساعت ${startTimeLabel} به وقت ایران بازیابی شد.`
          : `چرخه پایش جدید ${windowInfo.cycleKey} راه‌اندازی شد (${windowInfo.startTehranFormatted} تا ${windowInfo.endTehranFormatted}).`,
        timestamp: nowIso,
      });

      return {
        cycleId,
        cycleKey: windowInfo.cycleKey,
        startUtc: windowInfo.startUtc,
        endUtc: windowInfo.endUtc,
        isBaselineNeeded: true,
        isRecoveryNeeded: isLateStart,
        windowInfo,
      };
    }

    const cycleId = Number(existing.id);
    if (existing.start_utc !== windowInfo.startUtc || existing.end_utc !== windowInfo.endUtc) {
      this.db
        .prepare('UPDATE monitoring_cycles SET start_utc = ?, end_utc = ?, updated_at = ? WHERE id = ?')
        .run(windowInfo.startUtc, windowInfo.endUtc, nowIso, cycleId);
    }

    const baselineCompleted = Number(existing.baseline_completed) === 1;
    const lastHeartbeat = existing.last_heartbeat_utc as string | null;
    let isRecoveryNeeded = false;

    if (lastHeartbeat && windowInfo.isWindowActive) {
      const lastDt = DateTime.fromISO(lastHeartbeat, { zone: 'utc' });
      const gapSeconds = Math.floor(nowDt.diff(lastDt, 'seconds').seconds);
      if (gapSeconds >= downtimeThresholdSec) {
        isRecoveryNeeded = true;
        const downtimeArr = safeJsonParse<Array<Record<string, unknown>>>(existing.downtime_json as string, []);
        downtimeArr.push({
          fromUtc: lastHeartbeat,
          toUtc: nowIso,
          durationSeconds: gapSeconds,
          reason: 'قطعی یا توقف موقت برنامه در میانه چرخه پایش',
        });
        this.db
          .prepare('UPDATE monitoring_cycles SET downtime_json = ?, last_heartbeat_utc = ?, updated_at = ? WHERE id = ?')
          .run(JSON.stringify(downtimeArr), nowIso, nowIso, cycleId);
        this.logEvent({
          severity: 'WARNING',
          component: 'RECOVERY',
          eventType: 'DOWNTIME_RECORDED',
          message: `فاصله قطعی ${Math.round(gapSeconds / 60)} دقیقه‌ای در چرخه ${windowInfo.cycleKey} ثبت شد و اسکن بازیابی اجرا می‌شود.`,
          timestamp: nowIso,
        });
      }
    }

    if (!windowInfo.isWindowActive && existing.status === 'ACTIVE') {
      this.db
        .prepare("UPDATE monitoring_cycles SET status = 'COMPLETED', updated_at = ? WHERE id = ?")
        .run(nowIso, cycleId);
    } else if (windowInfo.isWindowActive && existing.status !== 'ACTIVE') {
      this.db
        .prepare("UPDATE monitoring_cycles SET status = 'ACTIVE', updated_at = ? WHERE id = ?")
        .run(nowIso, cycleId);
    }

    return {
      cycleId,
      cycleKey: windowInfo.cycleKey,
      startUtc: windowInfo.startUtc,
      endUtc: windowInfo.endUtc,
      isBaselineNeeded: !baselineCompleted,
      isRecoveryNeeded,
      windowInfo,
    };
  }

  recordHeartbeat(referenceUtc?: Date) {
    const nowIso = (referenceUtc ? DateTime.fromJSDate(referenceUtc, { zone: 'utc' }) : DateTime.utc()).toISO() || new Date().toISOString();
    const settings = this.getRuntimeSettings();
    const windowInfo = getMonitoringWindowInfo(nowIso, settings.cycleStartTimeTehran);
    this.db
      .prepare('UPDATE monitoring_cycles SET last_heartbeat_utc = ?, updated_at = ? WHERE cycle_key = ?')
      .run(nowIso, nowIso, windowInfo.cycleKey);
  }

  /**
   * Runs a full scan across all enabled sources (independent error isolation per source).
   * Used for initial baseline scan, scheduled polling, recovery after downtime, and manual "Scan Now".
   */
  async runScanAllSources(params: {
    triggerType: 'SCHEDULED' | 'MANUAL_SCAN_NOW' | 'BASELINE' | 'RECOVERY';
    referenceUtc?: Date;
    forceRecoveryFlag?: boolean;
  }): Promise<ScanSummaryResult> {
    if (this.isScanningNow) {
      throw new Error('اسکن دیگری در حال اجرا است؛ لطفاً تا پایان آن صبر کنید.');
    }

    this.isScanningNow = true;
    const nowDt = params.referenceUtc
      ? DateTime.fromJSDate(params.referenceUtc, { zone: 'utc' })
      : DateTime.utc();
    const startedAt = nowDt.toISO() || new Date().toISOString();

    try {
      const cycle = this.ensureCurrentCycle(nowDt.toJSDate());
      const settings = this.getRuntimeSettings();
      const isBaselineScan =
        params.triggerType === 'BASELINE' ||
        (cycle.isBaselineNeeded && !cycle.isRecoveryNeeded && !params.forceRecoveryFlag);
      const isRecoveryAfterDowntime =
        Boolean(params.forceRecoveryFlag) ||
        params.triggerType === 'RECOVERY' ||
        cycle.isRecoveryNeeded;

      const enabledSources = this.listSources().filter(
        (s) =>
          s.enabled &&
          (!s.isCustomSource ||
            s.websiteUrl.trim().length > 0 ||
            Boolean(typeof s.configJson.rssUrl === 'string' && s.configJson.rssUrl.trim()) ||
            Boolean(typeof s.configJson.issn === 'string' && s.configJson.issn.trim()) ||
            Boolean(typeof s.configJson.pubmedQuery === 'string' && s.configJson.pubmedQuery.trim()))
      );

      const sourceResults: ScanSummaryResult['sourceResults'] = [];
      let totalDiscovered = 0;
      let totalNew = 0;
      let totalNewFlagged = 0;
      let succeededCount = 0;
      let failedCount = 0;

      for (const source of enabledSources) {
        const res = await this.scanSingleSource({
          source,
          cycleId: cycle.cycleId,
          cycleStartUtc: cycle.startUtc,
          cycleEndUtc: cycle.endUtc,
          triggerType: params.triggerType,
          isBaselineScan,
          isRecoveryAfterDowntime,
          settings,
          referenceUtc: nowDt.toJSDate(),
        });
        sourceResults.push(res);
        totalDiscovered += res.articlesDiscovered;
        totalNew += res.newArticles;
        totalNewFlagged += res.flaggedArticles;
        if (res.status === SourceHealthStatus.WORKING) succeededCount++;
        else failedCount++;
      }

      const endedAt = (params.referenceUtc ? nowDt : DateTime.utc()).toISO() || new Date().toISOString();

      // Update cycle counters and mark baseline completed after first scan of cycle
      this.db
        .prepare(`
          UPDATE monitoring_cycles
          SET scan_count = scan_count + 1,
              baseline_completed = 1,
              new_articles_count = new_articles_count + ?,
              flagged_articles_count = (
                SELECT COUNT(*) FROM articles
                WHERE first_cycle_id = ? AND is_flagged = 1 AND timing_classification != ?
              ),
              last_heartbeat_utc = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(totalNew, cycle.cycleId, TimingClassification.OUTSIDE_WINDOW, endedAt, endedAt, cycle.cycleId);

      const cycleStats = this.getCycleStats(cycle.cycleId);

      const summary: ScanSummaryResult = {
        cycleId: cycle.cycleId,
        cycleKey: cycle.cycleKey,
        triggerType: params.triggerType,
        startedAt,
        endedAt,
        sourcesScanned: enabledSources.length,
        sourcesSucceeded: succeededCount,
        sourcesFailed: failedCount,
        articlesDiscoveredInScan: totalDiscovered,
        newArticlesInScan: totalNew,
        newFlaggedInScan: totalNewFlagged,
        currentCycleTotalFlagged: cycleStats.totalFlagged,
        currentCyclePreviouslyDiscovered: Math.max(0, cycleStats.totalFlagged - totalNewFlagged),
        currentCycleManualReviewCount: cycleStats.manualReview,
        currentCycleUncertainDateCount: cycleStats.uncertainDates,
        sourceResults,
      };

      this.lastScanSummary = summary;
      return summary;
    } finally {
      this.isScanningNow = false;
    }
  }

  /**
   * Runs a deeper lookback scan across all enabled sources specifically to inspect
   * articles published within the last N days (e.g. 7 days), without altering the
   * strict 23h 59m Iran active-window classification.
   */
  async runRecentDaysScan(params?: {
    days?: number;
    referenceUtc?: Date;
  }): Promise<RecentDaysScanResult> {
    if (this.isScanningNow) {
      throw new Error('اسکن دیگری در حال اجرا است؛ لطفاً تا پایان آن صبر کنید.');
    }

    const days = Math.max(1, Math.min(30, Math.floor(params?.days ?? 7)));
    this.isScanningNow = true;
    const nowDt = params?.referenceUtc
      ? DateTime.fromJSDate(params.referenceUtc, { zone: 'utc' })
      : DateTime.utc();
    const startedAt = nowDt.toISO() || new Date().toISOString();

    try {
      const cycle = this.ensureCurrentCycle(nowDt.toJSDate());
      const baseSettings = this.getRuntimeSettings();
      const scanSettings = {
        ...baseSettings,
        apiLookbackDays: Math.max(days, baseSettings.apiLookbackDays),
      };
      const isBaselineScan = cycle.isBaselineNeeded && !cycle.isRecoveryNeeded;
      const isRecoveryAfterDowntime = cycle.isRecoveryNeeded;

      const enabledSources = this.listSources().filter(
        (s) =>
          s.enabled &&
          (!s.isCustomSource ||
            s.websiteUrl.trim().length > 0 ||
            Boolean(typeof s.configJson.rssUrl === 'string' && s.configJson.rssUrl.trim()) ||
            Boolean(typeof s.configJson.issn === 'string' && s.configJson.issn.trim()) ||
            Boolean(typeof s.configJson.pubmedQuery === 'string' && s.configJson.pubmedQuery.trim()))
      );

      const sourceResults: ScanSummaryResult['sourceResults'] = [];
      let totalDiscovered = 0;
      let totalNew = 0;
      let totalNewFlagged = 0;
      let succeededCount = 0;
      let failedCount = 0;

      for (const source of enabledSources) {
        const res = await this.scanSingleSource({
          source,
          cycleId: cycle.cycleId,
          cycleStartUtc: cycle.startUtc,
          cycleEndUtc: cycle.endUtc,
          triggerType: 'MANUAL_SCAN_NOW',
          isBaselineScan,
          isRecoveryAfterDowntime,
          settings: scanSettings,
          referenceUtc: nowDt.toJSDate(),
          maxArticlesOverride: Math.max(this.maxArticlesPerScan, 30),
        });
        sourceResults.push(res);
        totalDiscovered += res.articlesDiscovered;
        totalNew += res.newArticles;
        totalNewFlagged += res.flaggedArticles;
        if (res.status === SourceHealthStatus.WORKING) succeededCount++;
        else failedCount++;
      }

      const endedAt = (params?.referenceUtc ? nowDt : DateTime.utc()).toISO() || new Date().toISOString();

      this.db
        .prepare(`
          UPDATE monitoring_cycles
          SET scan_count = scan_count + 1,
              baseline_completed = 1,
              new_articles_count = new_articles_count + ?,
              flagged_articles_count = (
                SELECT COUNT(*) FROM articles
                WHERE first_cycle_id = ? AND is_flagged = 1 AND timing_classification != ?
              ),
              last_heartbeat_utc = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(totalNew, cycle.cycleId, TimingClassification.OUTSIDE_WINDOW, endedAt, endedAt, cycle.cycleId);

      const cycleStats = this.getCycleStats(cycle.cycleId);
      const recentStats = this.getRecentDaysStats(days, nowDt.toJSDate());

      const summary: RecentDaysScanResult = {
        cycleId: cycle.cycleId,
        cycleKey: cycle.cycleKey,
        triggerType: 'MANUAL_SCAN_NOW',
        startedAt,
        endedAt,
        sourcesScanned: enabledSources.length,
        sourcesSucceeded: succeededCount,
        sourcesFailed: failedCount,
        articlesDiscoveredInScan: totalDiscovered,
        newArticlesInScan: totalNew,
        newFlaggedInScan: totalNewFlagged,
        currentCycleTotalFlagged: cycleStats.totalFlagged,
        currentCyclePreviouslyDiscovered: Math.max(0, cycleStats.totalFlagged - totalNewFlagged),
        currentCycleManualReviewCount: cycleStats.manualReview,
        currentCycleUncertainDateCount: cycleStats.uncertainDates,
        sourceResults,
        days,
        recentDaysTotalArticles: recentStats.totalArticles,
        recentDaysTotalFlagged: recentStats.totalFlagged,
        recentDaysConfirmed: recentStats.confirmed,
        recentDaysProbable: recentStats.probable,
        recentDaysManualReview: recentStats.manualReview,
      };

      this.lastScanSummary = summary;
      return summary;
    } finally {
      this.isScanningNow = false;
    }
  }

  /**
   * Extracts and verifies all eligible articles published on an exact user-selected date (YYYY-MM-DD)
   * across all enabled journals using Crossref, PubMed, Europe PMC, Springer Nature, and RSS (if recent).
   */
  async runExactDateScan(params: {
    targetDate: string;
    referenceUtc?: Date;
  }): Promise<ExactDateScanResult> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(params.targetDate)) {
      throw new Error('فرمت تاریخ نامعتبر است. لطفاً تاریخ را به‌صورت YYYY-MM-DD وارد کنید.');
    }
    const targetDt = DateTime.fromISO(params.targetDate, { zone: 'utc' });
    if (!targetDt.isValid) {
      throw new Error('تاریخ انتخاب‌شده معتبر نیست.');
    }

    if (this.isScanningNow) {
      throw new Error('اسکن دیگری در حال اجرا است؛ لطفاً تا پایان آن صبر کنید.');
    }

    this.isScanningNow = true;
    const nowDt = params.referenceUtc
      ? DateTime.fromJSDate(params.referenceUtc, { zone: 'utc' })
      : DateTime.utc();
    const startedAt = nowDt.toISO() || new Date().toISOString();

    // Query +/- 1 calendar day around targetDate to absorb UTC vs publisher timezone boundaries,
    // then strictly filter results by authoritative consensus publication date === targetDate.
    const exactDateRange = {
      fromDate: targetDt.minus({ days: 1 }).toFormat('yyyy-MM-dd'),
      toDate: targetDt.plus({ days: 1 }).toFormat('yyyy-MM-dd'),
    };

    try {
      const cycle = this.ensureCurrentCycle(nowDt.toJSDate());
      const baseSettings = this.getRuntimeSettings();
      const settings = {
        ...baseSettings,
        httpTimeoutMs: Math.min(baseSettings.httpTimeoutMs, 6000),
        httpRetries: 0,
        maxConcurrency: Math.max(baseSettings.maxConcurrency, 6),
      };
      const isBaselineScan = cycle.isBaselineNeeded && !cycle.isRecoveryNeeded;
      const isRecoveryAfterDowntime = cycle.isRecoveryNeeded;

      const enabledSources = this.listSources().filter(
        (s) =>
          s.enabled &&
          (!s.isCustomSource ||
            s.websiteUrl.trim().length > 0 ||
            Boolean(typeof s.configJson.rssUrl === 'string' && s.configJson.rssUrl.trim()) ||
            Boolean(typeof s.configJson.issn === 'string' && s.configJson.issn.trim()) ||
            Boolean(typeof s.configJson.pubmedQuery === 'string' && s.configJson.pubmedQuery.trim()))
      );

      const sourceResults: ScanSummaryResult['sourceResults'] = [];
      let totalDiscovered = 0;
      let totalNew = 0;
      let totalNewFlagged = 0;
      let succeededCount = 0;
      let failedCount = 0;

      // Scan journals in bounded batches of 3 to stay fast while respecting external scholarly API limits
      const batchSize = 3;
      for (let i = 0; i < enabledSources.length; i += batchSize) {
        const batch = enabledSources.slice(i, i + batchSize);
        const batchResults = await Promise.all(
          batch.map((source) =>
            this.scanSingleSource({
              source,
              cycleId: cycle.cycleId,
              cycleStartUtc: cycle.startUtc,
              cycleEndUtc: cycle.endUtc,
              triggerType: 'MANUAL_SCAN_NOW',
              isBaselineScan,
              isRecoveryAfterDowntime,
              settings,
              referenceUtc: nowDt.toJSDate(),
              maxArticlesOverride: Math.max(this.maxArticlesPerScan, 25),
              exactDateRange,
            })
          )
        );
        for (const res of batchResults) {
          sourceResults.push(res);
          totalDiscovered += res.articlesDiscovered;
          totalNew += res.newArticles;
          totalNewFlagged += res.flaggedArticles;
          if (res.status === SourceHealthStatus.WORKING) succeededCount++;
          else failedCount++;
        }
      }

      const endedAt = (params.referenceUtc ? nowDt : DateTime.utc()).toISO() || new Date().toISOString();

      this.db
        .prepare(`
          UPDATE monitoring_cycles
          SET scan_count = scan_count + 1,
              baseline_completed = 1,
              new_articles_count = new_articles_count + ?,
              flagged_articles_count = (
                SELECT COUNT(*) FROM articles
                WHERE first_cycle_id = ? AND is_flagged = 1 AND timing_classification != ?
              ),
              last_heartbeat_utc = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(totalNew, cycle.cycleId, TimingClassification.OUTSIDE_WINDOW, endedAt, endedAt, cycle.cycleId);

      const cycleStats = this.getCycleStats(cycle.cycleId);
      const exactStats = this.getExactDateStats(params.targetDate);

      this.logEvent({
        severity: 'INFO',
        component: 'DISCOVERY',
        eventType: 'EXACT_DATE_EXTRACTION',
        message: `استخراج مقالات تاریخ ${params.targetDate} انجام شد: ${exactStats.eligibleFlaggedCount} مقاله واجد شرایط از مجموع ${exactStats.totalArticlesOnDate} مقاله در این تاریخ یافت شد.`,
        details: {
          targetDate: params.targetDate,
          ...exactStats,
          sourcesScanned: enabledSources.length,
        },
        timestamp: endedAt,
      });

      const summary: ExactDateScanResult = {
        cycleId: cycle.cycleId,
        cycleKey: cycle.cycleKey,
        triggerType: 'MANUAL_SCAN_NOW',
        startedAt,
        endedAt,
        sourcesScanned: enabledSources.length,
        sourcesSucceeded: succeededCount,
        sourcesFailed: failedCount,
        articlesDiscoveredInScan: totalDiscovered,
        newArticlesInScan: totalNew,
        newFlaggedInScan: totalNewFlagged,
        currentCycleTotalFlagged: cycleStats.totalFlagged,
        currentCyclePreviouslyDiscovered: Math.max(0, cycleStats.totalFlagged - totalNewFlagged),
        currentCycleManualReviewCount: cycleStats.manualReview,
        currentCycleUncertainDateCount: cycleStats.uncertainDates,
        sourceResults,
        targetDate: params.targetDate,
        totalArticlesOnDate: exactStats.totalArticlesOnDate,
        eligibleFlaggedCount: exactStats.eligibleFlaggedCount,
        confirmedCount: exactStats.confirmedCount,
        probableCount: exactStats.probableCount,
        manualReviewCount: exactStats.manualReviewCount,
      };

      this.lastScanSummary = summary;
      return summary;
    } finally {
      this.isScanningNow = false;
    }
  }

  /**
   * Searches and extracts all eligible articles published within a user-selected custom date range
   * [fromDate, toDate] (YYYY-MM-DD) across all enabled journals.
   */
  async runDateRangeScan(params: {
    fromDate: string;
    toDate: string;
    referenceUtc?: Date;
  }): Promise<DateRangeScanResult> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(params.fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(params.toDate)) {
      throw new Error('فرمت بازه تاریخی نامعتبر است. لطفاً تاریخ‌ها را به‌صورت YYYY-MM-DD وارد کنید.');
    }
    const fromDt = DateTime.fromISO(params.fromDate, { zone: 'utc' });
    const toDt = DateTime.fromISO(params.toDate, { zone: 'utc' });
    if (!fromDt.isValid || !toDt.isValid || fromDt > toDt) {
      throw new Error('بازه تاریخی انتخاب‌شده معتبر نیست (تاریخ شروع باید کوچکتر یا مساوی تاریخ پایان باشد).');
    }

    const spanDays = Math.max(1, Math.round(toDt.diff(fromDt, 'days').days) + 1);
    if (spanDays > 180) {
      throw new Error('حداکثر طول بازه جستجوی تاریخی ۱۸۰ روز است.');
    }

    if (this.isScanningNow) {
      throw new Error('اسکن دیگری در حال اجرا است؛ لطفاً تا پایان آن صبر کنید.');
    }

    this.isScanningNow = true;
    const nowDt = params.referenceUtc
      ? DateTime.fromJSDate(params.referenceUtc, { zone: 'utc' })
      : DateTime.utc();
    const startedAt = nowDt.toISO() || new Date().toISOString();

    // Expand API query by +/- 1 day to absorb UTC vs publisher timezone boundaries,
    // then strictly match against [fromDate, toDate] by authoritative publication date.
    const exactDateRange = {
      fromDate: fromDt.minus({ days: 1 }).toFormat('yyyy-MM-dd'),
      toDate: toDt.plus({ days: 1 }).toFormat('yyyy-MM-dd'),
    };
    const rangeArticleLimit = Math.min(120, Math.max(30, spanDays * 15));

    try {
      const cycle = this.ensureCurrentCycle(nowDt.toJSDate());
      const baseSettings = this.getRuntimeSettings();
      const settings = {
        ...baseSettings,
        httpTimeoutMs: Math.min(baseSettings.httpTimeoutMs, 7000),
        httpRetries: 0,
        maxConcurrency: Math.max(baseSettings.maxConcurrency, 6),
      };
      const isBaselineScan = cycle.isBaselineNeeded && !cycle.isRecoveryNeeded;
      const isRecoveryAfterDowntime = cycle.isRecoveryNeeded;

      const enabledSources = this.listSources().filter(
        (s) =>
          s.enabled &&
          (!s.isCustomSource ||
            s.websiteUrl.trim().length > 0 ||
            Boolean(typeof s.configJson.rssUrl === 'string' && s.configJson.rssUrl.trim()) ||
            Boolean(typeof s.configJson.issn === 'string' && s.configJson.issn.trim()) ||
            Boolean(typeof s.configJson.pubmedQuery === 'string' && s.configJson.pubmedQuery.trim()))
      );

      const sourceResults: ScanSummaryResult['sourceResults'] = [];
      let totalDiscovered = 0;
      let totalNew = 0;
      let totalNewFlagged = 0;
      let succeededCount = 0;
      let failedCount = 0;

      const batchSize = 3;
      for (let i = 0; i < enabledSources.length; i += batchSize) {
        const batch = enabledSources.slice(i, i + batchSize);
        const batchResults = await Promise.all(
          batch.map((source) =>
            this.scanSingleSource({
              source,
              cycleId: cycle.cycleId,
              cycleStartUtc: cycle.startUtc,
              cycleEndUtc: cycle.endUtc,
              triggerType: 'MANUAL_SCAN_NOW',
              isBaselineScan,
              isRecoveryAfterDowntime,
              settings,
              referenceUtc: nowDt.toJSDate(),
              maxArticlesOverride: Math.max(this.maxArticlesPerScan, rangeArticleLimit),
              exactDateRange,
            })
          )
        );
        for (const res of batchResults) {
          sourceResults.push(res);
          totalDiscovered += res.articlesDiscovered;
          totalNew += res.newArticles;
          totalNewFlagged += res.flaggedArticles;
          if (res.status === SourceHealthStatus.WORKING) succeededCount++;
          else failedCount++;
        }
      }

      const endedAt = (params.referenceUtc ? nowDt : DateTime.utc()).toISO() || new Date().toISOString();

      this.db
        .prepare(`
          UPDATE monitoring_cycles
          SET scan_count = scan_count + 1,
              baseline_completed = 1,
              new_articles_count = new_articles_count + ?,
              flagged_articles_count = (
                SELECT COUNT(*) FROM articles
                WHERE first_cycle_id = ? AND is_flagged = 1 AND timing_classification != ?
              ),
              last_heartbeat_utc = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(totalNew, cycle.cycleId, TimingClassification.OUTSIDE_WINDOW, endedAt, endedAt, cycle.cycleId);

      const cycleStats = this.getCycleStats(cycle.cycleId);
      const rangeStats = this.getDateRangeStats(params.fromDate, params.toDate);

      this.logEvent({
        severity: 'INFO',
        component: 'DISCOVERY',
        eventType: 'DATE_RANGE_EXTRACTION',
        message: `جستجوی بازه تاریخی ${params.fromDate} تا ${params.toDate} انجام شد: ${rangeStats.eligibleFlaggedCount} مقاله واجد شرایط از مجموع ${rangeStats.totalArticlesInRange} مقاله در این بازه یافت شد.`,
        details: {
          fromDate: params.fromDate,
          toDate: params.toDate,
          ...rangeStats,
          sourcesScanned: enabledSources.length,
        },
        timestamp: endedAt,
      });

      const summary: DateRangeScanResult = {
        cycleId: cycle.cycleId,
        cycleKey: cycle.cycleKey,
        triggerType: 'MANUAL_SCAN_NOW',
        startedAt,
        endedAt,
        sourcesScanned: enabledSources.length,
        sourcesSucceeded: succeededCount,
        sourcesFailed: failedCount,
        articlesDiscoveredInScan: totalDiscovered,
        newArticlesInScan: totalNew,
        newFlaggedInScan: totalNewFlagged,
        currentCycleTotalFlagged: cycleStats.totalFlagged,
        currentCyclePreviouslyDiscovered: Math.max(0, cycleStats.totalFlagged - totalNewFlagged),
        currentCycleManualReviewCount: cycleStats.manualReview,
        currentCycleUncertainDateCount: cycleStats.uncertainDates,
        sourceResults,
        fromDate: params.fromDate,
        toDate: params.toDate,
        totalArticlesInRange: rangeStats.totalArticlesInRange,
        eligibleFlaggedCount: rangeStats.eligibleFlaggedCount,
        confirmedCount: rangeStats.confirmedCount,
        probableCount: rangeStats.probableCount,
        manualReviewCount: rangeStats.manualReviewCount,
      };

      this.lastScanSummary = summary;
      return summary;
    } finally {
      this.isScanningNow = false;
    }
  }

  private async scanSingleSource(params: {
    source: SourceRecord;
    cycleId: number;
    cycleStartUtc: string;
    cycleEndUtc: string;
    triggerType: string;
    isBaselineScan: boolean;
    isRecoveryAfterDowntime: boolean;
    settings: ReturnType<MonitoringEngine['getRuntimeSettings']>;
    referenceUtc: Date;
    maxArticlesOverride?: number;
    exactDateRange?: { fromDate: string; toDate: string };
  }) {
    const {
      source,
      cycleId,
      cycleStartUtc,
      cycleEndUtc,
      triggerType,
      isBaselineScan,
      isRecoveryAfterDowntime,
      settings,
      referenceUtc,
      maxArticlesOverride,
      exactDateRange,
    } = params;

    const scanStart = DateTime.fromJSDate(referenceUtc, { zone: 'utc' }).toISO() || new Date().toISOString();

    this.db
      .prepare('UPDATE sources SET status = ?, last_scan_at = ?, updated_at = ? WHERE id = ?')
      .run(SourceHealthStatus.SCANNING, scanStart, scanStart, source.id);

    const runInsert = this.db
      .prepare(`
        INSERT INTO scan_runs (cycle_id, source_id, trigger_type, started_at, status)
        VALUES (?, ?, ?, ?, 'RUNNING')
      `)
      .run(cycleId, source.id, triggerType, scanStart);
    const scanRunId = Number(runInsert.lastInsertRowid);

    try {
      // Check whether periodic deeper reconciliation is due for this source
      const lastReconcileRow = this.db
        .prepare('SELECT MAX(last_reconciliation_at) AS lastRec FROM api_checkpoints WHERE source_slug = ?')
        .get(source.slug) as { lastRec: string | null } | undefined;
      let isReconciliation = false;
      if (lastReconcileRow?.lastRec) {
        const lastRecDt = DateTime.fromISO(lastReconcileRow.lastRec, { zone: 'utc' });
        const nowDt = DateTime.fromJSDate(referenceUtc, { zone: 'utc' });
        if (lastRecDt.isValid && nowDt.diff(lastRecDt, 'hours').hours >= this.config.apiReconciliationHours) {
          isReconciliation = true;
        }
      }

      const adapter = getJournalAdapter(source.adapterType);
      const output = await adapter.scan({
        source,
        fetcher: this.fetcher,
        fetchOptions: {
          timeoutMs: settings.httpTimeoutMs,
          retries: settings.httpRetries,
          allowLocalInTests: this.allowLocalInTests,
        },
        maxConcurrency: settings.maxConcurrency,
        maxArticlesPerScan: maxArticlesOverride ?? this.maxArticlesPerScan,
        enableSupplementaryLookup: this.enableSupplementaryLookup,
        springerNatureApiKey: this.config.springerNatureApiKey,
        ncbiApiKey: this.config.ncbiApiKey,
        ncbiToolName: this.config.ncbiToolName,
        ncbiEmail: this.config.ncbiEmail,
        crossrefMailto: this.config.crossrefMailto,
        apiLookbackDays: settings.apiLookbackDays,
        isReconciliation,
        referenceUtc,
        exactDateRange,
        db: this.db,
      });

      let newArticles = 0;
      let flaggedArticles = 0;

      for (const payload of output.items) {
        const persisted = await this.processAndPersistArticle({
          payload,
          source,
          cycleId,
          scanRunId,
          cycleStartUtc,
          cycleEndUtc,
          isBaselineScan,
          isRecoveryAfterDowntime,
          settings,
          observedAtUtc: scanStart,
          isExactDateExtraction: Boolean(exactDateRange),
        });
        if (persisted.isNewArticle) newArticles++;
        if (persisted.isNewArticle && persisted.isFlagged) flaggedArticles++;
      }

      const scanEnd = DateTime.utc().toISO() || new Date().toISOString();

      // Record per-channel check history (API & RSS)
      if (output.channelChecks && output.channelChecks.length > 0) {
        const insertCheck = this.db.prepare(`
          INSERT INTO channel_check_history (
            source_id, cycle_id, channel_category, provider_name, checked_at,
            status, items_found, matched_items, error_message, details_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const ch of output.channelChecks) {
          insertCheck.run(
            source.id,
            cycleId,
            ch.channelCategory,
            ch.providerName,
            scanEnd,
            ch.status,
            ch.itemsFound,
            ch.matchedItems,
            ch.errorMessage,
            JSON.stringify(ch.details || {})
          );
        }
      }

      this.db
        .prepare(`
          UPDATE scan_runs
          SET ended_at = ?, status = 'SUCCESS', articles_discovered = ?, new_articles_count = ?, flagged_count = ?
          WHERE id = ?
        `)
        .run(scanEnd, output.items.length, newArticles, flaggedArticles, scanRunId);

      const sourceCounts = this.computeSourceVerificationCounts(source.id);

      this.db
        .prepare(`
          UPDATE sources
          SET status = ?,
              direct_access_status = ?,
              fallback_access_status = ?,
              primary_api_status = ?,
              rss_status = ?,
              effective_monitoring_status = ?,
              active_retrieval_method = ?,
              publisher_date_verifiable = ?,
              channel_diagnostics_json = ?,
              last_successful_scan = ?,
              last_scan_at = ?,
              last_api_check = COALESCE(?, last_api_check),
              last_rss_check = COALESCE(?, last_rss_check),
              last_error = NULL,
              discovered_count = ?,
              api_discovered_count = ?,
              rss_discovered_count = ?,
              matched_count = ?,
              unverified_count = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(
          SourceHealthStatus.WORKING,
          output.directAccessStatus,
          output.fallbackAccessStatus,
          output.primaryApiStatus,
          output.rssStatus,
          output.effectiveMonitoringStatus,
          output.activeRetrievalMethod,
          output.publisherDateVerifiable ? 1 : 0,
          JSON.stringify(output.channelDiagnostics || []),
          scanEnd,
          scanEnd,
          output.lastApiCheck,
          output.lastRssCheck,
          sourceCounts.discoveredCount,
          sourceCounts.apiDiscoveredCount,
          sourceCounts.rssDiscoveredCount,
          sourceCounts.matchedCount,
          sourceCounts.unverifiedCount,
          scanEnd,
          source.id
        );

      return {
        sourceId: source.id,
        slug: source.slug,
        journalName: source.journalName,
        status: SourceHealthStatus.WORKING,
        articlesDiscovered: output.items.length,
        newArticles,
        flaggedArticles,
        error: null,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isTemporarilyBlocked =
        (err instanceof SourceAccessError &&
          (err.directAccessStatus === AccessChannelStatus.BLOCKED ||
            err.effectiveMonitoringStatus === EffectiveMonitoringStatus.CLOUDFLARE_BLOCKED)) ||
        /cloudflare|403|429|challenge|timeout|aborted/i.test(errMsg);
      const failedStatus = isTemporarilyBlocked
        ? SourceHealthStatus.TEMPORARILY_UNAVAILABLE
        : SourceHealthStatus.ERROR;
      const scanEnd = DateTime.utc().toISO() || new Date().toISOString();

      const directStatus =
        err instanceof SourceAccessError
          ? err.directAccessStatus
          : isTemporarilyBlocked
            ? AccessChannelStatus.BLOCKED
            : AccessChannelStatus.UNAVAILABLE;
      const fallbackStatus =
        err instanceof SourceAccessError ? err.fallbackAccessStatus : AccessChannelStatus.UNAVAILABLE;
      const effectiveStatus =
        err instanceof SourceAccessError
          ? err.effectiveMonitoringStatus
          : isTemporarilyBlocked
            ? EffectiveMonitoringStatus.CLOUDFLARE_BLOCKED
            : EffectiveMonitoringStatus.TEMPORARILY_UNAVAILABLE;
      const diagnostics = err instanceof SourceAccessError ? err.channelDiagnostics : [];

      this.db
        .prepare(`
          UPDATE scan_runs
          SET ended_at = ?, status = 'FAILED', error_message = ?
          WHERE id = ?
        `)
        .run(scanEnd, errMsg, scanRunId);

      // CRITICAL: Never automatically disable source.enabled after HTTP 403 / Cloudflare block
      const rssDiag = diagnostics.find((d) => /rss/i.test(d.channel));
      const apiDiag = diagnostics.find((d) => /pubmed|crossref|springer|europe pmc/i.test(d.channel));
      this.db
        .prepare(`
          UPDATE sources
          SET status = ?,
              direct_access_status = ?,
              fallback_access_status = ?,
              primary_api_status = ?,
              rss_status = ?,
              effective_monitoring_status = ?,
              active_retrieval_method = NULL,
              publisher_date_verifiable = 0,
              channel_diagnostics_json = ?,
              last_scan_at = ?,
              last_api_check = COALESCE(?, last_api_check),
              last_rss_check = COALESCE(?, last_rss_check),
              last_error = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(
          failedStatus,
          directStatus,
          fallbackStatus,
          apiDiag ? apiDiag.status : AccessChannelStatus.UNAVAILABLE,
          rssDiag ? rssDiag.status : AccessChannelStatus.UNAVAILABLE,
          effectiveStatus,
          JSON.stringify(diagnostics),
          scanEnd,
          apiDiag ? scanEnd : null,
          rssDiag ? scanEnd : null,
          errMsg,
          scanEnd,
          source.id
        );

      this.logEvent({
        severity: 'ERROR',
        component: 'SCRAPER',
        sourceSlug: source.slug,
        eventType: 'SOURCE_SCAN_ERROR',
        message: `خطا در پایش منبع ${source.journalName}: ${errMsg}`,
        details: { url: source.websiteUrl, status: failedStatus, effectiveStatus },
        timestamp: scanEnd,
      });

      return {
        sourceId: source.id,
        slug: source.slug,
        journalName: source.journalName,
        status: failedStatus,
        articlesDiscovered: 0,
        newArticles: 0,
        flaggedArticles: 0,
        error: errMsg,
      };
    }
  }

  private async processAndPersistArticle(params: {
    payload: RetrievedArticlePayload;
    source: SourceRecord;
    cycleId: number;
    scanRunId: number;
    cycleStartUtc: string;
    cycleEndUtc: string;
    isBaselineScan: boolean;
    isRecoveryAfterDowntime: boolean;
    settings: ReturnType<MonitoringEngine['getRuntimeSettings']>;
    observedAtUtc: string;
    isExactDateExtraction?: boolean;
  }): Promise<{ articleId: number; isNewArticle: boolean; isFlagged: boolean }> {
    const {
      payload,
      source,
      cycleId,
      scanRunId,
      cycleStartUtc,
      cycleEndUtc,
      isBaselineScan,
      isRecoveryAfterDowntime,
      settings,
      observedAtUtc,
      isExactDateExtraction,
    } = params;

    const metadataHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          title: payload.title,
          subtitle: payload.subtitle,
          abstract: payload.abstract,
          articleType: payload.articleType,
          pubDate: payload.dateVerification.normalizedDate,
        })
      )
      .digest('hex');

    // Step 1: Deduplication check (1. DOI -> 2. Canonical URL -> 3. Normalized Title + Journal + Author)
    const existing = findExistingArticle(this.db, {
      doi: payload.doi,
      canonicalUrl: payload.canonicalUrl,
      title: payload.title,
      journal: payload.journal,
      authors: payload.authors,
    });

    if (existing) {
      const existingRow = this.db
        .prepare(
          `SELECT a.title, a.doi, a.publisher_pub_date, a.publisher_pub_timestamp, a.publisher_pub_has_time,
                  a.rss_pub_date, a.pubmed_pub_date, a.crossref_pub_date, a.rss_entry_timestamp, a.api_indexed_at,
                  a.timing_classification, a.discovery_source, a.metadata_conflicts_json,
                  mc.start_utc AS cycle_start_utc, mc.end_utc AS cycle_end_utc
           FROM articles a
           LEFT JOIN monitoring_cycles mc ON mc.id = a.first_cycle_id
           WHERE a.id = ?`
        )
        .get(existing.articleId) as Record<string, unknown>;

      // Detect conflicts between existing persisted record and newly observed metadata (e.g. API vs RSS)
      const prevConflicts = safeJsonParse<MetadataConflictDetail[]>(
        existingRow.metadata_conflicts_json as string,
        []
      );
      const crossScanConflicts = detectMetadataConflicts(
        {
          title: String(existingRow.title || ''),
          doi: (existingRow.doi as string) || null,
          pubDate:
            (existingRow.rss_pub_date as string) ||
            (existingRow.pubmed_pub_date as string) ||
            (existingRow.crossref_pub_date as string) ||
            null,
          sourceLabel: String(existingRow.discovery_source || 'Existing Record'),
        },
        {
          title: payload.title,
          doi: payload.doi,
          pubDate: payload.rssPubDate || payload.pubmedPubDate || payload.crossrefPubDate || null,
          sourceLabel: payload.discoverySource || 'Incoming Source',
        },
        observedAtUtc
      );
      const mergedConflicts = mergeMetadataConflicts(
        mergeMetadataConflicts(prevConflicts, payload.detectedConflicts || []),
        crossScanConflicts
      );

      // Upsert all contributing discovery sources into article_sources
      this.upsertArticleSources(existing.articleId, source.id, payload, observedAtUtc);

      // Recompute unified VerificationState from ALL recorded sources for this article
      const allArticleSources = this.db
        .prepare('SELECT source_type, provider_name FROM article_sources WHERE article_id = ?')
        .all(existing.articleId) as Array<{ source_type: DiscoverySourceType; provider_name: string }>;

      const nextVerificationState = computeVerificationState({
        sources: allArticleSources.map((r) => ({
          sourceType: r.source_type,
          providerName: r.provider_name,
        })),
        hasMetadataConflict: mergedConflicts.length > 0,
      });

      const mergedRssPubDate = (existingRow.rss_pub_date as string | null) || payload.rssPubDate;
      const mergedPubmedPubDate = (existingRow.pubmed_pub_date as string | null) || payload.pubmedPubDate;
      const mergedCrossrefPubDate = (existingRow.crossref_pub_date as string | null) || payload.crossrefPubDate;
      const mergedRssEntryTs = (existingRow.rss_entry_timestamp as string | null) || payload.rssEntryTimestamp;
      const mergedApiIndexedAt = (existingRow.api_indexed_at as string | null) || payload.apiIndexedAt;

      let nextTimingClassification = String(existingRow.timing_classification || TimingClassification.OBSERVED_IN_WINDOW);
      const refStartUtc = (existingRow.cycle_start_utc as string | null) || cycleStartUtc;
      const refEndUtc = (existingRow.cycle_end_utc as string | null) || cycleEndUtc;
      if (
        nextTimingClassification !== TimingClassification.OUTSIDE_WINDOW &&
        isArticleOutsideCycleWindow({
          windowStartUtc: refStartUtc,
          windowEndUtc: refEndUtc,
          publisherPubDate: (existingRow.publisher_pub_date as string | null) || payload.dateVerification.normalizedDate,
          publisherTimestampUtc:
            (existingRow.publisher_pub_timestamp as string | null) || payload.dateVerification.publisherTimestampUtc,
          publisherHasExplicitTime:
            Number(existingRow.publisher_pub_has_time || 0) === 1 || payload.dateVerification.hasExplicitTime,
          rssPubDate: mergedRssPubDate,
          pubmedPubDate: mergedPubmedPubDate,
          crossrefPubDate: mergedCrossrefPubDate,
          rssEntryTimestamp: mergedRssEntryTs,
          apiIndexedAt: mergedApiIndexedAt,
        })
      ) {
        nextTimingClassification = TimingClassification.OUTSIDE_WINDOW;
      }

      // Update last_observed_at, verification_state, provenance, and enrich missing secondary identifiers
      // without creating duplicate article or duplicate discovery log entry
      this.db
        .prepare(`
          UPDATE articles
          SET last_observed_at = ?,
              doi = COALESCE(doi, ?),
              pmid = COALESCE(pmid, ?),
              pmcid = COALESCE(pmcid, ?),
              api_provider = COALESCE(api_provider, ?),
              rss_feed_url = COALESCE(rss_feed_url, ?),
              api_indexed_at = COALESCE(api_indexed_at, ?),
              rss_entry_timestamp = COALESCE(rss_entry_timestamp, ?),
              rss_pub_date = COALESCE(rss_pub_date, ?),
              pubmed_pub_date = COALESCE(pubmed_pub_date, ?),
              crossref_pub_date = COALESCE(crossref_pub_date, ?),
              verification_state = ?,
              timing_classification = ?,
              metadata_conflicts_json = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(
          observedAtUtc,
          payload.doi,
          payload.pmid,
          payload.pmcid,
          payload.apiProvider,
          payload.rssFeedUrl,
          payload.apiIndexedAt,
          payload.rssEntryTimestamp,
          payload.rssPubDate,
          payload.pubmedPubDate,
          payload.crossrefPubDate,
          nextVerificationState,
          nextTimingClassification,
          JSON.stringify(mergedConflicts),
          observedAtUtc,
          existing.articleId
        );

      // Record cross-source or repeat observation
      this.db
        .prepare(`
          INSERT INTO article_observations (
            article_id, source_id, cycle_id, scan_run_id, observed_at,
            source_listing_url, individual_article_url, is_baseline, is_recovery, details_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          existing.articleId,
          source.id,
          cycleId,
          scanRunId,
          observedAtUtc,
          payload.sourceListingUrl,
          payload.individualArticleUrl,
          isBaselineScan ? 1 : 0,
          isRecoveryAfterDowntime ? 1 : 0,
          JSON.stringify({
            deduplicatedBy: existing.matchedBy,
            listingDateText: payload.listingDateText,
            verificationState: nextVerificationState,
          })
        );

      // Re-classify ONLY if abstract or metadata actually changed (Section 6: avoid unnecessary LLM calls on repeated scans)
      if (existing.metadataHash !== metadataHash && payload.abstract) {
        const ruleResult = classifyArticleRuleBased({
          title: payload.title,
          subtitle: payload.subtitle,
          abstract: payload.abstract,
          abstractUnavailableReason: payload.abstractFailureReason,
          articleType: payload.articleType,
          journal: payload.journal,
          customDictionary: settings.customDictionary,
        });
        const finalClass = await enhanceClassificationWithAI({
          config: this.config,
          aiEnabled: settings.aiClassificationEnabled,
          title: payload.title,
          subtitle: payload.subtitle,
          abstract: payload.abstract,
          articleType: payload.articleType,
          ruleResult,
        });

        this.db
          .prepare(`
            UPDATE articles
            SET abstract = COALESCE(?, abstract),
                abstract_source = COALESCE(abstract_source, ?),
                abstract_retrieved_at = COALESCE(abstract_retrieved_at, ?),
                abstract_retrieval_status = ?,
                is_flagged = ?,
                detected_categories_json = ?,
                detection_bases_json = ?,
                systematic_review_status = ?,
                classification_confidence = ?,
                classification_explanation = ?,
                methodological_indicators_json = ?,
                metadata_hash = ?,
                updated_at = ?
            WHERE id = ?
          `)
          .run(
            payload.abstract,
            payload.abstractSource,
            payload.abstractRetrievedAt,
            payload.abstractRetrievalStatus,
            finalClass.isFlagged ? 1 : 0,
            JSON.stringify(finalClass.detectedCategories),
            JSON.stringify(finalClass.detectionBases),
            finalClass.systematicReviewStatus,
            finalClass.confidence,
            finalClass.explanation,
            JSON.stringify(finalClass.methodologicalIndicators),
            metadataHash,
            observedAtUtc,
            existing.articleId
          );
      }

      const row = this.db.prepare('SELECT is_flagged FROM articles WHERE id = ?').get(existing.articleId) as {
        is_flagged: number;
      };
      return { articleId: existing.articleId, isNewArticle: false, isFlagged: row.is_flagged === 1 };
    }

    // Step 2: Brand-new article -> Rule-based screening + optional AI hybrid semantic classification
    const ruleResult = classifyArticleRuleBased({
      title: payload.title,
      subtitle: payload.subtitle,
      abstract: payload.abstract,
      abstractUnavailableReason: payload.abstractFailureReason,
      articleType: payload.articleType,
      journal: payload.journal,
      customDictionary: settings.customDictionary,
    });

    const classification = await enhanceClassificationWithAI({
      config: this.config,
      aiEnabled: settings.aiClassificationEnabled,
      title: payload.title,
      subtitle: payload.subtitle,
      abstract: payload.abstract,
      articleType: payload.articleType,
      ruleResult,
    });

    // Step 2b: Multi-Source Publication Date Consensus & Verification
    // Cross-checks Publisher Page, PubMed Electronic Date, Europe PMC, Crossref Online/Created, and RSS
    // to catch print-issue re-deposits (e.g. an article published Sept 2 re-deposited Dec 1) and upgrade month-only dates.
    const existingDateSignalsCount = [
      payload.dateVerification.normalizedDate,
      payload.pubmedPubDate,
      payload.crossrefPubDate,
      payload.rssPubDate,
    ].filter((d) => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d))).length;

    const needsLiveDateVerification =
      this.enableSupplementaryLookup &&
      Boolean(payload.doi || payload.pmid) &&
      classification.isFlagged &&
      (!payload.dateVerification.normalizedDate ||
        !/^\d{4}-\d{2}-\d{2}$/.test(payload.dateVerification.normalizedDate) ||
        existingDateSignalsCount < 2 ||
        Boolean(isExactDateExtraction));

    let consensusResult = resolveConsensusPublicationDate({
      publisherPubDate: payload.dateVerification.normalizedDate,
      publisherDateVerified:
        payload.dateVerification.verificationStatus === DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE,
      pubmedPubDate: payload.pubmedPubDate,
      crossrefOnlineDate: payload.crossrefPubDate,
      crossrefCreatedDate: payload.apiIndexedAt ? payload.apiIndexedAt.slice(0, 10) : null,
      rssPubDate: payload.rssPubDate,
    });

    if (needsLiveDateVerification) {
      try {
        const liveCheck = await verifyArticlePublicationDateMultiSource({
          doi: payload.doi,
          pmid: payload.pmid,
          publisherPubDate: payload.dateVerification.normalizedDate,
          dateVerificationStatus: payload.dateVerification.verificationStatus,
          pubmedPubDate: payload.pubmedPubDate,
          crossrefPubDate: payload.crossrefPubDate,
          rssPubDate: payload.rssPubDate,
          fetcher: this.fetcher,
          fetchOptions: {
            timeoutMs: Math.min(settings.httpTimeoutMs, 7000),
            retries: 0,
            allowLocalInTests: this.allowLocalInTests,
          },
          crossrefMailto: this.config.crossrefMailto,
        });
        consensusResult = liveCheck.consensus;

        // Enrich missing scholarly dates & identifiers from verified Europe PMC / Crossref records
        if (liveCheck.europePmcPubDate) {
          if (
            !payload.pubmedPubDate ||
            !/^\d{4}-\d{2}-\d{2}$/.test(payload.pubmedPubDate) ||
            liveCheck.europePmcPubDate < payload.pubmedPubDate
          ) {
            payload.pubmedPubDate = liveCheck.europePmcPubDate;
          }
        }
        if (liveCheck.crossrefOnlineDate) {
          if (
            !payload.crossrefPubDate ||
            !/^\d{4}-\d{2}-\d{2}$/.test(payload.crossrefPubDate) ||
            consensusResult.printIssueRedepositDetected
          ) {
            payload.crossrefPubDate = liveCheck.crossrefOnlineDate;
          }
        } else if (liveCheck.crossrefCreatedDate && (!payload.crossrefPubDate || consensusResult.printIssueRedepositDetected)) {
          payload.crossrefPubDate = liveCheck.crossrefCreatedDate;
        }
        if (liveCheck.crossrefCreatedDateTime && (consensusResult.printIssueRedepositDetected || !payload.apiIndexedAt)) {
          payload.apiIndexedAt = liveCheck.crossrefCreatedDateTime;
        }
        if (!payload.pmid && liveCheck.pmidFound) payload.pmid = liveCheck.pmidFound;
        if (!payload.pmcid && liveCheck.pmcidFound) payload.pmcid = liveCheck.pmcidFound;
        if (!payload.abstract && liveCheck.abstractFound) {
          payload.abstract = liveCheck.abstractFound;
          payload.abstractSource = 'Europe PMC API (Date Verification)';
          payload.abstractRetrievedAt = observedAtUtc;
          payload.abstractRetrievalStatus = 'SUPPLEMENTARY_ONLY';
          payload.abstractFailureReason = null;
        }
      } catch {
        // Keep local consensus if live date enrichment times out
      }
    }

    // Append consensus audit trail records (deduplicated) for full transparency in Article Detail Modal
    if (consensusResult.auditRecords.length > 0) {
      const seenKeys = new Set(
        payload.dateVerification.allDates.map((d) => `${d.label}|${d.normalizedDate || d.rawText}`)
      );
      for (const rec of consensusResult.auditRecords) {
        const key = `${rec.label}|${rec.normalizedDate || rec.rawText}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          payload.dateVerification.allDates.push(rec);
        }
      }
    }

    // Record cross-source publication date discrepancy or print-issue re-deposit warning
    if (consensusResult.conflict) {
      payload.detectedConflicts = mergeMetadataConflicts(payload.detectedConflicts || [], [
        consensusResult.conflict,
      ]);
    }
    if (consensusResult.printIssueRedepositDetected && consensusResult.bestPublicationDate) {
      if (
        payload.dateVerification.normalizedDate &&
        payload.dateVerification.normalizedDate > consensusResult.bestPublicationDate
      ) {
        // Publisher page showed a later print/issue date while scholarly records proved an earlier online date
        payload.dateVerification.issuePublicationDate =
          payload.dateVerification.issuePublicationDate || payload.dateVerification.normalizedDate;
        payload.dateVerification.normalizedDate = consensusResult.bestPublicationDate;
        payload.dateVerification.dateLabel = `${consensusResult.verificationSummary}`;
      }
    }

    // Step 3: Timing classification (strictly separating publisher pub time vs first observed time
    // and strictly enforcing the 23h 59m Iran window)
    const timingClassification = determineTimingClassification({
      dateVerification: payload.dateVerification,
      firstObservedUtc: observedAtUtc,
      windowStartUtc: cycleStartUtc,
      windowEndUtc: cycleEndUtc,
      isBaselineScan,
      isRecoveryAfterDowntime,
      rssPubDate: payload.rssPubDate,
      pubmedPubDate: payload.pubmedPubDate,
      crossrefPubDate: payload.crossrefPubDate,
      rssEntryTimestamp: payload.rssEntryTimestamp,
      apiIndexedAt: payload.apiIndexedAt,
    });

    const initialVerificationState = computeVerificationState({
      sources: payload.contributingSources.map((s) => ({
        sourceType: s.sourceType,
        providerName: s.providerName,
      })),
      hasMetadataConflict: (payload.detectedConflicts || []).length > 0,
    });

    const normalizedTitleKey = buildNormalizedTitleKey(payload.title, payload.journal, payload.authors);

    const insertArticle = this.db
      .prepare(`
        INSERT INTO articles (
          title, subtitle, normalized_title_key, journal, doi, pmid, pmcid,
          canonical_url, original_publisher_url, source_record_url, feed_guid,
          discovery_source, retrieval_method, verification_state, api_provider,
          rss_feed_url, api_indexed_at, rss_entry_timestamp, metadata_conflicts_json,
          authors_json, abstract, abstract_source, abstract_retrieved_at,
          abstract_retrieval_status, abstract_failure_reason,
          publisher_pub_date, publisher_pub_date_raw, publisher_pub_date_label,
          publisher_pub_timestamp, publisher_pub_has_time, publisher_pub_timezone,
          issue_pub_date, print_pub_date, rss_pub_date, pubmed_pub_date, crossref_pub_date,
          all_dates_json, date_retrieved_at, date_verification_status,
          first_observed_at, last_observed_at, first_cycle_id, article_type,
          is_flagged, detected_categories_json, detection_bases_json,
          systematic_review_status, classification_confidence, classification_explanation,
          methodological_indicators_json, timing_classification, metadata_hash, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?
        )
      `)
      .run(
        payload.title,
        payload.subtitle,
        normalizedTitleKey,
        payload.journal,
        payload.doi,
        payload.pmid,
        payload.pmcid,
        payload.canonicalUrl,
        payload.originalPublisherUrl,
        payload.sourceRecordUrl,
        payload.feedGuid,
        payload.discoverySource,
        payload.retrievalMethod ? String(payload.retrievalMethod) : null,
        initialVerificationState,
        payload.apiProvider,
        payload.rssFeedUrl,
        payload.apiIndexedAt,
        payload.rssEntryTimestamp,
        JSON.stringify(payload.detectedConflicts || []),
        JSON.stringify(payload.authors),
        payload.abstract,
        payload.abstractSource,
        payload.abstractRetrievedAt,
        payload.abstractRetrievalStatus,
        payload.abstractFailureReason,
        payload.dateVerification.normalizedDate,
        payload.dateVerification.exactDateText,
        payload.dateVerification.dateLabel,
        payload.dateVerification.publisherTimestampUtc,
        payload.dateVerification.hasExplicitTime ? 1 : 0,
        payload.dateVerification.publicationTimezone,
        payload.dateVerification.issuePublicationDate,
        payload.dateVerification.printPublicationDate,
        payload.rssPubDate,
        payload.pubmedPubDate,
        payload.crossrefPubDate,
        JSON.stringify(payload.dateVerification.allDates),
        payload.dateVerification.retrievedAtUtc,
        payload.dateVerification.verificationStatus,
        observedAtUtc,
        observedAtUtc,
        cycleId,
        payload.articleType,
        classification.isFlagged ? 1 : 0,
        JSON.stringify(classification.detectedCategories),
        JSON.stringify(classification.detectionBases),
        classification.systematicReviewStatus,
        classification.confidence,
        classification.explanation,
        JSON.stringify(classification.methodologicalIndicators),
        timingClassification,
        metadataHash,
        observedAtUtc,
        observedAtUtc
      );

    const articleId = Number(insertArticle.lastInsertRowid);

    // Persist contributing discovery sources for full provenance & Source History
    this.upsertArticleSources(articleId, source.id, payload, observedAtUtc);

    // Record first observation
    this.db
      .prepare(`
        INSERT INTO article_observations (
          article_id, source_id, cycle_id, scan_run_id, observed_at,
          source_listing_url, individual_article_url, is_baseline, is_recovery, details_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        articleId,
        source.id,
        cycleId,
        scanRunId,
        observedAtUtc,
        payload.sourceListingUrl,
        payload.individualArticleUrl,
        isBaselineScan ? 1 : 0,
        isRecoveryAfterDowntime ? 1 : 0,
        JSON.stringify({
          listingDateText: payload.listingDateText,
          initialDiscovery: true,
          verificationState: initialVerificationState,
        })
      );

    // Record classification evidence items
    const insertEvidence = this.db.prepare(`
      INSERT INTO classification_evidence (
        article_id, classification_source, detected_category, detection_basis,
        matched_phrase, supporting_sentences_json, methodological_assessment,
        confidence, explanation, raw_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    if (classification.phraseMatches.length > 0) {
      for (const m of classification.phraseMatches) {
        insertEvidence.run(
          articleId,
          classification.classificationSource,
          m.category,
          m.basis,
          m.matchedText,
          JSON.stringify(classification.supportingSentences),
          classification.systematicReviewStatus,
          classification.confidence,
          classification.explanation,
          classification.aiRawAssessment ? JSON.stringify(classification.aiRawAssessment) : null,
          observedAtUtc
        );
      }
    } else {
      insertEvidence.run(
        articleId,
        classification.classificationSource,
        null,
        payload.abstract ? 'ABSTRACT' : 'TITLE',
        null,
        JSON.stringify(classification.supportingSentences),
        classification.systematicReviewStatus,
        classification.confidence,
        classification.explanation,
        classification.aiRawAssessment ? JSON.stringify(classification.aiRawAssessment) : null,
        observedAtUtc
      );
    }

    // Generate exactly ONE chronological live discovery log entry per genuinely new discovery
    if (classification.isFlagged) {
      const catNames = classification.detectedCategories
        .map((c) => CATEGORY_LABELS_FA[c] || c)
        .join('، ');
      const statusLabel = SR_STATUS_LABELS_FA[classification.systematicReviewStatus] || classification.systematicReviewStatus;
      this.logEvent({
        severity: 'INFO',
        component: 'DISCOVERY',
        sourceSlug: source.slug,
        articleId,
        eventType: 'ARTICLE_DISCOVERED',
        message: `مقاله جدید Flagged در ${source.journalName}: «${payload.title}» — Article Type: ${catNames} — وضعیت: ${statusLabel}`,
        details: {
          title: payload.title,
          journal: source.journalName,
          canonicalUrl: payload.canonicalUrl,
          detectedCategories: classification.detectedCategories,
          detectionBases: classification.detectionBases,
          systematicReviewStatus: classification.systematicReviewStatus,
          verificationState: initialVerificationState,
          publisherPubDate: payload.dateVerification.normalizedDate,
          publisherPubDateRaw: payload.dateVerification.exactDateText,
          publisherPubHasTime: payload.dateVerification.hasExplicitTime,
          publisherPubTimestamp: payload.dateVerification.publisherTimestampUtc,
          firstObservedAt: observedAtUtc,
          timingClassification,
          isBaselineScan,
        },
        timestamp: observedAtUtc,
      });
    }

    return { articleId, isNewArticle: true, isFlagged: classification.isFlagged };
  }

  private upsertArticleSources(
    articleId: number,
    sourceId: number,
    payload: RetrievedArticlePayload,
    observedAtUtc: string
  ) {
    const stmt = this.db.prepare(`
      INSERT INTO article_sources (
        article_id, source_id, provider_name, source_type, channel_url,
        external_id, api_indexed_at, rss_entry_timestamp,
        title_observed, doi_observed, pub_date_observed,
        discovered_at, last_seen_at, metadata_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
      ON CONFLICT(article_id, provider_name) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        channel_url = COALESCE(excluded.channel_url, article_sources.channel_url),
        external_id = COALESCE(excluded.external_id, article_sources.external_id),
        api_indexed_at = COALESCE(excluded.api_indexed_at, article_sources.api_indexed_at),
        rss_entry_timestamp = COALESCE(excluded.rss_entry_timestamp, article_sources.rss_entry_timestamp),
        doi_observed = COALESCE(excluded.doi_observed, article_sources.doi_observed)
    `);

    for (const src of payload.contributingSources) {
      stmt.run(
        articleId,
        sourceId,
        src.providerName,
        src.sourceType,
        src.channelUrl,
        src.externalId,
        src.apiIndexedAt,
        src.rssEntryTimestamp,
        src.titleObserved,
        src.doiObserved,
        src.pubDateObserved,
        observedAtUtc,
        observedAtUtc
      );
    }
  }

  private computeSourceVerificationCounts(sourceId: number) {
    const row = this.db
      .prepare(`
        WITH source_articles AS (
          SELECT DISTINCT article_id FROM article_observations WHERE source_id = ?
        )
        SELECT
          (SELECT COUNT(*) FROM source_articles) AS discoveredCount,
          (SELECT COUNT(DISTINCT s.article_id) FROM article_sources s
            WHERE s.article_id IN (SELECT article_id FROM source_articles) AND s.source_type = 'API') AS apiDiscoveredCount,
          (SELECT COUNT(DISTINCT s.article_id) FROM article_sources s
            WHERE s.article_id IN (SELECT article_id FROM source_articles) AND s.source_type = 'RSS') AS rssDiscoveredCount,
          (SELECT COUNT(*) FROM articles a
            WHERE a.id IN (SELECT article_id FROM source_articles)
              AND a.verification_state IN ('API_AND_RSS_MATCHED', 'MULTIPLE_API_SOURCES_MATCHED')) AS matchedCount,
          (SELECT COUNT(*) FROM articles a
            WHERE a.id IN (SELECT article_id FROM source_articles)
              AND a.verification_state NOT IN ('API_AND_RSS_MATCHED', 'MULTIPLE_API_SOURCES_MATCHED')) AS unverifiedCount
      `)
      .get(sourceId) as Record<string, number | null>;

    return {
      discoveredCount: Number(row.discoveredCount || 0),
      apiDiscoveredCount: Number(row.apiDiscoveredCount || 0),
      rssDiscoveredCount: Number(row.rssDiscoveredCount || 0),
      matchedCount: Number(row.matchedCount || 0),
      unverifiedCount: Number(row.unverifiedCount || 0),
    };
  }

  getCycleStats(cycleId: number) {
    const row = this.db
      .prepare(`
        SELECT
          COUNT(*) AS totalArticles,
          SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) AS totalFlagged,
          SUM(CASE WHEN COALESCE(manual_override_status, systematic_review_status) = ? THEN 1 ELSE 0 END) AS confirmed,
          SUM(CASE WHEN COALESCE(manual_override_status, systematic_review_status) = ? THEN 1 ELSE 0 END) AS probable,
          SUM(CASE WHEN COALESCE(manual_override_status, systematic_review_status) = ? THEN 1 ELSE 0 END) AS manualReview,
          SUM(CASE WHEN is_flagged = 1 AND COALESCE(manual_override_status, systematic_review_status) = ? THEN 1 ELSE 0 END) AS otherSynthesis,
          SUM(CASE WHEN is_flagged = 1 AND (
            date_verification_status IN (?, ?, ?) OR
            timing_classification IN (?, ?, ?)
          ) THEN 1 ELSE 0 END) AS uncertainDates
        FROM articles
        WHERE first_cycle_id = ?
          AND timing_classification != ?
      `)
      .get(
        SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED,
        SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE,
        SystematicReviewStatus.MANUAL_REVIEW_REQUIRED,
        SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW,
        DateVerificationStatus.NOT_AVAILABLE_ON_ARTICLE_PAGE,
        DateVerificationStatus.ARTICLE_PAGE_UNREACHABLE,
        DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE,
        TimingClassification.DATE_ONLY_UNCERTAIN,
        TimingClassification.INITIAL_SCAN_UNVERIFIED,
        TimingClassification.RECOVERED_AFTER_DOWNTIME,
        cycleId,
        TimingClassification.OUTSIDE_WINDOW
      ) as Record<string, number | null>;

    return {
      totalArticles: Number(row.totalArticles || 0),
      totalFlagged: Number(row.totalFlagged || 0),
      confirmed: Number(row.confirmed || 0),
      probable: Number(row.probable || 0),
      manualReview: Number(row.manualReview || 0),
      otherSynthesis: Number(row.otherSynthesis || 0),
      uncertainDates: Number(row.uncertainDates || 0),
    };
  }

  getRecentDaysStats(days: number, referenceUtc?: Date) {
    const rows = this.db
      .prepare(`
        SELECT is_flagged,
               COALESCE(manual_override_status, systematic_review_status) AS effective_status,
               publisher_pub_date, publisher_pub_timestamp,
               rss_pub_date, pubmed_pub_date, crossref_pub_date,
               rss_entry_timestamp, api_indexed_at
        FROM articles
      `)
      .all() as Array<Record<string, unknown>>;

    let totalArticles = 0;
    let totalFlagged = 0;
    let confirmed = 0;
    let probable = 0;
    let manualReview = 0;

    for (const row of rows) {
      const inRange = isArticlePublishedWithinLastDays({
        days,
        referenceUtc,
        publisherPubDate: (row.publisher_pub_date as string | null) || null,
        publisherTimestampUtc: (row.publisher_pub_timestamp as string | null) || null,
        rssPubDate: (row.rss_pub_date as string | null) || null,
        pubmedPubDate: (row.pubmed_pub_date as string | null) || null,
        crossrefPubDate: (row.crossref_pub_date as string | null) || null,
        rssEntryTimestamp: (row.rss_entry_timestamp as string | null) || null,
        apiIndexedAt: (row.api_indexed_at as string | null) || null,
      });
      if (!inRange) continue;

      totalArticles++;
      if (Number(row.is_flagged) === 1) {
        totalFlagged++;
        const st = String(row.effective_status || '');
        if (st === SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED) confirmed++;
        else if (st === SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE) probable++;
        else if (st === SystematicReviewStatus.MANUAL_REVIEW_REQUIRED) manualReview++;
      }
    }

    return {
      totalArticles,
      totalFlagged,
      confirmed,
      probable,
      manualReview,
    };
  }

  getExactDateStats(targetDate: string) {
    const rows = this.db
      .prepare(`
        SELECT is_flagged,
               COALESCE(manual_override_status, systematic_review_status) AS effective_status,
               publisher_pub_date, publisher_pub_timestamp,
               rss_pub_date, pubmed_pub_date, crossref_pub_date,
               rss_entry_timestamp, api_indexed_at
        FROM articles
      `)
      .all() as Array<Record<string, unknown>>;

    let totalArticlesOnDate = 0;
    let eligibleFlaggedCount = 0;
    let confirmedCount = 0;
    let probableCount = 0;
    let manualReviewCount = 0;

    for (const row of rows) {
      const matches = isArticlePublishedOnDate({
        targetDate,
        publisherPubDate: (row.publisher_pub_date as string | null) || null,
        publisherTimestampUtc: (row.publisher_pub_timestamp as string | null) || null,
        rssPubDate: (row.rss_pub_date as string | null) || null,
        pubmedPubDate: (row.pubmed_pub_date as string | null) || null,
        crossrefPubDate: (row.crossref_pub_date as string | null) || null,
        rssEntryTimestamp: (row.rss_entry_timestamp as string | null) || null,
        apiIndexedAt: (row.api_indexed_at as string | null) || null,
      });
      if (!matches) continue;

      totalArticlesOnDate++;
      if (Number(row.is_flagged) === 1) {
        eligibleFlaggedCount++;
        const st = String(row.effective_status || '');
        if (st === SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED) confirmedCount++;
        else if (st === SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE) probableCount++;
        else if (st === SystematicReviewStatus.MANUAL_REVIEW_REQUIRED) manualReviewCount++;
      }
    }

    return {
      totalArticlesOnDate,
      eligibleFlaggedCount,
      confirmedCount,
      probableCount,
      manualReviewCount,
    };
  }

  getDateRangeStats(fromDate: string, toDate: string) {
    const rows = this.db
      .prepare(`
        SELECT is_flagged,
               COALESCE(manual_override_status, systematic_review_status) AS effective_status,
               publisher_pub_date, publisher_pub_timestamp,
               rss_pub_date, pubmed_pub_date, crossref_pub_date,
               rss_entry_timestamp, api_indexed_at
        FROM articles
      `)
      .all() as Array<Record<string, unknown>>;

    let totalArticlesInRange = 0;
    let eligibleFlaggedCount = 0;
    let confirmedCount = 0;
    let probableCount = 0;
    let manualReviewCount = 0;

    for (const row of rows) {
      const matches = isArticlePublishedInDateRange({
        fromDate,
        toDate,
        publisherPubDate: (row.publisher_pub_date as string | null) || null,
        publisherTimestampUtc: (row.publisher_pub_timestamp as string | null) || null,
        rssPubDate: (row.rss_pub_date as string | null) || null,
        pubmedPubDate: (row.pubmed_pub_date as string | null) || null,
        crossrefPubDate: (row.crossref_pub_date as string | null) || null,
        rssEntryTimestamp: (row.rss_entry_timestamp as string | null) || null,
        apiIndexedAt: (row.api_indexed_at as string | null) || null,
      });
      if (!matches) continue;

      totalArticlesInRange++;
      if (Number(row.is_flagged) === 1) {
        eligibleFlaggedCount++;
        const st = String(row.effective_status || '');
        if (st === SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED) confirmedCount++;
        else if (st === SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE) probableCount++;
        else if (st === SystematicReviewStatus.MANUAL_REVIEW_REQUIRED) manualReviewCount++;
      }
    }

    return {
      totalArticlesInRange,
      eligibleFlaggedCount,
      confirmedCount,
      probableCount,
      manualReviewCount,
    };
  }
}

export function mapSourceRow(row: Record<string, unknown>): SourceRecord {
  const enabled = Number(row.enabled) === 1;
  const rawEffective = row.effective_monitoring_status as EffectiveMonitoringStatus | undefined;
  return {
    id: Number(row.id),
    slug: String(row.slug),
    journalName: String(row.journal_name),
    websiteUrl: String(row.website_url || ''),
    adapterType: String(row.adapter_type),
    enabled,
    pollingIntervalMinutes: row.polling_interval_minutes != null ? Number(row.polling_interval_minutes) : null,
    status: String(row.status) as SourceHealthStatus,
    directAccessStatus: (row.direct_access_status as AccessChannelStatus) || AccessChannelStatus.NOT_ATTEMPTED,
    fallbackAccessStatus: (row.fallback_access_status as AccessChannelStatus) || AccessChannelStatus.NOT_ATTEMPTED,
    primaryApiStatus: (row.primary_api_status as AccessChannelStatus) || AccessChannelStatus.NOT_ATTEMPTED,
    rssStatus: (row.rss_status as AccessChannelStatus) || AccessChannelStatus.NOT_ATTEMPTED,
    effectiveMonitoringStatus: !enabled
      ? EffectiveMonitoringStatus.DISABLED
      : rawEffective || EffectiveMonitoringStatus.WORKING,
    activeRetrievalMethod: (row.active_retrieval_method as string) || null,
    publisherDateVerifiable: Number(row.publisher_date_verifiable || 0) === 1,
    channelDiagnostics: safeJsonParse<ChannelDiagnosticEntry[]>(row.channel_diagnostics_json as string, []),
    lastSuccessfulScan: (row.last_successful_scan as string) || null,
    lastScanAt: (row.last_scan_at as string) || null,
    lastApiCheck: (row.last_api_check as string) || null,
    lastRssCheck: (row.last_rss_check as string) || null,
    lastError: (row.last_error as string) || null,
    discoveredCount: Number(row.discovered_count || 0),
    apiDiscoveredCount: Number(row.api_discovered_count || 0),
    rssDiscoveredCount: Number(row.rss_discovered_count || 0),
    matchedCount: Number(row.matched_count || 0),
    unverifiedCount: Number(row.unverified_count || 0),
    isCustomSource: Number(row.is_custom || 0) === 1 || Number(row.is_configurable_slot || 0) === 1,
    configJson: safeJsonParse<Record<string, unknown>>(row.config_json as string, {}),
  };
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
