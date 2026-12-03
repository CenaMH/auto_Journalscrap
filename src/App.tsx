import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArticleDetailDTO,
  ArticleSummaryDTO,
  ReviewCategory,
  SourceRecord,
  SystematicReviewStatus,
} from '../shared/types';
import {
  ActivityLogItem,
  AnalyticsResponse,
  HistoryResponse,
  OverviewResponse,
  SettingsResponse,
  apiClient,
} from './api/client';
import { HealthCheckConditionMode } from '../shared/types';
import { DateTime } from 'luxon';
import { TEHRAN_ZONE, formatScheduleTehran, getTehranClockSnapshot } from './utils/time';
import { DualClockHeader } from './components/DualClockHeader';
import { OverviewPanel } from './components/OverviewPanel';
import { ArticleFiltersState, ArticlesTablePanel } from './components/ArticlesTablePanel';
import { AnalyticsPanel } from './components/AnalyticsPanel';
import { SourcesPanel } from './components/SourcesPanel';
import { ArticleDetailModal } from './components/ArticleDetailModal';
import { SettingsPanel } from './components/SettingsPanel';
import {
  BarChart3,
  BookOpen,
  FileText,
  LayoutDashboard,
  Menu,
  Settings,
  X,
} from 'lucide-react';

type ActiveTab = 'dashboard' | 'articles' | 'analytics' | 'sources' | 'settings';

const DEFAULT_FILTERS: ArticleFiltersState = {
  q: '',
  flaggedOnly: true,
  category: '',
  srStatus: '',
  journal: '',
  windowScope: 'active_window',
  targetDate: '',
  rangeFrom: '',
  rangeTo: '',
  uncertainDatesOnly: false,
  dateFrom: '',
  dateTo: '',
  sortBy: 'publication_date',
  sortDir: 'desc',
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Live clock tick (updates DualClockHeader & relative times without page reload)
  const [now, setNow] = useState<Date>(() => new Date());

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [dashboardArticles, setDashboardArticles] = useState<ArticleSummaryDTO[]>([]);
  const [dashboardArticlesLoading, setDashboardArticlesLoading] = useState(false);

  const [articles, setArticles] = useState<ArticleSummaryDTO[]>([]);
  const [articlesLoading, setArticlesLoading] = useState(false);
  const [filters, setFilters] = useState<ArticleFiltersState>(DEFAULT_FILTERS);

  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsRange, setAnalyticsRange] = useState<'7d' | '30d' | '90d' | 'custom'>('30d');
  const [analyticsFrom, setAnalyticsFrom] = useState('');
  const [analyticsTo, setAnalyticsTo] = useState('');
  const [analyticsScope, setAnalyticsScope] = useState<'all' | 'in_window'>('all');
  const [analyticsGroupBy, setAnalyticsGroupBy] = useState<'publication_date' | 'observed_at'>('publication_date');

  const [history, setHistory] = useState<HistoryResponse | null>(null);
  const [systemLogs, setSystemLogs] = useState<ActivityLogItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [settings, setSettings] = useState<SettingsResponse | null>(null);

  const [scanning, setScanning] = useState(false);
  const [scanningLast7Days, setScanningLast7Days] = useState(false);
  const [extractingDate, setExtractingDate] = useState(false);
  const [extractingRange, setExtractingRange] = useState(false);
  const [deletingArticles, setDeletingArticles] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerInfo, setBannerInfo] = useState<string | null>(null);

  const [selectedArticleId, setSelectedArticleId] = useState<number | null>(null);
  const [articleDetail, setArticleDetail] = useState<ArticleDetailDTO | null>(null);
  const [articleDetailLoading, setArticleDetailLoading] = useState(false);

  // Update live clock every 15 seconds so both clocks and "Published/Detected X ago" stay fresh
  useEffect(() => {
    const clockTimer = setInterval(() => {
      setNow(new Date());
    }, 15000);
    return () => clearInterval(clockTimer);
  }, []);

  const clock = useMemo(() => getTehranClockSnapshot(now), [now]);

  const fetchCoreState = useCallback(async () => {
    try {
      const [ov, src, flagged] = await Promise.all([
        apiClient.getOverview(),
        apiClient.getSources(),
        apiClient.getArticles({
          flaggedOnly: 'true',
          windowScope: 'active_window',
          sortBy: 'publication_date',
          sortDir: 'desc',
        }),
      ]);
      setOverview(ov);
      setSources(src.sources);
      setDashboardArticles(flagged.articles);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در برقراری ارتباط با سرور پایش');
    }
  }, []);

  const fetchArticles = useCallback(async (f: ArticleFiltersState) => {
    setArticlesLoading(true);
    try {
      const params: Record<string, string> = {
        flaggedOnly: String(f.flaggedOnly),
        windowScope: f.windowScope,
        sortBy: f.sortBy,
        sortDir: f.sortDir,
      };
      if (f.q.trim()) params.q = f.q.trim();
      if (f.category) params.category = f.category;
      if (f.srStatus) params.srStatus = f.srStatus;
      if (f.journal) params.journal = f.journal;
      if (f.windowScope === 'specific_date' && f.targetDate) {
        params.targetDate = f.targetDate;
      }
      if (f.windowScope === 'date_range') {
        if (f.rangeFrom) params.rangeFrom = f.rangeFrom;
        if (f.rangeTo) params.rangeTo = f.rangeTo;
      }
      if (f.uncertainDatesOnly) params.uncertainDatesOnly = 'true';
      if (f.dateFrom) params.dateFrom = f.dateFrom;
      if (f.dateTo) params.dateTo = f.dateTo;

      const res = await apiClient.getArticles(params);
      setArticles(res.articles);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در بارگذاری مقالات');
    } finally {
      setArticlesLoading(false);
    }
  }, []);

  const fetchAnalytics = useCallback(
    async (
      range: '7d' | '30d' | '90d' | 'custom',
      from?: string,
      to?: string,
      scope: 'all' | 'in_window' = analyticsScope,
      groupBy: 'publication_date' | 'observed_at' = analyticsGroupBy
    ) => {
      setAnalyticsLoading(true);
      try {
        const res = await apiClient.getAnalytics({ range, from, to, scope, groupBy });
        setAnalytics(res);
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : 'خطا در بارگذاری آمار و نمودارها');
      } finally {
        setAnalyticsLoading(false);
      }
    },
    [analyticsScope, analyticsGroupBy]
  );

  const fetchHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const [hist, logs] = await Promise.all([
        apiClient.getHistory(),
        apiClient.getActivityLog('ALL'),
      ]);
      setHistory(hist);
      setSystemLogs(logs.logs);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در بارگذاری تاریخچه پایش');
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const fetchSettings = useCallback(async () => {
    try {
      const res = await apiClient.getSettings();
      setSettings(res);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در بارگذاری تنظیمات');
    }
  }, []);

  // Initial load + 20s background refresh
  useEffect(() => {
    setDashboardArticlesLoading(true);
    void fetchCoreState().finally(() => setDashboardArticlesLoading(false));
    const timer = setInterval(() => {
      void fetchCoreState();
    }, 20000);
    return () => clearInterval(timer);
  }, [fetchCoreState]);

  useEffect(() => {
    if (activeTab === 'articles') {
      void fetchArticles(filters);
    } else if (activeTab === 'analytics') {
      void fetchAnalytics(analyticsRange, analyticsFrom, analyticsTo, analyticsScope, analyticsGroupBy);
    } else if (activeTab === 'settings' || (activeTab === 'sources' && !settings)) {
      void fetchSettings();
    }
  }, [
    activeTab,
    filters,
    analyticsRange,
    analyticsFrom,
    analyticsTo,
    analyticsScope,
    analyticsGroupBy,
    settings,
    fetchArticles,
    fetchAnalytics,
    fetchSettings,
  ]);

  const handleOpenArticle = async (articleId: number) => {
    setSelectedArticleId(articleId);
    setArticleDetailLoading(true);
    setArticleDetail(null);
    try {
      const res = await apiClient.getArticleDetail(articleId);
      setArticleDetail(res.article);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در بارگذاری جزئیات مقاله');
      setSelectedArticleId(null);
    } finally {
      setArticleDetailLoading(false);
    }
  };

  const handleStartMonitoring = async () => {
    setBannerError(null);
    try {
      await apiClient.startMonitoring();
      setBannerInfo('پایش خودکار مجلات علمی فعال شد.');
      await fetchCoreState();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در شروع پایش');
    }
  };

  const handleStopMonitoring = async () => {
    setBannerError(null);
    try {
      await apiClient.stopMonitoring();
      setBannerInfo('پایش خودکار متوقف شد.');
      await fetchCoreState();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در توقف پایش');
    }
  };

  const handleScanNow = async () => {
    setScanning(true);
    setBannerError(null);
    setBannerInfo('بررسی مجلات علمی برای یافتن مقالات جدید آغاز شد...');
    try {
      const res = await apiClient.scanNow();
      const s = res.summary;
      if (s) {
        setBannerInfo(
          `بررسی کامل شد: ${s.sourcesSucceeded} منبع بررسی گردید (${s.newArticlesInScan} مقاله جدید و ${s.newFlaggedInScan} مقاله Flagged جدید).`
        );
      }
      await fetchCoreState();
      if (activeTab === 'articles') await fetchArticles(filters);
      if (activeTab === 'analytics') await fetchAnalytics(analyticsRange, analyticsFrom, analyticsTo);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در بررسی مقالات جدید');
    } finally {
      setScanning(false);
    }
  };

  const handleScanLast7Days = async (switchToTab = false) => {
    setScanningLast7Days(true);
    setBannerError(null);
    setBannerInfo('بررسی عمیق مقالات ۷ روز اخیر در تمامی مجلات فعال آغاز شد...');
    const nextFilters: ArticleFiltersState = {
      ...DEFAULT_FILTERS,
      windowScope: 'last_7_days',
    };
    if (switchToTab) {
      setFilters(nextFilters);
      setActiveTab('articles');
    }
    try {
      const res = await apiClient.scanLast7Days(7);
      const s = res.summary;
      if (s) {
        setBannerInfo(
          `بررسی ۷ روز اخیر کامل شد (${s.sourcesSucceeded} منبع): در مجموع ${s.recentDaysTotalFlagged} مقاله Flagged در ۷ روز گذشته شناسایی شد (${s.recentDaysConfirmed} Confirmed، ${s.recentDaysProbable} Probable، ${s.recentDaysManualReview} Manual Review).`
        );
      }
      await fetchCoreState();
      await fetchArticles(switchToTab ? nextFilters : { ...filters, windowScope: 'last_7_days' });
      if (!switchToTab && filters.windowScope !== 'last_7_days') {
        setFilters((prev) => ({ ...prev, windowScope: 'last_7_days' }));
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در بررسی مقالات ۷ روز اخیر');
    } finally {
      setScanningLast7Days(false);
    }
  };

  const handleExtractByDate = async (date: string) => {
    if (!date) return;
    setExtractingDate(true);
    setBannerError(null);
    setBannerInfo(`استخراج و بررسی مقالات واجد شرایط برای تاریخ ${date} در تمامی مجلات آغاز شد...`);
    const nextFilters: ArticleFiltersState = {
      ...filters,
      windowScope: 'specific_date',
      targetDate: date,
      flaggedOnly: true,
    };
    setFilters(nextFilters);
    try {
      const res = await apiClient.extractByDate(date);
      const s = res.summary;
      if (s) {
        setBannerInfo(
          `استخراج تاریخ ${s.targetDate} کامل شد (${s.sourcesSucceeded} منبع بررسی شد): ${s.eligibleFlaggedCount} مقاله واجد شرایط از مجموع ${s.totalArticlesOnDate} مقاله یافت شد (${s.confirmedCount} Confirmed، ${s.probableCount} Probable، ${s.manualReviewCount} Manual Review).`
        );
      }
      await Promise.all([fetchCoreState(), fetchArticles(nextFilters)]);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در استخراج مقالات تاریخ انتخاب‌شده');
    } finally {
      setExtractingDate(false);
    }
  };

  const handleExtractByRange = async (fromDate: string, toDate: string) => {
    if (!fromDate || !toDate) return;
    setExtractingRange(true);
    setBannerError(null);
    setBannerInfo(`جستجو و استخراج مقالات واجد شرایط در بازه ${fromDate} تا ${toDate} آغاز شد...`);
    const nextFilters: ArticleFiltersState = {
      ...filters,
      windowScope: 'date_range',
      rangeFrom: fromDate,
      rangeTo: toDate,
      flaggedOnly: true,
    };
    setFilters(nextFilters);
    try {
      const res = await apiClient.extractByRange(fromDate, toDate);
      const s = res.summary;
      if (s) {
        setBannerInfo(
          `استخراج بازه ${s.fromDate} تا ${s.toDate} کامل شد (${s.sourcesSucceeded} منبع بررسی شد): ${s.eligibleFlaggedCount} مقاله واجد شرایط از مجموع ${s.totalArticlesInRange} مقاله یافت شد (${s.confirmedCount} Confirmed، ${s.probableCount} Probable، ${s.manualReviewCount} Manual Review).`
        );
      }
      await Promise.all([fetchCoreState(), fetchArticles(nextFilters)]);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در استخراج مقالات بازه انتخاب‌شده');
    } finally {
      setExtractingRange(false);
    }
  };

  const handleDeleteSelectedArticles = async (ids: number[]) => {
    if (ids.length === 0) return;
    setDeletingArticles(true);
    setBannerError(null);
    try {
      const res = await apiClient.deleteArticles(ids);
      setBannerInfo(`${res.deletedCount} مقاله انتخاب‌شده با موفقیت حذف شد.`);
      await Promise.all([fetchCoreState(), fetchArticles(filters)]);
      if (activeTab === 'analytics') {
        await fetchAnalytics(analyticsRange, analyticsFrom, analyticsTo);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در حذف مقالات انتخاب‌شده');
    } finally {
      setDeletingArticles(false);
    }
  };

  const handleDeleteAllArticles = async () => {
    setDeletingArticles(true);
    setBannerError(null);
    try {
      const res = await apiClient.deleteAllArticles();
      setBannerInfo(`تمامی مقالات ذخیره‌شده (${res.deletedCount} مقاله) با موفقیت پاک‌سازی شدند.`);
      await Promise.all([fetchCoreState(), fetchArticles(filters)]);
      if (activeTab === 'analytics') {
        await fetchAnalytics(analyticsRange, analyticsFrom, analyticsTo);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در پاک‌سازی مقالات');
    } finally {
      setDeletingArticles(false);
    }
  };

  const handleToggleSource = async (source: SourceRecord) => {
    setBannerError(null);
    try {
      await apiClient.updateSource(source.id, { enabled: !source.enabled });
      await fetchCoreState();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در تغییر وضعیت منبع');
    }
  };

  const handleSaveManualOverride = async (payload: {
    systematicReviewStatus: SystematicReviewStatus;
    detectedCategories: ReviewCategory[];
    note: string;
  }) => {
    if (!selectedArticleId) return;
    await apiClient.overrideArticleClassification(selectedArticleId, payload);
    const [detailRes] = await Promise.all([
      apiClient.getArticleDetail(selectedArticleId),
      fetchCoreState(),
      activeTab === 'articles' ? fetchArticles(filters) : Promise.resolve(),
      activeTab === 'analytics'
        ? fetchAnalytics(analyticsRange, analyticsFrom, analyticsTo)
        : Promise.resolve(),
    ]);
    setArticleDetail(detailRes.article);
  };

  const handleCreateBackup = async () => {
    setCreatingBackup(true);
    setBannerError(null);
    try {
      const res = await apiClient.createBackup();
      setHistory((prev) => (prev ? { ...prev, backups: res.backups } : prev));
      setBannerInfo('نسخه پشتیبان پایگاه داده SQLite با موفقیت ذخیره شد.');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'خطا در ایجاد نسخه پشتیبان');
    } finally {
      setCreatingBackup(false);
    }
  };

  const navItems: Array<{ id: ActiveTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'dashboard', label: 'داشبورد', icon: LayoutDashboard },
    { id: 'articles', label: 'مقالات', icon: FileText },
    { id: 'analytics', label: 'آمار و نمودارها', icon: BarChart3 },
    { id: 'sources', label: 'منابع پایش', icon: BookOpen },
    { id: 'settings', label: 'تنظیمات', icon: Settings },
  ];

  const tabTitles: Record<ActiveTab, string> = {
    dashboard: 'داشبورد پایش پژوهش',
    articles: 'مقالات شناسایی‌شده',
    analytics: 'آمار و نمودارها',
    sources: 'منابع پایش',
    settings: 'تنظیمات',
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop RTL Sidebar (5 Clean Navigation Items) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:shrink-0 bg-white border-l border-slate-200 min-h-screen">
        <div className="px-5 py-5 border-b border-slate-100">
          <div className="text-base font-bold text-slate-900 leading-snug">
            پایش مقالات علمی
          </div>
          <div className="text-[11px] text-slate-500 mt-1 ltr-text text-right">
            Systematic Review Monitor
          </div>
        </div>

        <nav aria-label="ناوبری اصلی" className="p-3 space-y-1 flex-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-teal-50 text-teal-900 font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
          <div className="font-medium text-slate-700">بازه پایش روزانه</div>
          <div className="text-right">
            <span className="font-mono ltr-text inline-block">
              {overview?.windowInfo
                ? `${formatScheduleTehran(overview.windowInfo).iranStartTime} → ${formatScheduleTehran(overview.windowInfo).iranEndTime}`
                : '18:30 → 18:29'}
            </span>{' '}
            <span>(ایران)</span>
          </div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-64 bg-white h-full p-4 space-y-4 border-l border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <span className="font-bold text-slate-900">پایش مقالات علمی</span>
              <button
                type="button"
                aria-label="بستن منو"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav aria-label="ناوبری موبایل" className="space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm rounded-lg cursor-pointer ${
                      active
                        ? 'bg-teal-50 text-teal-900 font-semibold'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Responsive Top Header with Live Dual Timezone Clocks */}
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              aria-label="باز کردن منوی ناوبری"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <h1 className="text-base sm:text-lg font-bold text-slate-900">
              {tabTitles[activeTab]}
            </h1>
          </div>

          <div className="w-full sm:w-auto flex justify-end shrink-0">
            <DualClockHeader clock={clock} />
          </div>
        </header>

        {/* Subtle Feedback Banners */}
        {(bannerError || bannerInfo) && (
          <div className="px-4 sm:px-6 lg:px-8 pt-4 max-w-[1280px] w-full mx-auto space-y-2">
            {bannerError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg"
              >
                <span>{bannerError}</span>
                <button
                  type="button"
                  aria-label="بستن خطا"
                  onClick={() => setBannerError(null)}
                  className="text-rose-700 hover:text-rose-900 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            {bannerInfo && (
              <div
                role="status"
                className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs text-teal-900 bg-teal-50 border border-teal-200 rounded-lg"
              >
                <span>{bannerInfo}</span>
                <button
                  type="button"
                  aria-label="بستن پیام"
                  onClick={() => setBannerInfo(null)}
                  className="text-teal-700 hover:text-teal-900 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Active View Content */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1280px] w-full mx-auto">
          {activeTab === 'dashboard' && overview && (
            <OverviewPanel
              overview={overview}
              recentFlaggedArticles={dashboardArticles}
              articlesLoading={dashboardArticlesLoading}
              now={now}
              scanning={scanning || scanningLast7Days}
              scanningLast7Days={scanningLast7Days}
              onStartMonitoring={handleStartMonitoring}
              onStopMonitoring={handleStopMonitoring}
              onScanNow={handleScanNow}
              onScanLast7Days={() => handleScanLast7Days(true)}
              onOpenArticle={handleOpenArticle}
              onNavigateArticles={(preset) => {
                const nextScope = preset?.windowScope ?? 'active_window';
                const nowTehran = DateTime.fromJSDate(now, { zone: 'utc' }).setZone(TEHRAN_ZONE);
                const todayTehran = nowTehran.toFormat('yyyy-MM-dd');
                const sevenDaysAgoTehran = nowTehran.minus({ days: 7 }).toFormat('yyyy-MM-dd');
                setFilters({
                  ...DEFAULT_FILTERS,
                  srStatus: preset?.srStatus ?? '',
                  windowScope: nextScope,
                  targetDate: nextScope === 'specific_date' ? todayTehran : '',
                  rangeFrom: nextScope === 'date_range' ? sevenDaysAgoTehran : '',
                  rangeTo: nextScope === 'date_range' ? todayTehran : '',
                });
                setActiveTab('articles');
              }}
            />
          )}

          {activeTab === 'dashboard' && !overview && (
            <div className="bg-white border border-slate-200 rounded-xl p-8 space-y-4">
              <div className="h-6 w-48 bg-slate-100 rounded animate-pulse" />
              <div className="h-24 bg-slate-100 rounded animate-pulse" />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-24 bg-slate-100 rounded-xl animate-pulse" />
                ))}
              </div>
            </div>
          )}

          {activeTab === 'articles' && (
            <ArticlesTablePanel
              articles={articles}
              totalStoredCount={overview?.archiveTotals?.totalDiscovered ?? articles.length}
              loading={articlesLoading}
              sources={sources}
              filters={filters}
              tehranRangeCompact={
                overview?.windowInfo
                  ? formatScheduleTehran(overview.windowInfo).iranRangeCompact
                  : undefined
              }
              now={now}
              scanningLast7Days={scanningLast7Days}
              extractingDate={extractingDate}
              extractingRange={extractingRange}
              deletingArticles={deletingArticles}
              onChangeFilters={(partial) => setFilters((prev) => ({ ...prev, ...partial }))}
              onResetFilters={() => setFilters(DEFAULT_FILTERS)}
              onOpenArticle={handleOpenArticle}
              onScanNow={handleScanNow}
              onScanLast7Days={() => handleScanLast7Days(false)}
              onExtractByDate={handleExtractByDate}
              onExtractByRange={handleExtractByRange}
              onDeleteSelected={handleDeleteSelectedArticles}
              onDeleteAll={handleDeleteAllArticles}
            />
          )}

          {activeTab === 'analytics' && (
            <AnalyticsPanel
              analytics={analytics}
              loading={analyticsLoading}
              range={analyticsRange}
              customFrom={analyticsFrom}
              customTo={analyticsTo}
              scope={analyticsScope}
              groupBy={analyticsGroupBy}
              onChangeRange={(nextRange, from, to) => {
                setAnalyticsRange(nextRange);
                if (from !== undefined) setAnalyticsFrom(from);
                if (to !== undefined) setAnalyticsTo(to);
              }}
              onChangeScope={setAnalyticsScope}
              onChangeGroupBy={setAnalyticsGroupBy}
            />
          )}

          {activeTab === 'sources' && (
            <SourcesPanel
              sources={sources}
              now={now}
              pollIntervalMinutes={settings?.pollIntervalMinutes ?? 5}
              onToggleSource={handleToggleSource}
              onCreateSource={async (payload) => {
                await apiClient.createSource(payload);
                setBannerInfo(`منبع جدید «${payload.journalName}» با موفقیت افزوده شد.`);
                await fetchCoreState();
              }}
              onUpdateSource={async (id, payload) => {
                await apiClient.updateSource(id, payload);
                setBannerInfo('تنظیمات منبع با موفقیت به‌روزرسانی شد.');
                await fetchCoreState();
              }}
              onDeleteSource={async (id, journalName) => {
                await apiClient.deleteSource(id);
                setBannerInfo(`منبع «${journalName}» حذف شد.`);
                await fetchCoreState();
              }}
              onCheckSourcesHealth={async (payload: {
                sourceId?: number;
                mode: HealthCheckConditionMode;
                onlyEnabled?: boolean;
                timeoutMs?: number;
              }) => {
                const res = await apiClient.checkSourcesHealth(payload);
                await fetchCoreState();
                return res.report;
              }}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsPanel
              settings={settings}
              history={history}
              systemLogs={systemLogs}
              historyLoading={historyLoading}
              creatingBackup={creatingBackup}
              onCreateBackup={handleCreateBackup}
              onEnsureHistoryLoaded={() => {
                if (!history && !historyLoading) {
                  void fetchHistory();
                }
              }}
              onSaveSettings={async (payload) => {
                const res = await apiClient.updateSettings(payload);
                setSettings(res.settings);
                await fetchCoreState();
                await Promise.all([
                  fetchArticles(filters),
                  fetchAnalytics(analyticsRange, analyticsFrom, analyticsTo, analyticsScope, analyticsGroupBy),
                ]);
              }}
            />
          )}
        </main>
      </div>

      {/* Article Detail Slide-Over Modal */}
      {(selectedArticleId !== null || articleDetailLoading) && (
        <ArticleDetailModal
          article={articleDetail}
          loading={articleDetailLoading}
          now={now}
          onClose={() => {
            setSelectedArticleId(null);
            setArticleDetail(null);
          }}
          onSaveOverride={handleSaveManualOverride}
        />
      )}
    </div>
  );
}
