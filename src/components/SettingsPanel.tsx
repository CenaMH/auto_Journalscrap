import React, { useEffect, useMemo, useState } from 'react';
import { ReviewCategory } from '../../shared/types';
import { CATEGORY_LABELS } from '../../shared/terminology';
import {
  ActivityLogItem,
  HistoryResponse,
  SettingsResponse,
} from '../api/client';
import { HistoryPanel } from './HistoryPanel';
import { ChevronDown, ChevronUp } from 'lucide-react';

interface SettingsPanelProps {
  settings: SettingsResponse | null;
  history: HistoryResponse | null;
  systemLogs: ActivityLogItem[];
  historyLoading: boolean;
  creatingBackup: boolean;
  onCreateBackup: () => void;
  onEnsureHistoryLoaded: () => void;
  onSaveSettings: (payload: Partial<SettingsResponse>) => Promise<void>;
}

type SettingsSubTab = 'general' | 'history';

function buildHalfHourIranTimeSlots(): string[] {
  const slots: string[] = [];
  for (let h = 0; h < 24; h += 1) {
    for (const m of [0, 30]) {
      slots.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    }
  }
  return slots;
}

function formatIranWindowSlotLabel(startTime: string): string {
  const match = startTime.match(/^(\d{2}):(\d{2})$/);
  if (!match) return startTime;
  const h = Number.parseInt(match[1], 10);
  const m = Number.parseInt(match[2], 10);
  const totalStart = h * 60 + m;
  const totalEnd = (totalStart - 1 + 1440) % 1440;
  const endH = Math.floor(totalEnd / 60);
  const endM = totalEnd % 60;
  const endTime = `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
  const isDefault = startTime === '18:30';
  return `\u2066${startTime} → ${endTime}\u2069${isDefault ? ' (پیش‌فرض ایران)' : ''}`;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  settings,
  history,
  systemLogs,
  historyLoading,
  creatingBackup,
  onCreateBackup,
  onEnsureHistoryLoaded,
  onSaveSettings,
}) => {
  const [subTab, setSubTab] = useState<SettingsSubTab>('general');
  const [showAdvancedNetwork, setShowAdvancedNetwork] = useState(false);

  const [pollIntervalMinutes, setPollIntervalMinutes] = useState(5);
  const [apiLookbackDays, setApiLookbackDays] = useState(7);
  const [cycleStartTimeTehran, setCycleStartTimeTehran] = useState('18:30');
  const [httpTimeoutMs, setHttpTimeoutMs] = useState(15000);
  const [httpRetries, setHttpRetries] = useState(2);
  const [maxConcurrency, setMaxConcurrency] = useState(4);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [dictionaryText, setDictionaryText] = useState<Record<ReviewCategory, string>>(
    {} as Record<ReviewCategory, string>
  );

  const [savingGlobal, setSavingGlobal] = useState(false);
  const [globalMsg, setGlobalMsg] = useState<string | null>(null);
  const [globalErr, setGlobalErr] = useState<string | null>(null);

  const timeSlots = useMemo(() => {
    const base = buildHalfHourIranTimeSlots();
    if (cycleStartTimeTehran && !base.includes(cycleStartTimeTehran)) {
      return [cycleStartTimeTehran, ...base].sort();
    }
    return base;
  }, [cycleStartTimeTehran]);

  useEffect(() => {
    if (settings) {
      setPollIntervalMinutes(settings.pollIntervalMinutes);
      setApiLookbackDays(settings.apiLookbackDays || 7);
      setCycleStartTimeTehran(settings.cycleStartTimeTehran || '18:30');
      setHttpTimeoutMs(settings.httpTimeoutMs);
      setHttpRetries(settings.httpRetries);
      setMaxConcurrency(settings.maxConcurrency);
      setAiEnabled(settings.aiClassificationEnabled);
      const map = {} as Record<ReviewCategory, string>;
      for (const cat of Object.values(ReviewCategory)) {
        map[cat] = (settings.detectionDictionary[cat] || []).join(', ');
      }
      setDictionaryText(map);
    }
  }, [settings]);

  useEffect(() => {
    if (subTab === 'history') {
      onEnsureHistoryLoaded();
    }
  }, [subTab, onEnsureHistoryLoaded]);

  const handleGlobalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingGlobal(true);
    setGlobalMsg(null);
    setGlobalErr(null);
    try {
      const parsedDict = {} as Record<ReviewCategory, string[]>;
      for (const cat of Object.values(ReviewCategory)) {
        parsedDict[cat] = (dictionaryText[cat] || '')
          .split(/[,،\n]+/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
      await onSaveSettings({
        pollIntervalMinutes,
        apiLookbackDays,
        cycleStartTimeTehran,
        httpTimeoutMs,
        httpRetries,
        maxConcurrency,
        aiClassificationEnabled: aiEnabled,
        detectionDictionary: parsedDict,
      });
      setGlobalMsg('تنظیمات با موفقیت ذخیره شد.');
    } catch (err) {
      setGlobalErr(err instanceof Error ? err.message : 'خطا در ذخیره تنظیمات');
    } finally {
      setSavingGlobal(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Clean Sub-Tabs inside Settings */}
      <div className="bg-white border border-slate-200 rounded-xl p-2 flex flex-wrap gap-1.5">
        {(
          [
            { id: 'general', label: 'تنظیمات پایش و کلیدواژه‌ها' },
            { id: 'history', label: 'تاریخچه پایش، گزارش‌ها و پشتیبان‌گیری' },
          ] as Array<{ id: SettingsSubTab; label: string }>
        ).map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-4 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                active
                  ? 'bg-teal-50 text-teal-900 font-semibold'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Sub-Tab 1: General Settings & Detection Dictionary */}
      {subTab === 'general' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-6">
          <div>
            <h2 className="text-base font-bold text-slate-900">تنظیمات پایش و غربالگری علمی</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              ساعت شروع بازه روزانه ایران، فاصله پایش و عبارات تشخیص را در این بخش تنظیم کنید.
            </p>
          </div>

          <form onSubmit={handleGlobalSubmit} className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 max-w-4xl">
              <div className="sm:col-span-3">
                <label htmlFor="poll-interval" className="block text-xs font-medium text-slate-700 mb-1">
                  بازه بررسی خودکار مجلات (دقیقه)
                </label>
                <input
                  id="poll-interval"
                  type="number"
                  min={1}
                  max={1440}
                  value={pollIntervalMinutes}
                  onChange={(e) => setPollIntervalMinutes(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
                />
              </div>

              <div className="sm:col-span-4">
                <label htmlFor="api-lookback-days" className="block text-xs font-medium text-slate-700 mb-1">
                  بازه همپوشانی <span className="ltr-text">API</span> (روز)
                </label>
                <input
                  id="api-lookback-days"
                  type="number"
                  min={1}
                  max={90}
                  value={apiLookbackDays}
                  onChange={(e) => setApiLookbackDays(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  حداقل ۷ روز برای پوشش تأخیر ایندکس در <span className="ltr-text">API</span> توصیه می‌شود.
                </p>
              </div>

              <div className="sm:col-span-5">
                <label htmlFor="cycle-start-time-tehran" className="block text-xs font-medium text-slate-700 mb-1">
                  ساعت شروع بازه روزانه (ایران)
                </label>
                <select
                  id="cycle-start-time-tehran"
                  dir="rtl"
                  value={cycleStartTimeTehran}
                  onChange={(e) => setCycleStartTimeTehran(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-lg text-right"
                >
                  {timeSlots.map((slot) => (
                    <option key={slot} value={slot}>
                      {formatIranWindowSlotLabel(slot)}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  بازه ۲۳ ساعت و ۵۹ دقیقه‌ای پایش روزانه از این ساعت به وقت رسمی ایران آغاز می‌شود.
                </p>
              </div>
            </div>

            {/* Detection Phrase Dictionary (English scientific categories) */}
            <div className="pt-4 border-t border-slate-100 space-y-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">فرهنگ عبارات تشخیص (Article Type)</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  عبارات انگلیسی هر دسته را با ویرگول جدا کنید.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Object.values(ReviewCategory).map((cat) => (
                  <div key={cat}>
                    <label
                      htmlFor={`dict-${cat}`}
                      className="block text-xs font-semibold text-slate-800 mb-1 ltr-text text-right"
                    >
                      {CATEGORY_LABELS[cat]}
                    </label>
                    <textarea
                      id={`dict-${cat}`}
                      rows={2}
                      value={dictionaryText[cat] || ''}
                      onChange={(e) =>
                        setDictionaryText((prev) => ({
                          ...prev,
                          [cat]: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 text-xs font-mono ltr-text text-left border border-slate-200 rounded-lg"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Collapsible Advanced Technical Parameters */}
            <div className="pt-4 border-t border-slate-100">
              <button
                type="button"
                aria-expanded={showAdvancedNetwork}
                onClick={() => setShowAdvancedNetwork((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <span>تنظیمات فنی شبکه و هوش مصنوعی</span>
                {showAdvancedNetwork ? (
                  <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>

              {showAdvancedNetwork && (
                <div className="mt-4 space-y-4 bg-slate-50/70 border border-slate-200 rounded-lg p-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="http-timeout" className="block text-xs font-medium text-slate-700 mb-1">
                        مهلت زمانی HTTP (میلی‌ثانیه)
                      </label>
                      <input
                        id="http-timeout"
                        type="number"
                        min={2000}
                        max={120000}
                        step={1000}
                        value={httpTimeoutMs}
                        onChange={(e) => setHttpTimeoutMs(Number(e.target.value))}
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg"
                      />
                    </div>

                    <div>
                      <label htmlFor="http-retries" className="block text-xs font-medium text-slate-700 mb-1">
                        تعداد تلاش مجدد
                      </label>
                      <input
                        id="http-retries"
                        type="number"
                        min={0}
                        max={5}
                        value={httpRetries}
                        onChange={(e) => setHttpRetries(Number(e.target.value))}
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg"
                      />
                    </div>

                    <div>
                      <label htmlFor="max-concurrency" className="block text-xs font-medium text-slate-700 mb-1">
                        حداکثر درخواست هم‌زمان
                      </label>
                      <input
                        id="max-concurrency"
                        type="number"
                        min={1}
                        max={16}
                        value={maxConcurrency}
                        onChange={(e) => setMaxConcurrency(Number(e.target.value))}
                        className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-200/70 space-y-1.5">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={aiEnabled}
                        onChange={(e) => setAiEnabled(e.target.checked)}
                        className="rounded border-slate-300 text-teal-700"
                      />
                      <span>فعال‌سازی تحلیل معنایی مکمل برای Abstract (اختیاری)</span>
                    </label>
                    <p className="text-[11px] text-slate-500">
                      موتور مبتنی بر قواعد همیشه فعال است. وضعیت پیکربندی سمت سرور:{' '}
                      <span className="font-medium text-slate-700">
                        {settings?.aiApiKeyConfigured ? 'پیکربندی شده' : 'غیرفعال (اجرا با موتور قواعد)'}
                      </span>
                    </p>
                  </div>
                </div>
              )}
            </div>

            {globalMsg && <div className="text-xs text-emerald-700 font-medium">{globalMsg}</div>}
            {globalErr && <div className="text-xs text-rose-700 font-medium">{globalErr}</div>}

            <button
              type="submit"
              disabled={savingGlobal}
              className="px-5 py-2.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {savingGlobal ? 'در حال ذخیره...' : 'ذخیره تنظیمات'}
            </button>
          </form>
        </section>
      )}

      {/* Sub-Tab 2: History, Logs & SQLite Backups */}
      {subTab === 'history' && (
        <HistoryPanel
          history={history}
          systemLogs={systemLogs}
          loading={historyLoading}
          creatingBackup={creatingBackup}
          onCreateBackup={onCreateBackup}
        />
      )}
    </div>
  );
};
