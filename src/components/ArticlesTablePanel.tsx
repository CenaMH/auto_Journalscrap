import React, { useEffect, useMemo, useState } from 'react';
import {
  ArticleSummaryDTO,
  ReviewCategory,
  SourceRecord,
  SystematicReviewStatus,
} from '../../shared/types';
import {
  CATEGORY_LABELS,
  SR_STATUS_LABELS,
} from '../../shared/terminology';
import { DateTime } from 'luxon';
import {
  TEHRAN_ZONE,
  buildArticlesCsv,
  computeTimeSincePublication,
  formatUtcToTehranFriendly,
  getEffectivePublicationDate,
} from '../utils/time';
import {
  getSrStatusDotClass,
  getSrStatusTextClass,
  isSafeExternalUrl,
} from '../utils/formatters';
import { DailyArticlesSection } from './DailyArticlesSection';
import { ArticleWindowScope } from '../api/client';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  CalendarSearch,
  CheckCircle2,
  Download,
  ExternalLink,
  LayoutList,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Table2,
  Trash2,
} from 'lucide-react';

export interface ArticleFiltersState {
  q: string;
  flaggedOnly: boolean;
  category: string;
  srStatus: string;
  journal: string;
  windowScope: ArticleWindowScope;
  targetDate: string;
  rangeFrom: string;
  rangeTo: string;
  uncertainDatesOnly: boolean;
  dateFrom: string;
  dateTo: string;
  sortBy: string;
  sortDir: 'asc' | 'desc';
}

interface ArticlesTablePanelProps {
  articles: ArticleSummaryDTO[];
  totalStoredCount: number;
  loading: boolean;
  sources: SourceRecord[];
  filters: ArticleFiltersState;
  tehranRangeCompact?: string;
  now: Date;
  scanningLast7Days: boolean;
  extractingDate: boolean;
  extractingRange: boolean;
  deletingArticles: boolean;
  onChangeFilters: (partial: Partial<ArticleFiltersState>) => void;
  onResetFilters: () => void;
  onOpenArticle: (id: number) => void;
  onScanNow: () => void;
  onScanLast7Days: () => void;
  onExtractByDate: (date: string) => void;
  onExtractByRange: (fromDate: string, toDate: string) => void;
  onDeleteSelected: (ids: number[]) => Promise<void>;
  onDeleteAll: () => Promise<void>;
}

function getTodayIsoTehran(): string {
  return DateTime.utc().setZone(TEHRAN_ZONE).toFormat('yyyy-MM-dd');
}

function getDaysAgoIsoTehran(days: number): string {
  return DateTime.utc().setZone(TEHRAN_ZONE).minus({ days }).toFormat('yyyy-MM-dd');
}

export const ArticlesTablePanel: React.FC<ArticlesTablePanelProps> = ({
  articles,
  totalStoredCount,
  loading,
  sources,
  filters,
  tehranRangeCompact,
  now,
  scanningLast7Days,
  extractingDate,
  extractingRange,
  deletingArticles,
  onChangeFilters,
  onResetFilters,
  onOpenArticle,
  onScanLast7Days,
  onExtractByDate,
  onExtractByRange,
  onDeleteSelected,
  onDeleteAll,
}) => {
  const [viewMode, setViewMode] = useState<'daily' | 'table'>('daily');
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [confirmMode, setConfirmMode] = useState<'none' | 'selected' | 'all'>('none');
  const [pickerDate, setPickerDate] = useState<string>(
    () => filters.targetDate || getTodayIsoTehran()
  );
  const [pickerFrom, setPickerFrom] = useState<string>(
    () => filters.rangeFrom || getDaysAgoIsoTehran(7)
  );
  const [pickerTo, setPickerTo] = useState<string>(
    () => filters.rangeTo || getTodayIsoTehran()
  );

  // Keep date pickers synced when parent filters update
  useEffect(() => {
    if (filters.targetDate && filters.targetDate !== pickerDate) {
      setPickerDate(filters.targetDate);
    }
    if (filters.rangeFrom && filters.rangeFrom !== pickerFrom) {
      setPickerFrom(filters.rangeFrom);
    }
    if (filters.rangeTo && filters.rangeTo !== pickerTo) {
      setPickerTo(filters.rangeTo);
    }
  }, [filters.targetDate, filters.rangeFrom, filters.rangeTo, pickerDate, pickerFrom, pickerTo]);

  // Prune selections for articles that are no longer visible (e.g. after delete or filter change)
  useEffect(() => {
    const visibleSet = new Set(articles.map((a) => a.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (visibleSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    setConfirmMode('none');
  }, [articles]);

  const allVisibleSelected = useMemo(
    () => articles.length > 0 && articles.every((a) => selectedIds.has(a.id)),
    [articles, selectedIds]
  );

  const toggleSelectOne = (id: number) => {
    setConfirmMode('none');
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setConfirmMode('none');
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(articles.map((a) => a.id)));
    }
  };

  const handleConfirmDeleteSelected = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    await onDeleteSelected(ids);
    setSelectedIds(new Set());
    setConfirmMode('none');
  };

  const handleConfirmDeleteAll = async () => {
    await onDeleteAll();
    setSelectedIds(new Set());
    setConfirmMode('none');
  };

  const handleDownloadCsv = () => {
    if (articles.length === 0) return;
    const csvContent = buildArticlesCsv(articles);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const suffix =
      filters.windowScope === 'specific_date' && (filters.targetDate || pickerDate)
        ? filters.targetDate || pickerDate
        : filters.windowScope === 'date_range' && (filters.rangeFrom || pickerFrom) && (filters.rangeTo || pickerTo)
          ? `${filters.rangeFrom || pickerFrom}_to_${filters.rangeTo || pickerTo}`
          : getTodayIsoTehran();
    link.href = url;
    link.download = `eligible-articles-${suffix}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const hasActiveFilters = Boolean(
    filters.q ||
      filters.category ||
      filters.srStatus ||
      filters.journal ||
      !filters.flaggedOnly ||
      filters.windowScope !== 'active_window' ||
      filters.uncertainDatesOnly ||
      filters.dateFrom ||
      filters.dateTo ||
      filters.sortBy !== 'publication_date' ||
      filters.sortDir !== 'desc'
  );

  const isDateSort =
    filters.sortBy === 'publication_date' ||
    filters.sortBy === 'publisher_pub_date' ||
    filters.sortBy === 'first_observed_at';

  return (
    <div className="space-y-5">
      {/* Clean Filter, Sort & View Mode Toolbar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          {/* Primary Search */}
          <div className="relative flex-1 max-w-xl">
            <Search
              className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={filters.q}
              onChange={(e) => onChangeFilters({ q: e.target.value })}
              placeholder="جستجو در عنوان، مجله، DOI یا Abstract..."
              aria-label="جستجوی مقالات"
              className="w-full pr-9 pl-3 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600 transition-colors"
            />
          </div>

          {/* View Mode Toggle + More Filters */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div
              className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200/80"
              role="group"
              aria-label="نوع نمایش مقالات"
            >
              <button
                type="button"
                onClick={() => setViewMode('daily')}
                aria-pressed={viewMode === 'daily'}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  viewMode === 'daily'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutList className="w-3.5 h-3.5" aria-hidden="true" />
                <span>نمای روزانه</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-pressed={viewMode === 'table'}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  viewMode === 'table'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>نمای جدول</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowMoreFilters((v) => !v)}
              aria-expanded={showMoreFilters}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                showMoreFilters
                  ? 'bg-teal-50 text-teal-900 border-teal-200'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>فیلترهای بیشتر</span>
            </button>
          </div>
        </div>

        {/* Scope Switcher: Active 23h 59m Window | Last 7 Days | Specific Date | All Monitored | Full Archive */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-1">
          <div
            className="inline-flex flex-wrap bg-slate-100 p-1 rounded-lg border border-slate-200/80"
            role="group"
            aria-label="بازه زمانی مقالات"
          >
            <button
              type="button"
              onClick={() => onChangeFilters({ windowScope: 'active_window' })}
              aria-pressed={filters.windowScope === 'active_window'}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                filters.windowScope === 'active_window'
                  ? 'bg-white text-teal-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              بازه جاری <span dir="ltr" className="ltr-text inline-block">(23h 59m)</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeFilters({ windowScope: 'last_7_days' })}
              aria-pressed={filters.windowScope === 'last_7_days'}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                filters.windowScope === 'last_7_days'
                  ? 'bg-white text-teal-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ۷ روز اخیر
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeFilters({
                  windowScope: 'specific_date',
                  targetDate: filters.targetDate || pickerDate,
                })
              }
              aria-pressed={filters.windowScope === 'specific_date'}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                filters.windowScope === 'specific_date'
                  ? 'bg-white text-teal-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              تاریخ مشخص
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeFilters({
                  windowScope: 'date_range',
                  rangeFrom: filters.rangeFrom || pickerFrom,
                  rangeTo: filters.rangeTo || pickerTo,
                })
              }
              aria-pressed={filters.windowScope === 'date_range'}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                filters.windowScope === 'date_range'
                  ? 'bg-white text-teal-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              بازه تاریخی
            </button>
            <button
              type="button"
              onClick={() => onChangeFilters({ windowScope: 'all_in_window' })}
              aria-pressed={filters.windowScope === 'all_in_window'}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                filters.windowScope === 'all_in_window'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              همه روزهای پایش‌شده
            </button>
            <button
              type="button"
              onClick={() => onChangeFilters({ windowScope: 'all' })}
              aria-pressed={filters.windowScope === 'all'}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                filters.windowScope === 'all'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              آرشیو کامل
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {filters.windowScope === 'last_7_days' && (
              <button
                type="button"
                onClick={onScanLast7Days}
                disabled={scanningLast7Days}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${scanningLast7Days ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{scanningLast7Days ? 'در حال بررسی ۷ روز اخیر...' : 'بررسی مجدد ۷ روز اخیر'}</span>
              </button>
            )}
            <span className="text-[11px] text-slate-500">
              {filters.windowScope === 'active_window' ? (
                <>
                  فقط مقالات منتشرشده در بازه{' '}
                  <span className="font-mono ltr-text inline-block">
                    {tehranRangeCompact ? tehranRangeCompact.replace(' (ایران)', '') : '18:30 → 18:29'}
                  </span>{' '}
                  <span>(ایران)</span>{' '}
                  جاری
                </>
              ) : filters.windowScope === 'last_7_days' ? (
                'مقالات منتشرشده طی ۷ روز گذشته در همه مجلات فعال'
              ) : filters.windowScope === 'specific_date' ? (
                'استخراج و بررسی دقیق تمام مقالات واجد شرایط منتشرشده در یک تاریخ انتخابی'
              ) : filters.windowScope === 'date_range' ? (
                'جستجو و استخراج دقیق مقالات واجد شرایط منتشرشده در بازه تاریخی دلخواه'
              ) : filters.windowScope === 'all_in_window' ? (
                'تمامی مقالات منتشرشده درون بازه‌های ۲۳ ساعت و ۵۹ دقیقه‌ای پایش‌شده'
              ) : (
                'نمایش کل رکوردهای ذخیره‌شده از جمله مقالات قدیمی‌تر (Outside 23h 59m Window)'
              )}
            </span>
          </div>
        </div>

        {/* Exact-Date Eligible Articles Extraction Bar */}
        {filters.windowScope === 'specific_date' && (
          <div className="p-3.5 rounded-xl bg-teal-50/60 border border-teal-200/80 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <CalendarSearch className="w-4 h-4 text-teal-700 shrink-0" aria-hidden="true" />
              <label htmlFor="exact-date-input" className="text-xs font-semibold text-teal-950">
                انتخاب تاریخ انتشار (میلادی):
              </label>
              <input
                id="exact-date-input"
                type="date"
                max={getTodayIsoTehran()}
                min="2000-01-01"
                value={pickerDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setPickerDate(val);
                  onChangeFilters({ windowScope: 'specific_date', targetDate: val });
                }}
                className="px-2.5 py-1.5 text-xs font-mono bg-white border border-teal-300 rounded-lg focus:outline-none focus:border-teal-600 ltr-text"
              />
              <button
                type="button"
                disabled={!pickerDate || extractingDate}
                onClick={() => onExtractByDate(pickerDate)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${extractingDate ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {extractingDate
                    ? 'در حال استخراج و راستی‌آزمایی تاریخ...'
                    : 'استخراج مقالات واجد شرایط'}
                </span>
              </button>
            </div>

            <div className="text-[11px] text-teal-900/80">
              جستجو هم‌زمان در PubMed، Crossref، Europe PMC و Springer Nature با تطبیق چندمنبعی تاریخ انتشار
            </div>
          </div>
        )}

        {/* Custom Date Range Search & Extraction Bar */}
        {filters.windowScope === 'date_range' && (
          <div className="p-3.5 rounded-xl bg-teal-50/60 border border-teal-200/80 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <CalendarSearch className="w-4 h-4 text-teal-700 shrink-0" aria-hidden="true" />
              <label htmlFor="date-range-from" className="text-xs font-semibold text-teal-950">
                از تاریخ:
              </label>
              <input
                id="date-range-from"
                type="date"
                max={pickerTo || getTodayIsoTehran()}
                min="2000-01-01"
                value={pickerFrom}
                onChange={(e) => {
                  const val = e.target.value;
                  setPickerFrom(val);
                  onChangeFilters({ windowScope: 'date_range', rangeFrom: val, rangeTo: pickerTo });
                }}
                className="px-2.5 py-1.5 text-xs font-mono bg-white border border-teal-300 rounded-lg focus:outline-none focus:border-teal-600 ltr-text"
              />
              <label htmlFor="date-range-to" className="text-xs font-semibold text-teal-950">
                تا تاریخ:
              </label>
              <input
                id="date-range-to"
                type="date"
                max={getTodayIsoTehran()}
                min={pickerFrom || '2000-01-01'}
                value={pickerTo}
                onChange={(e) => {
                  const val = e.target.value;
                  setPickerTo(val);
                  onChangeFilters({ windowScope: 'date_range', rangeFrom: pickerFrom, rangeTo: val });
                }}
                className="px-2.5 py-1.5 text-xs font-mono bg-white border border-teal-300 rounded-lg focus:outline-none focus:border-teal-600 ltr-text"
              />
              <button
                type="button"
                disabled={!pickerFrom || !pickerTo || pickerFrom > pickerTo || extractingRange}
                onClick={() => onExtractByRange(pickerFrom, pickerTo)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${extractingRange ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {extractingRange
                    ? 'در حال جستجو و استخراج بازه...'
                    : 'جستجو و استخراج بازه'}
                </span>
              </button>
            </div>

            <div className="text-[11px] text-teal-900/80">
              جستجوی بازه‌ای در مجلات فعال (حداکثر ۱۸۰ روز) و افزودن خودکار به آمار و نمودارها
            </div>
          </div>
        )}

        {/* Core Scientific Filters + Sort By (Publication Date Default) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label htmlFor="filter-journal" className="block text-[11px] font-medium text-slate-500 mb-1">
              مجله (Journal)
            </label>
            <select
              id="filter-journal"
              value={filters.journal}
              onChange={(e) => onChangeFilters({ journal: e.target.value })}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600 ltr-text text-left"
            >
              <option value="">All Journals</option>
              {sources
                .filter((s) => !s.isCustomSource || Boolean(s.websiteUrl || s.configJson?.rssUrl || s.configJson?.issn || s.configJson?.pubmedQuery))
                .map((s) => (
                  <option key={s.id} value={s.journalName}>
                    {s.journalName}
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-category" className="block text-[11px] font-medium text-slate-500 mb-1">
              نوع مقاله (Article Type)
            </label>
            <select
              id="filter-category"
              value={filters.category}
              onChange={(e) => onChangeFilters({ category: e.target.value })}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600 ltr-text text-left"
            >
              <option value="">All Categories</option>
              {Object.values(ReviewCategory).map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-sr-status" className="block text-[11px] font-medium text-slate-500 mb-1">
              وضعیت (Classification Status)
            </label>
            <select
              id="filter-sr-status"
              value={filters.srStatus}
              onChange={(e) => onChangeFilters({ srStatus: e.target.value })}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600 ltr-text text-left"
            >
              <option value="">All Statuses</option>
              {Object.values(SystematicReviewStatus).map((st) => (
                <option key={st} value={st}>
                  {SR_STATUS_LABELS[st]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-sort-by" className="block text-[11px] font-medium text-slate-500 mb-1">
              مرتب‌سازی (Sort By)
            </label>
            <div className="flex items-center gap-1.5">
              <select
                id="filter-sort-by"
                value={filters.sortBy}
                onChange={(e) => onChangeFilters({ sortBy: e.target.value })}
                className="flex-1 min-w-0 px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-600"
              >
                <option value="publication_date">تاریخ انتشار</option>
                <option value="first_observed_at">زمان مشاهده</option>
                <option value="journal">مجله (Journal)</option>
                <option value="systematic_review_status">وضعیت (Status)</option>
                <option value="title">عنوان (Title)</option>
              </select>
              <button
                type="button"
                onClick={() =>
                  onChangeFilters({ sortDir: filters.sortDir === 'desc' ? 'asc' : 'desc' })
                }
                title={
                  filters.sortDir === 'desc'
                    ? isDateSort
                      ? 'جدیدترین اول'
                      : 'نزولی (Z → A)'
                    : isDateSort
                      ? 'قدیمی‌ترین اول'
                      : 'صعودی (A → Z)'
                }
                aria-label="تغییر جهت مرتب‌سازی"
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer shrink-0"
              >
                {filters.sortDir === 'desc' ? (
                  <>
                    <ArrowDownWideNarrow className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
                    <span className="hidden xl:inline">{isDateSort ? 'جدیدترین' : 'نزولی'}</span>
                  </>
                ) : (
                  <>
                    <ArrowUpNarrowWide className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
                    <span className="hidden xl:inline">{isDateSort ? 'قدیمی‌ترین' : 'صعودی'}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Secondary Collapsible Filters */}
        {showMoreFilters && (
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-5 gap-y-3 text-xs">
            <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={filters.flaggedOnly}
                onChange={(e) => onChangeFilters({ flaggedOnly: e.target.checked })}
                className="rounded border-slate-300 text-teal-700"
              />
              <span>فقط مقالات Flagged</span>
            </label>

            <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={filters.uncertainDatesOnly}
                onChange={(e) => onChangeFilters({ uncertainDatesOnly: e.target.checked })}
                className="rounded border-slate-300 text-teal-700"
              />
              <span>فقط مقالات با تاریخ انتشار نامشخص</span>
            </label>

            <div className="flex items-center gap-2">
              <span className="text-slate-500">از:</span>
              <input
                type="date"
                aria-label="از تاریخ"
                value={filters.dateFrom}
                onChange={(e) => onChangeFilters({ dateFrom: e.target.value })}
                className="px-2 py-1 text-xs font-mono border border-slate-200 rounded ltr-text"
              />
              <span className="text-slate-500">تا:</span>
              <input
                type="date"
                aria-label="تا تاریخ"
                value={filters.dateTo}
                onChange={(e) => onChangeFilters({ dateTo: e.target.value })}
                className="px-2 py-1 text-xs font-mono border border-slate-200 rounded ltr-text"
              />
            </div>
          </div>
        )}

        {/* Result Count, Selection Controls, CSV Export & Delete Actions */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-3">
            {articles.length > 0 && (
              <label className="inline-flex items-center gap-2 text-slate-700 font-medium cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  aria-label="انتخاب همه مقالات نمایش‌داده‌شده"
                  className="w-4 h-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600 cursor-pointer"
                />
                <span>انتخاب همه</span>
              </label>
            )}

            <span>
              تعداد نتایج:{' '}
              <strong className="font-mono tabular-nums text-slate-900">{articles.length}</strong> مقاله یکتا
            </span>

            {selectedIds.size > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-900 font-medium">
                <span className="font-mono tabular-nums">{selectedIds.size}</span>
                <span>مورد انتخاب‌شده</span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedIds(new Set());
                    setConfirmMode('none');
                  }}
                  className="text-teal-700 hover:text-teal-950 underline mr-1 cursor-pointer"
                >
                  لغو
                </button>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Inline 2-step Delete Selected */}
            {selectedIds.size > 0 &&
              (confirmMode === 'selected' ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
                  <span>حذف {selectedIds.size} مقاله انتخاب‌شده؟</span>
                  <button
                    type="button"
                    disabled={deletingArticles}
                    onClick={handleConfirmDeleteSelected}
                    className="px-2 py-0.5 font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-60 rounded cursor-pointer"
                  >
                    {deletingArticles ? 'در حال حذف...' : 'تأیید حذف'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmMode('none')}
                    className="px-2 py-0.5 text-slate-700 hover:text-slate-950 rounded cursor-pointer"
                  >
                    انصراف
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmMode('selected')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>حذف موارد انتخاب‌شده ({selectedIds.size})</span>
                </button>
              ))}

            {/* Inline 2-step Delete All Stored Articles */}
            {(totalStoredCount > 0 || articles.length > 0) &&
              (confirmMode === 'all' ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
                  <span>پاک‌سازی کامل همه مقالات ذخیره‌شده؟</span>
                  <button
                    type="button"
                    disabled={deletingArticles}
                    onClick={handleConfirmDeleteAll}
                    className="px-2 py-0.5 font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-60 rounded cursor-pointer"
                  >
                    {deletingArticles ? 'در حال پاک‌سازی...' : 'تأیید حذف همه'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmMode('none')}
                    className="px-2 py-0.5 text-slate-700 hover:text-slate-950 rounded cursor-pointer"
                  >
                    انصراف
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmMode('all')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-rose-700 bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-200 rounded-lg transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>پاک کردن همه مقالات</span>
                </button>
              ))}

            {/* Export Visible Articles as CSV */}
            {articles.length > 0 && (
              <button
                type="button"
                onClick={handleDownloadCsv}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
                <span>دانلود CSV</span>
              </button>
            )}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={onResetFilters}
                className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-900 font-medium cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>بازنشانی فیلترها</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Main Results Presentation */}
      {viewMode === 'daily' ? (
        <DailyArticlesSection
          articles={articles}
          now={now}
          loading={loading}
          onOpenArticle={onOpenArticle}
          sortBy={filters.sortBy}
          sortDir={filters.sortDir}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelectOne}
          emptyTitle={
            filters.windowScope === 'active_window'
              ? 'در بازه 23h 59m جاری هنوز مقاله‌ای با این فیلترها منتشر نشده است.'
              : filters.windowScope === 'last_7_days'
                ? 'مقاله‌ای در ۷ روز اخیر با این فیلترها ثبت نشده است.'
                : filters.windowScope === 'specific_date'
                  ? `برای تاریخ ${filters.targetDate || pickerDate} هنوز مقاله واجد شرایطی ثبت نشده است.`
                  : filters.windowScope === 'date_range'
                    ? `در بازه ${filters.rangeFrom || pickerFrom} تا ${filters.rangeTo || pickerTo} هنوز مقاله واجد شرایطی ثبت نشده است.`
                    : 'مقاله‌ای با این فیلترها یافت نشد.'
          }
          emptySubtitle={
            filters.windowScope === 'active_window'
              ? 'می‌توانید تب «۷ روز اخیر»، «تاریخ مشخص» یا «بازه تاریخی» را بررسی کنید.'
              : filters.windowScope === 'last_7_days'
                ? 'برای دریافت آخرین مقالات ۷ روز گذشته از همه مجلات، دکمه «بررسی مجدد ۷ روز اخیر» را بزنید.'
                : filters.windowScope === 'specific_date'
                  ? 'تاریخ دلخواه خود را انتخاب کنید و دکمه «استخراج مقالات واجد شرایط» را بزنید تا تمام مجلات در آن تاریخ بررسی شوند.'
                  : filters.windowScope === 'date_range'
                    ? 'تاریخ شروع و پایان را انتخاب کنید و دکمه «جستجو و استخراج بازه» را بزنید تا مقالات واجد شرایط در این بازه دریافت شوند.'
                    : 'می‌توانید فیلترها را تغییر دهید یا بازنشانی کنید.'
          }
        />
      ) : (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-8 space-y-3">
              <div className="h-6 bg-slate-100 rounded animate-pulse" />
              <div className="h-12 bg-slate-100 rounded animate-pulse" />
              <div className="h-12 bg-slate-100 rounded animate-pulse" />
            </div>
          ) : articles.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              مقاله‌ای با این فیلترها یافت نشد.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                    <th className="py-3 pr-4 pl-2 w-10">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        aria-label="انتخاب همه مقالات جدول"
                        className="w-4 h-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600 cursor-pointer"
                      />
                    </th>
                    <th className="py-3 px-3">عنوان مقاله و مجله</th>
                    <th className="py-3 px-3 whitespace-nowrap">نوع مقاله (Article Type)</th>
                    <th className="py-3 px-3 whitespace-nowrap">وضعیت</th>
                    <th className="py-3 px-3 whitespace-nowrap">تاریخ انتشار</th>
                    <th className="py-3 px-3 whitespace-nowrap">زمان اولین مشاهده (ایران)</th>
                    <th className="py-3 px-4 whitespace-nowrap">لینک</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {articles.map((article) => {
                    const timeSince = computeTimeSincePublication(article, now);
                    const effectivePub = getEffectivePublicationDate(article);
                    const publisherUrl = article.originalPublisherUrl || article.canonicalUrl;
                    const isSelected = selectedIds.has(article.id);

                    return (
                      <tr
                        key={article.id}
                        className={`align-top transition-colors ${
                          isSelected ? 'bg-teal-50/35' : 'hover:bg-slate-50/70'
                        }`}
                      >
                        <td className="py-3.5 pr-4 pl-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectOne(article.id)}
                            aria-label={`انتخاب مقاله ${article.title}`}
                            className="w-4 h-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600 cursor-pointer mt-0.5"
                          />
                        </td>

                        <td className="py-3.5 px-3 max-w-md">
                          <button
                            type="button"
                            onClick={() => onOpenArticle(article.id)}
                            className="text-left w-full font-semibold text-slate-900 hover:text-teal-800 leading-snug ltr-text cursor-pointer"
                          >
                            {article.title}
                          </button>
                          <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                            <span className="font-medium text-slate-700 ltr-text">
                              {article.journal}
                            </span>
                            {article.doi && (
                              <span className="font-mono text-slate-400 ltr-text">
                                DOI: {article.doi}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-3">
                          <div className="flex flex-wrap gap-1 ltr-text">
                            {article.effectiveDetectedCategories.length > 0 ? (
                              article.effectiveDetectedCategories.map((cat) => (
                                <span
                                  key={cat}
                                  className="inline-block px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-[11px] text-slate-700"
                                >
                                  {CATEGORY_LABELS[cat] || cat}
                                </span>
                              ))
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${getSrStatusDotClass(
                                article.effectiveSystematicReviewStatus
                              )}`}
                              aria-hidden="true"
                            />
                            <span
                              className={`ltr-text ${getSrStatusTextClass(
                                article.effectiveSystematicReviewStatus
                              )}`}
                            >
                              {SR_STATUS_LABELS[article.effectiveSystematicReviewStatus]}
                            </span>
                          </div>
                          {article.isFlagged && (
                            <div className="text-[11px] text-teal-800 mt-0.5 ltr-text text-right">
                              Flagged
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className="font-mono tabular-nums font-semibold text-slate-900 ltr-text text-right">
                            {effectivePub ? effectivePub.date : '—'}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1 justify-end">
                            {effectivePub && effectivePub.agreeingCount >= 2 ? (
                              <span className="inline-flex items-center gap-0.5 text-emerald-700">
                                <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />
                                <span>تطبیق {effectivePub.agreeingCount} منبع</span>
                              </span>
                            ) : effectivePub ? (
                              <span className="ltr-text">{effectivePub.source}</span>
                            ) : (
                              <span className="ltr-text">{timeSince.uncertaintyMessage}</span>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap text-slate-700">
                          <div>
                            {formatUtcToTehranFriendly(article.firstObservedAt, now)}{' '}
                            <span className="text-[11px] text-slate-400">(ایران)</span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          {isSafeExternalUrl(publisherUrl) ? (
                            <a
                              href={publisherUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-teal-700 hover:text-teal-900 ltr-text"
                            >
                              <span>Open Article</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
