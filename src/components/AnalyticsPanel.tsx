import React, { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AnalyticsResponse } from '../api/client';
import { CATEGORY_LABELS } from '../../shared/terminology';
import { BarChart3, Info } from 'lucide-react';

interface AnalyticsPanelProps {
  analytics: AnalyticsResponse | null;
  loading: boolean;
  range: '7d' | '30d' | '90d' | 'custom';
  customFrom: string;
  customTo: string;
  scope: 'all' | 'in_window';
  groupBy: 'publication_date' | 'observed_at';
  onChangeRange: (next: '7d' | '30d' | '90d' | 'custom', from?: string, to?: string) => void;
  onChangeScope: (next: 'all' | 'in_window') => void;
  onChangeGroupBy: (next: 'publication_date' | 'observed_at') => void;
}

export const AnalyticsPanel: React.FC<AnalyticsPanelProps> = ({
  analytics,
  loading,
  range,
  customFrom,
  customTo,
  scope,
  groupBy,
  onChangeRange,
  onChangeScope,
  onChangeGroupBy,
}) => {
  const [showTotalLineOnSR, setShowTotalLineOnSR] = useState(true);
  const [draftFrom, setDraftFrom] = useState(customFrom);
  const [draftTo, setDraftTo] = useState(customTo);

  const rangeButtons: Array<{ id: '7d' | '30d' | '90d' | 'custom'; label: string }> = [
    { id: '7d', label: 'Last 7 days' },
    { id: '30d', label: 'Last 30 days' },
    { id: '90d', label: 'Last 90 days' },
    { id: 'custom', label: 'Custom range' },
  ];

  const handleApplyCustom = (e: React.FormEvent) => {
    e.preventDefault();
    if (draftFrom && draftTo) {
      onChangeRange('custom', draftFrom, draftTo);
    }
  };

  const categoryChartData = (analytics?.categoryDistribution || [])
    .filter((c) => c.count > 0)
    .map((c) => ({
      name: CATEGORY_LABELS[c.category] || c.category,
      count: c.count,
    }));

  const dailyData = analytics?.dailySeries || [];
  const hasAnyData = (analytics?.summary.totalFlagged || 0) > 0;
  const totalStoredFlagged = analytics?.totalStoredFlagged ?? 0;
  const isSparseHistory = (analytics?.daysWithData || 0) <= 2;

  return (
    <div className="space-y-6">
      {/* Header, Scope, Axis & Time Period Selector */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">آمار و نمودارهای پایش و استخراج</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {scope === 'all'
                ? 'شامل تمامی مقالات Flagged از پایش خودکار و استخراج‌های «تاریخ مشخص» و «بازه تاریخی»'
                : 'فقط مقالات منتشرشده در بازه ۲۳ ساعت و ۵۹ دقیقه‌ای پایش روزانه'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200/80 ltr-text">
              {rangeButtons.map((btn) => {
                const active = range === btn.id;
                return (
                  <button
                    key={btn.id}
                    type="button"
                    onClick={() => {
                      if (btn.id === 'custom') {
                        const from = draftFrom || analytics?.from || '';
                        const to = draftTo || analytics?.to || '';
                        setDraftFrom(from);
                        setDraftTo(to);
                        onChangeRange('custom', from, to);
                      } else {
                        onChangeRange(btn.id);
                      }
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {btn.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Source Scope & Date Grouping Controls */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-500">محدوده داده‌ها:</span>
            <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200/80" role="group" aria-label="محدوده داده‌های آماری">
              <button
                type="button"
                onClick={() => onChangeScope('all')}
                aria-pressed={scope === 'all'}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  scope === 'all'
                    ? 'bg-white text-teal-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                همه مقالات (پایش + تاریخ مشخص/بازه)
              </button>
              <button
                type="button"
                onClick={() => onChangeScope('in_window')}
                aria-pressed={scope === 'in_window'}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  scope === 'in_window'
                    ? 'bg-white text-teal-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                فقط بازه پایش روزانه
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-500">محور زمانی نمودار:</span>
            <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200/80" role="group" aria-label="محور زمانی نمودار">
              <button
                type="button"
                onClick={() => onChangeGroupBy('publication_date')}
                aria-pressed={groupBy === 'publication_date'}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  groupBy === 'publication_date'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                بر اساس تاریخ انتشار
              </button>
              <button
                type="button"
                onClick={() => onChangeGroupBy('observed_at')}
                aria-pressed={groupBy === 'observed_at'}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  groupBy === 'observed_at'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                بر اساس زمان ثبت در سامانه
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Custom Date Range Form */}
      {range === 'custom' && (
        <form
          onSubmit={handleApplyCustom}
          className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-4"
        >
          <div>
            <label htmlFor="analytics-from" className="block text-xs font-medium text-slate-700 mb-1">
              از تاریخ (میلادی)
            </label>
            <input
              id="analytics-from"
              type="date"
              value={draftFrom}
              onChange={(e) => setDraftFrom(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-lg ltr-text"
            />
          </div>
          <div>
            <label htmlFor="analytics-to" className="block text-xs font-medium text-slate-700 mb-1">
              تا تاریخ (میلادی)
            </label>
            <input
              id="analytics-to"
              type="date"
              value={draftTo}
              onChange={(e) => setDraftTo(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-lg ltr-text"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg cursor-pointer"
          >
            اعمال بازه
          </button>
        </form>
      )}

      {loading || !analytics ? (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
            ))}
          </div>
          <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
        </div>
      ) : (
        <>
          {/* Period Summary Strip */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500 ltr-text text-right">Flagged Articles</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {analytics.summary.totalFlagged}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                در {analytics.totalDays} روز انتخاب‌شده
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500 ltr-text text-right">Confirmed Systematic Reviews</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {analytics.summary.confirmedSR}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">تأییدشده در این بازه</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500 ltr-text text-right">Probable Systematic Reviews</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-[#1E3A5F] mt-1">
                {analytics.summary.probableSR}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">محتمل در این بازه</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500 ltr-text text-right">Manual Review Required</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-amber-700 mt-1">
                {analytics.summary.manualReview}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">نیازمند ارزیابی پژوهشگر</div>
            </div>
          </section>

          {/* Honest Sparse-History Banner */}
          {isSparseHistory && (
            <div className="flex items-start gap-2.5 px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600">
              <Info className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {hasAnyData
                  ? `تاکنون داده‌های پایش و استخراج برای ${analytics.daysWithData} روز در این بازه ثبت شده است (${analytics.summary.totalFlagged} مقاله Flagged).`
                  : totalStoredFlagged > 0
                    ? `در بازه فعلی مقاله‌ای یافت نشد، اما ${totalStoredFlagged} مقاله Flagged در تاریخ‌های دیگر ثبت شده است. برای مشاهده آن‌ها بازه زمانی را روی «Last 90 days» یا «Custom range» قرار دهید.`
                    : 'در بازه انتخاب‌شده هنوز مقاله‌ای ثبت نشده است. با فعال بودن پایش یا استفاده از «استخراج تاریخ مشخص» و «بازه تاریخی»، مقالات در این نمودارها نمایش داده می‌شوند.'}
              </span>
            </div>
          )}

          {/* Chart 1: Daily Article Discovery */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  آمار روزانه مقالات <span className="font-normal text-slate-500 ltr-text">(Daily Flagged Articles)</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  تعداد کل مقالات یکتای Flagged به تفکیک {groupBy === 'publication_date' ? 'تاریخ انتشار مقاله' : 'تاریخ ثبت در سامانه'}
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 ltr-text">
                {analytics.from} → {analytics.to}
              </span>
            </div>

            {!hasAnyData ? (
              <div className="h-56 flex flex-col items-center justify-center text-slate-400 text-xs gap-2 border border-dashed border-slate-200 rounded-lg">
                <BarChart3 className="w-6 h-6 text-slate-300" aria-hidden="true" />
                <span>داده‌ای برای نمایش در این بازه زمانی موجود نیست.</span>
              </div>
            ) : (
              <div className="h-64 w-full ltr-text" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dailyData} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis
                      dataKey="shortLabel"
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      axisLine={{ stroke: '#CBD5E1' }}
                      tickLine={false}
                      minTickGap={16}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      axisLine={false}
                      tickLine={false}
                      width={36}
                    />
                    <Tooltip
                      cursor={{ fill: '#F1F5F9' }}
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#CBD5E1',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                      labelFormatter={(label, payload) => {
                        const row = payload?.[0]?.payload as AnalyticsResponse['dailySeries'][0] | undefined;
                        return row ? `${row.dateKey} (${row.persianLabel})` : String(label);
                      }}
                    />
                    <Bar
                      dataKey="totalFlagged"
                      name="Flagged Articles"
                      fill="#0F766E"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={36}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          {/* Chart 2: Daily Systematic Review Discovery */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  کشف روزانه Systematic Review{' '}
                  <span className="font-normal text-slate-500 ltr-text">(Confirmed vs Probable)</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  تفکیک روزانه مقالات Confirmed و Probable به همراه امکان مقایسه با کل مقالات Flagged
                </p>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={showTotalLineOnSR}
                  onChange={(e) => setShowTotalLineOnSR(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                <span>نمایش خط مقایسه کل Flagged</span>
              </label>
            </div>

            {!hasAnyData ? (
              <div className="h-56 flex flex-col items-center justify-center text-slate-400 text-xs gap-2 border border-dashed border-slate-200 rounded-lg">
                <BarChart3 className="w-6 h-6 text-slate-300" aria-hidden="true" />
                <span>داده‌ای برای نمایش در این بازه زمانی موجود نیست.</span>
              </div>
            ) : (
              <div className="h-64 w-full ltr-text" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={dailyData} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis
                      dataKey="shortLabel"
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      axisLine={{ stroke: '#CBD5E1' }}
                      tickLine={false}
                      minTickGap={16}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      axisLine={false}
                      tickLine={false}
                      width={36}
                    />
                    <Tooltip
                      cursor={{ fill: '#F1F5F9' }}
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#CBD5E1',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                      labelFormatter={(label, payload) => {
                        const row = payload?.[0]?.payload as AnalyticsResponse['dailySeries'][0] | undefined;
                        return row ? `${row.dateKey} (${row.persianLabel})` : String(label);
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                    <Bar
                      dataKey="confirmedSR"
                      name="Confirmed"
                      fill="#047857"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={28}
                    />
                    <Bar
                      dataKey="probableSR"
                      name="Probable"
                      fill="#1E3A5F"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={28}
                    />
                    {showTotalLineOnSR && (
                      <Line
                        type="monotone"
                        dataKey="totalFlagged"
                        name="Total Flagged"
                        stroke="#94A3B8"
                        strokeWidth={2}
                        dot={{ r: 2.5, fill: '#64748B' }}
                      />
                    )}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          {/* Chart 3: Article Category Distribution */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                توزیع دسته‌های علمی مقالات{' '}
                <span className="font-normal text-slate-500 ltr-text">(Article Category Distribution)</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                توجه: یک مقاله می‌تواند هم‌زمان عضو بیش از یک دسته باشد (مثلاً Systematic Review و Meta-Analysis)، بنابراین مجموع مقادیر ممکن است از کل مقالات بیشتر باشد.
              </p>
            </div>

            {categoryChartData.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-slate-400 text-xs border border-dashed border-slate-200 rounded-lg">
                هنوز دسته‌ای در این بازه ثبت نشده است.
              </div>
            ) : (
              <div className="h-64 w-full ltr-text" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={categoryChartData}
                    layout="vertical"
                    margin={{ top: 4, right: 24, left: 16, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                    <XAxis
                      type="number"
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      axisLine={{ stroke: '#CBD5E1' }}
                      tickLine={false}
                    />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={190}
                      tick={{ fontSize: 11, fill: '#334155' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      cursor={{ fill: '#F1F5F9' }}
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#CBD5E1',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar
                      dataKey="count"
                      name="Articles"
                      fill="#1E3A5F"
                      radius={[0, 4, 4, 0]}
                      barSize={22}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
