import {
  ArticleDetailDTO,
  ArticleSummaryDTO,
  CycleWindowInfo,
  HealthCheckConditionMode,
  ReviewCategory,
  SourceHealthCheckReport,
  SourceRecord,
  SystematicReviewStatus,
} from '../../shared/types';

export type ArticleWindowScope =
  | 'active_window'
  | 'last_7_days'
  | 'specific_date'
  | 'date_range'
  | 'all_in_window'
  | 'all';

export interface OverviewResponse {
  monitoringRunning: boolean;
  isScanningNow: boolean;
  windowInfo: CycleWindowInfo;
  activeCycle: {
    id: number;
    cycleKey: string;
    status: string;
    scanCount: number;
    baselineCompleted: boolean;
    downtimes: Array<{ fromUtc: string; toUtc: string; durationSeconds: number; reason: string }>;
  };
  nextScheduledScanUtc: string | null;
  lastSuccessfulScanUtc: string | null;
  sourcesSummary: {
    totalConfigured: number;
    activeSources: number;
    errorSources: number;
  };
  totals: {
    totalDiscovered: number;
    totalFlagged: number;
    confirmedSystematicReviews: number;
    probableSystematicReviews: number;
    manualReviewRequired: number;
    otherEvidenceSynthesis: number;
    uncertainPublicationDates: number;
  };
  archiveTotals?: {
    totalDiscovered: number;
    totalFlagged: number;
    outsideWindowFlagged: number;
  };
  last7DaysTotals?: {
    totalArticles: number;
    totalFlagged: number;
    confirmed: number;
    probable: number;
    manualReview: number;
  };
  currentCycleTotals: {
    totalArticles: number;
    totalFlagged: number;
    confirmed: number;
    probable: number;
    manualReview: number;
    otherSynthesis: number;
    uncertainDates: number;
  };
  lastScanSummary: {
    cycleId: number;
    cycleKey: string;
    triggerType: string;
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
  } | null;
  aiConfigured: boolean;
  aiEnabled: boolean;
}

export interface ActivityLogItem {
  id: number;
  timestamp: string;
  severity: string;
  component: string;
  sourceSlug: string | null;
  articleId: number | null;
  eventType: string;
  message: string;
  details: Record<string, unknown>;
}

export interface HistoryResponse {
  cycles: Array<{
    id: number;
    cycleKey: string;
    startUtc: string;
    endUtc: string;
    status: string;
    scanCount: number;
    baselineCompleted: boolean;
    newArticlesCount: number;
    flaggedArticlesCount: number;
    downtimes: Array<{ fromUtc: string; toUtc: string; durationSeconds: number; reason: string }>;
    lastHeartbeatUtc: string | null;
  }>;
  scanRuns: Array<{
    id: number;
    cycleId: number | null;
    cycleKey: string | null;
    sourceId: number;
    sourceSlug: string;
    journalName: string;
    triggerType: string;
    startedAt: string;
    endedAt: string | null;
    status: string;
    articlesDiscovered: number;
    newArticlesCount: number;
    flaggedCount: number;
    errorMessage: string | null;
  }>;
  backups: Array<{ fileName: string; sizeBytes: number; createdAt: string }>;
}

export interface AnalyticsResponse {
  range: string;
  scope?: 'all' | 'in_window';
  groupBy?: 'publication_date' | 'observed_at';
  from: string;
  to: string;
  timezone: string;
  totalDays: number;
  daysWithData: number;
  totalStoredFlagged?: number;
  summary: {
    totalFlagged: number;
    confirmedSR: number;
    probableSR: number;
    manualReview: number;
    previousPeriodFlagged: number;
  };
  dailySeries: Array<{
    dateKey: string;
    shortLabel: string;
    persianLabel: string;
    totalFlagged: number;
    confirmedSR: number;
    probableSR: number;
    manualReview: number;
  }>;
  categoryDistribution: Array<{
    category: ReviewCategory;
    count: number;
  }>;
}

export interface SettingsResponse {
  pollIntervalMinutes: number;
  httpTimeoutMs: number;
  httpRetries: number;
  maxConcurrency: number;
  apiLookbackDays: number;
  cycleStartTimeTehran: string;
  aiClassificationEnabled: boolean;
  aiApiKeyConfigured: boolean;
  aiModel: string;
  detectionDictionary: Record<ReviewCategory, string[]>;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `خطای سرور (HTTP ${res.status})`);
  }
  return data as T;
}

export const apiClient = {
  getOverview: () => requestJson<OverviewResponse>('/api/overview'),
  getSources: () => requestJson<{ sources: SourceRecord[] }>('/api/sources'),
  createSource: (payload: {
    journalName: string;
    websiteUrl?: string;
    rssUrl?: string;
    issn?: string;
    pubmedQuery?: string;
    articleLinkSelector?: string;
    enabled?: boolean;
    pollingIntervalMinutes?: number | null;
  }) => requestJson<{ source: SourceRecord }>('/api/sources', { method: 'POST', body: JSON.stringify(payload) }),
  updateSource: (
    id: number,
    payload: {
      enabled?: boolean;
      journalName?: string;
      websiteUrl?: string;
      rssUrl?: string;
      issn?: string;
      pubmedQuery?: string;
      articleLinkSelector?: string;
      pollingIntervalMinutes?: number | null;
      configJson?: Record<string, unknown>;
    }
  ) => requestJson<{ source: SourceRecord }>(`/api/sources/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteSource: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/sources/${id}`, { method: 'DELETE' }),
  checkSourcesHealth: (payload: {
    sourceId?: number;
    mode?: HealthCheckConditionMode;
    onlyEnabled?: boolean;
    timeoutMs?: number;
  }) =>
    requestJson<{ ok: boolean; report: SourceHealthCheckReport }>('/api/sources/health-check', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  startMonitoring: () => requestJson<{ ok: boolean }>('/api/monitoring/start', { method: 'POST' }),
  stopMonitoring: () => requestJson<{ ok: boolean }>('/api/monitoring/stop', { method: 'POST' }),
  scanNow: () => requestJson<{ ok: boolean; summary: OverviewResponse['lastScanSummary'] }>('/api/monitoring/scan-now', { method: 'POST' }),
  scanLast7Days: (days = 7) =>
    requestJson<{
      ok: boolean;
      summary: OverviewResponse['lastScanSummary'] & {
        days: number;
        recentDaysTotalArticles: number;
        recentDaysTotalFlagged: number;
        recentDaysConfirmed: number;
        recentDaysProbable: number;
        recentDaysManualReview: number;
      };
    }>('/api/monitoring/scan-last-7-days', {
      method: 'POST',
      body: JSON.stringify({ days }),
    }),
  extractByDate: (date: string) =>
    requestJson<{
      ok: boolean;
      summary: OverviewResponse['lastScanSummary'] & {
        targetDate: string;
        totalArticlesOnDate: number;
        eligibleFlaggedCount: number;
        confirmedCount: number;
        probableCount: number;
        manualReviewCount: number;
      };
    }>('/api/monitoring/extract-by-date', {
      method: 'POST',
      body: JSON.stringify({ date }),
    }),
  extractByRange: (fromDate: string, toDate: string) =>
    requestJson<{
      ok: boolean;
      summary: OverviewResponse['lastScanSummary'] & {
        fromDate: string;
        toDate: string;
        totalArticlesInRange: number;
        eligibleFlaggedCount: number;
        confirmedCount: number;
        probableCount: number;
        manualReviewCount: number;
      };
    }>('/api/monitoring/extract-by-range', {
      method: 'POST',
      body: JSON.stringify({ fromDate, toDate }),
    }),
  getArticles: (params: Record<string, string>) => {
    const qs = new URLSearchParams(params).toString();
    return requestJson<{ articles: ArticleSummaryDTO[]; total: number }>(`/api/articles${qs ? `?${qs}` : ''}`);
  },
  deleteArticles: (ids: number[]) =>
    requestJson<{ ok: boolean; deletedCount: number }>('/api/articles', {
      method: 'DELETE',
      body: JSON.stringify({ ids }),
    }),
  deleteAllArticles: () =>
    requestJson<{ ok: boolean; deletedCount: number }>('/api/articles', {
      method: 'DELETE',
      body: JSON.stringify({ deleteAll: true }),
    }),
  getAnalytics: (params: {
    range: '7d' | '30d' | '90d' | 'custom';
    from?: string;
    to?: string;
    scope?: 'all' | 'in_window';
    groupBy?: 'publication_date' | 'observed_at';
  }) => {
    const query: Record<string, string> = { range: params.range };
    if (params.from) query.from = params.from;
    if (params.to) query.to = params.to;
    if (params.scope) query.scope = params.scope;
    if (params.groupBy) query.groupBy = params.groupBy;
    const qs = new URLSearchParams(query).toString();
    return requestJson<AnalyticsResponse>(`/api/analytics?${qs}`);
  },
  getArticleDetail: (id: number) => requestJson<{ article: ArticleDetailDTO }>(`/api/articles/${id}`),
  overrideArticleClassification: (
    id: number,
    payload: {
      systematicReviewStatus: SystematicReviewStatus;
      detectedCategories: ReviewCategory[];
      note?: string;
    }
  ) =>
    requestJson<{ ok: boolean }>(`/api/articles/${id}/classification`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getActivityLog: (type: 'ALL' | 'DISCOVERIES' = 'ALL') =>
    requestJson<{ logs: ActivityLogItem[] }>(`/api/activity-log?type=${type}&limit=60`),
  getHistory: () => requestJson<HistoryResponse>('/api/history'),
  createBackup: () =>
    requestJson<{ ok: boolean; backups: HistoryResponse['backups'] }>('/api/backups/create', { method: 'POST' }),
  getSettings: () => requestJson<SettingsResponse>('/api/settings'),
  updateSettings: (payload: Partial<SettingsResponse>) =>
    requestJson<{ ok: boolean; settings: SettingsResponse }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
};
