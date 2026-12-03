import React from 'react';
import {
  ArticleSummaryDTO,
  SystematicReviewStatus,
} from '../../shared/types';
import { ArticleWindowScope, OverviewResponse } from '../api/client';
import {
  formatScheduleTehran,
  formatUtcToTehranFriendly,
  formatUtcToTehranTimeOnly,
} from '../utils/time';
import { DailyArticlesSection } from './DailyArticlesSection';
import {
  ArrowLeft,
  CalendarClock,
  CalendarSearch,
  CheckCircle2,
  Pause,
  Play,
  RefreshCw,
} from 'lucide-react';

interface OverviewPanelProps {
  overview: OverviewResponse;
  recentFlaggedArticles: ArticleSummaryDTO[];
  articlesLoading: boolean;
  now: Date;
  scanning: boolean;
  scanningLast7Days: boolean;
  onStartMonitoring: () => void;
  onStopMonitoring: () => void;
  onScanNow: () => void;
  onScanLast7Days: () => void;
  onOpenArticle: (id: number) => void;
  onNavigateArticles: (preset?: {
    srStatus?: SystematicReviewStatus | '';
    windowScope?: ArticleWindowScope;
  }) => void;
}

export const OverviewPanel: React.FC<OverviewPanelProps> = ({
  overview,
  recentFlaggedArticles,
  articlesLoading,
  now,
  scanning,
  scanningLast7Days,
  onStartMonitoring,
  onStopMonitoring,
  onScanNow,
  onScanLast7Days,
  onOpenArticle,
  onNavigateArticles,
}) => {
  const schedule = formatScheduleTehran(overview.windowInfo);
  const isBusy = scanning || overview.isScanningNow;
  const hasDowntime = overview.activeCycle.downtimes.length > 0;
  const totalStoredEver = overview.archiveTotals?.totalDiscovered ?? overview.totals.totalDiscovered;
  const outsideWindowFlagged = overview.archiveTotals?.outsideWindowFlagged ?? 0;
  const last7DaysFlagged = overview.last7DaysTotals?.totalFlagged ?? 0;
  const isFirstTimeEmpty = totalStoredEver === 0;

  let statusHeadline = 'پایش متوقف است';
  let statusDotClass = 'bg-slate-400';
  let statusTextClass = 'text-slate-700';

  if (isBusy) {
    statusHeadline = 'در حال بررسی مجلات علمی...';
    statusDotClass = 'bg-teal-600 animate-pulse';
    statusTextClass = 'text-teal-800';
  } else if (overview.monitoringRunning && hasDowntime && !overview.activeCycle.baselineCompleted) {
    statusHeadline = 'پایش در حال بازیابی است';
    statusDotClass = 'bg-amber-500';
    statusTextClass = 'text-amber-800';
  } else if (overview.monitoringRunning) {
    statusHeadline = 'پایش فعال است';
    statusDotClass = 'bg-emerald-600';
    statusTextClass = 'text-emerald-800';
  }

  return (
    <div className="space-y-6">
      {/* 1. Monitoring Status & Primary Controls */}
      <section
        aria-label="وضعیت پایش"
        className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-2.5">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${statusDotClass}`}
                aria-hidden="true"
              />
              <h2 className={`text-lg font-bold ${statusTextClass}`}>{statusHeadline}</h2>
            </div>
            <span className="text-xs text-slate-500">
              ({overview.sourcesSummary.activeSources} منبع فعال)
            </span>
          </div>

          {/* Exactly 2 Primary Controls: Contextual Start/Stop + Scan Now */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {overview.monitoringRunning ? (
              <button
                type="button"
                onClick={onStopMonitoring}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Pause className="w-4 h-4 text-slate-500" aria-hidden="true" />
                <span>توقف پایش</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onStartMonitoring}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Play className="w-4 h-4" aria-hidden="true" />
                <span>شروع پایش</span>
              </button>
            )}

            <button
              type="button"
              onClick={onScanNow}
              disabled={isBusy}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${isBusy ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{isBusy ? 'در حال بررسی...' : 'بررسی مقالات جدید'}</span>
            </button>
          </div>
        </div>

        {/* Clean Monitoring Schedule Strip (Iran Time Only) */}
        <div className="pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="flex items-start gap-2.5 md:col-span-2">
            <CalendarClock className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <div className="font-medium text-slate-800">
                بازه پایش روزانه (23h 59m):{' '}
                <span className="font-semibold text-slate-900">{schedule.iranSummaryLine}</span>
              </div>
              {overview.windowInfo.isInactiveGap && (
                <div className="text-amber-700">
                  در بازه توقف کوتاه روزانه ({schedule.iranGapRangeLabel} ایران) برای چرخش روز و پشتیبان‌گیری
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row md:flex-col gap-1 md:items-end text-slate-600">
            <div>
              آخرین بررسی موفق:{' '}
              <strong className="font-medium text-slate-800">
                {formatUtcToTehranFriendly(overview.lastSuccessfulScanUtc, now)}
              </strong>
            </div>
            <div>
              بررسی خودکار بعدی:{' '}
              {overview.monitoringRunning && overview.nextScheduledScanUtc ? (
                <strong className="font-medium text-slate-800">
                  <span className="font-mono tabular-nums">
                    {formatUtcToTehranTimeOnly(overview.nextScheduledScanUtc)}
                  </span>{' '}
                  (به وقت ایران)
                </strong>
              ) : (
                <strong className="font-medium text-slate-800">متوقف</strong>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* First-Time Welcome Guidance (Only when 0 articles exist yet) */}
      {isFirstTimeEmpty && (
        <section className="bg-white border border-teal-200/80 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 text-teal-900 font-bold text-sm">
            <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" aria-hidden="true" />
            <span>راهنمای شروع سریع پایش مقالات علمی</span>
          </div>
          <ol className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
            <li className="bg-slate-50 border border-slate-200/70 rounded-lg p-3.5 space-y-1">
              <div className="font-bold text-slate-900">۱. شروع پایش</div>
              <p>با کلیک بر دکمه «شروع پایش» یا «بررسی مقالات جدید»، پایش خودکار مجلات آغاز می‌شود.</p>
            </li>
            <li className="bg-slate-50 border border-slate-200/70 rounded-lg p-3.5 space-y-1">
              <div className="font-bold text-slate-900">۲. بررسی خودکار مجلات</div>
              <p>سامانه به‌صورت دوره‌ای مجلات پزشکی معتبر را بررسی و مقالات جدید را غربالگری می‌کند.</p>
            </li>
            <li className="bg-slate-50 border border-slate-200/70 rounded-lg p-3.5 space-y-1">
              <div className="font-bold text-slate-900">۳. مشاهده مقالات Flagged</div>
              <p>مقالات شناسایی‌شده به‌صورت روزانه در همین صفحه و بخش «مقالات» دسته‌بندی می‌شوند.</p>
            </li>
          </ol>
        </section>
      )}

      {/* 2. Exactly 4 Summary KPI Cards (Active 23h 59m Iran Window) */}
      <section aria-label="خلاصه آماری بازه جاری" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigateArticles({ srStatus: '', windowScope: 'active_window' })}
          className="text-right bg-white border border-slate-200 hover:border-teal-300 rounded-xl p-5 transition-colors cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500 ltr-text text-right">
            Flagged in Current 23h 59m Window
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums text-slate-900 mt-2">
            {overview.currentCycleTotals.totalFlagged}
          </div>
          <div className="text-xs text-slate-500 mt-2">
            مقالات Flagged بازه 23h 59m جاری
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigateArticles({
              srStatus: SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED,
              windowScope: 'active_window',
            })
          }
          className="text-right bg-white border border-slate-200 hover:border-emerald-300 rounded-xl p-5 transition-colors cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500 ltr-text text-right">
            Confirmed Systematic Reviews
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums text-emerald-700 mt-2">
            {overview.currentCycleTotals.confirmed}
          </div>
          <div className="text-xs text-slate-500 mt-2">
            تأییدشده در بازه 23h 59m جاری
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigateArticles({
              srStatus: SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE,
              windowScope: 'active_window',
            })
          }
          className="text-right bg-white border border-slate-200 hover:border-slate-300 rounded-xl p-5 transition-colors cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500 ltr-text text-right">
            Probable Systematic Reviews
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums text-[#1E3A5F] mt-2">
            {overview.currentCycleTotals.probable}
          </div>
          <div className="text-xs text-slate-500 mt-2">
            محتمل در بازه 23h 59m جاری
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigateArticles({
              srStatus: SystematicReviewStatus.MANUAL_REVIEW_REQUIRED,
              windowScope: 'active_window',
            })
          }
          className="text-right bg-white border border-slate-200 hover:border-amber-300 rounded-xl p-5 transition-colors cursor-pointer"
        >
          <div className="text-xs font-medium text-slate-500 ltr-text text-right">
            Manual Review Required
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums text-amber-700 mt-2">
            {overview.currentCycleTotals.manualReview}
          </div>
          <div className="text-xs text-slate-500 mt-2">
            نیازمند ارزیابی در بازه 23h 59m جاری
          </div>
        </button>
      </section>

      {/* 3. Active 23h 59m Iran Window Flagged Articles */}
      <section aria-label="مقالات جدید بازه جاری" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">
            مقالات Flagged جدید در بازه 23h 59m جاری{' '}
            <span className="text-xs font-normal text-slate-500 inline-block">
              (<span className="font-mono ltr-text inline-block">{schedule.iranStartTime} → {schedule.iranEndTime}</span> به وقت ایران)
            </span>
          </h2>

          <div className="flex flex-wrap items-center gap-3 self-start sm:self-auto">
            <button
              type="button"
              onClick={onScanLast7Days}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg disabled:opacity-60 whitespace-nowrap transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${scanningLast7Days ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>
                {scanningLast7Days
                  ? 'در حال بررسی ۷ روز اخیر...'
                  : last7DaysFlagged > 0
                    ? `بررسی ۷ روز اخیر (${last7DaysFlagged})`
                    : 'بررسی ۷ روز اخیر'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateArticles({ srStatus: '', windowScope: 'specific_date' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap transition-colors cursor-pointer"
            >
              <CalendarSearch className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
              <span>استخراج تاریخ مشخص</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateArticles({ srStatus: '', windowScope: 'date_range' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap transition-colors cursor-pointer"
            >
              <CalendarSearch className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
              <span>بازه تاریخی</span>
            </button>
            {outsideWindowFlagged > 0 && (
              <button
                type="button"
                onClick={() => onNavigateArticles({ srStatus: '', windowScope: 'all' })}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap cursor-pointer"
              >
                <span>آرشیو مقالات قدیمی‌تر ({outsideWindowFlagged})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigateArticles({ srStatus: '', windowScope: 'active_window' })}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-800 hover:text-teal-950 whitespace-nowrap cursor-pointer"
            >
              <span>مشاهده صفحه مقالات و فیلترها</span>
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <DailyArticlesSection
          articles={recentFlaggedArticles}
          now={now}
          loading={articlesLoading}
          onOpenArticle={onOpenArticle}
          sortBy="publication_date"
          sortDir="desc"
          emptyTitle={`در بازه 23h 59m جاری (چرخه ${overview.activeCycle.cycleKey}) هنوز مقاله Systematic Review جدیدی منتشر نشده است.`}
          emptySubtitle={`پایش خودکار مقالات منتشرشده در بازه ${schedule.iranStartTime} تا ${schedule.iranEndTime} (ایران) را بررسی و نمایش می‌دهد. برای مشاهده مقالات روزهای قبل می‌توانید از «۷ روز اخیر»، «استخراج تاریخ مشخص» یا «بازه تاریخی» استفاده کنید.`}
        />
      </section>
    </div>
  );
};
