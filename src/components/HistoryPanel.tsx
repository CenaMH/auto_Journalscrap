import React from 'react';
import { ActivityLogItem, HistoryResponse } from '../api/client';
import { formatBytes, formatDurationSecondsFa } from '../utils/formatters';
import { formatUtcToTehranDateTime } from '../utils/time';
import { Database } from 'lucide-react';

interface HistoryPanelProps {
  history: HistoryResponse | null;
  systemLogs: ActivityLogItem[];
  loading: boolean;
  creatingBackup: boolean;
  onCreateBackup: () => void;
}

export const HistoryPanel: React.FC<HistoryPanelProps> = ({
  history,
  systemLogs,
  loading,
  creatingBackup,
  onCreateBackup,
}) => {
  if (loading || !history) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 space-y-3">
        <div className="h-6 w-48 bg-slate-100 rounded animate-pulse" />
        <div className="h-24 bg-slate-100 rounded animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Monitoring Cycles & Downtime Records */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">تاریخچه چرخه‌های پایش روزانه</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              چرخه‌های روزانه ۲۳ ساعت و ۵۹ دقیقه‌ای (به وقت ایران) همراه با سوابق وقفه و بازیابی
            </p>
          </div>

          <button
            type="button"
            onClick={onCreateBackup}
            disabled={creatingBackup}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Database className="w-4 h-4" aria-hidden="true" />
            <span>{creatingBackup ? 'در حال پشتیبان‌گیری...' : 'ایجاد نسخه پشتیبان SQLite'}</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">چرخه</th>
                <th className="py-3 px-3">بازه (ایران)</th>
                <th className="py-3 px-3">وضعیت</th>
                <th className="py-3 px-3">اسکن‌ها</th>
                <th className="py-3 px-3">مقالات جدید</th>
                <th className="py-3 px-3 ltr-text">Flagged</th>
                <th className="py-3 px-4">وقفه / بازیابی</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {history.cycles.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    هنوز چرخه‌ای ثبت نشده است.
                  </td>
                </tr>
              ) : (
                history.cycles.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/60">
                    <td className="py-3 px-4 font-mono tabular-nums font-semibold text-slate-900 ltr-text text-right">
                      {c.cycleKey}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-slate-600 ltr-text text-right whitespace-nowrap">
                      {formatUtcToTehranDateTime(c.startUtc)} → {formatUtcToTehranDateTime(c.endUtc)}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className={c.status === 'ACTIVE' ? 'text-emerald-700 font-medium' : 'text-slate-600'}>
                        {c.status === 'ACTIVE' ? 'فعال' : 'پایان‌یافته'}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums">{c.scanCount}</td>
                    <td className="py-3 px-3 font-mono tabular-nums">{c.newArticlesCount}</td>
                    <td className="py-3 px-3 font-mono tabular-nums font-semibold text-teal-700">
                      {c.flaggedArticlesCount}
                    </td>
                    <td className="py-3 px-4 text-slate-600">
                      {c.downtimes.length === 0 ? (
                        <span className="text-emerald-700">بدون وقفه</span>
                      ) : (
                        <div className="space-y-1 text-amber-700">
                          {c.downtimes.map((d, idx) => (
                            <div key={idx}>
                              {d.reason} ({formatDurationSecondsFa(d.durationSeconds)})
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Scan Runs & Local Backups */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-900">تاریخچه بررسی منابع</h3>
          </div>
          <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-2.5 px-4">مجله</th>
                  <th className="py-2.5 px-3">زمان شروع (ایران)</th>
                  <th className="py-2.5 px-3">نتیجه</th>
                  <th className="py-2.5 px-3">کشف / جدید</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {history.scanRuns.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-500">
                      هنوز بررسی ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  history.scanRuns.map((run) => (
                    <tr key={run.id} className="hover:bg-slate-50/60 align-top">
                      <td className="py-2.5 px-4 font-medium text-slate-900">
                        <div className="ltr-text text-right">{run.journalName}</div>
                        {run.errorMessage && (
                          <div className="text-[11px] text-rose-700 font-normal mt-0.5 ltr-text text-right">
                            {run.errorMessage}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 ltr-text text-right whitespace-nowrap">
                        {formatUtcToTehranDateTime(run.startedAt)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            run.status === 'SUCCESS'
                              ? 'text-emerald-700 font-medium'
                              : 'text-rose-700 font-medium'
                          }
                        >
                          {run.status === 'SUCCESS'
                            ? 'موفق'
                            : run.status === 'RUNNING'
                              ? 'در حال اجرا'
                              : 'ناموفق'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                        {run.articlesDiscovered} / {run.newArticlesCount}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="xl:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-900">نسخه‌های پشتیبان پایگاه داده</h3>
          </div>
          <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto text-xs">
            {history.backups.length === 0 ? (
              <div className="p-6 text-center text-slate-500">
                هنوز نسخه پشتیبانی ایجاد نشده است.
              </div>
            ) : (
              history.backups.map((b) => (
                <div key={b.fileName} className="p-4 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-slate-800 truncate ltr-text text-left">
                      {b.fileName}
                    </div>
                    <div className="text-slate-500 mt-0.5 font-mono ltr-text text-left">
                      {formatUtcToTehranDateTime(b.createdAt)} (IR)
                    </div>
                  </div>
                  <div className="font-mono tabular-nums text-slate-600 shrink-0">
                    {formatBytes(b.sizeBytes)}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Application System Logs */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100">
          <h3 className="text-sm font-bold text-slate-900">گزارش رویدادهای سامانه</h3>
        </div>
        <div className="divide-y divide-slate-100 max-h-[320px] overflow-y-auto text-xs">
          {systemLogs.length === 0 ? (
            <div className="p-6 text-center text-slate-500">رویدادی ثبت نشده است.</div>
          ) : (
            systemLogs.map((log) => (
              <div
                key={log.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
              >
                <div className="space-y-0.5">
                  <span
                    className={`font-semibold ml-2 ltr-text inline-block ${
                      log.severity === 'ERROR'
                        ? 'text-rose-700'
                        : log.severity === 'WARNING'
                          ? 'text-amber-700'
                          : 'text-slate-700'
                    }`}
                  >
                    [{log.component}]
                  </span>
                  <span className="text-slate-800">{log.message}</span>
                </div>
                <span className="font-mono tabular-nums text-slate-500 ltr-text shrink-0">
                  {formatUtcToTehranDateTime(log.timestamp)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
