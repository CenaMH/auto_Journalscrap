import React, { useState } from 'react';
import {
  AccessChannelStatus,
  HealthCheckConditionMode,
  SourceHealthCheckItem,
  SourceHealthCheckReport,
  SourceRecord,
} from '../../shared/types';
import {
  CHANNEL_STATUS_LABELS,
  RETRIEVAL_METHOD_LABELS,
  SOURCE_DETAILED_STATUS_FA,
  SOURCE_FRIENDLY_STATUS_FA,
} from '../../shared/terminology';
import { formatUtcToTehranFriendly } from '../utils/time';
import {
  getChannelStatusClass,
  getEffectiveStatusClasses,
  isSafeExternalUrl,
} from '../utils/formatters';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';

interface SourceMutationPayload {
  journalName: string;
  websiteUrl?: string;
  rssUrl?: string;
  issn?: string;
  pubmedQuery?: string;
  articleLinkSelector?: string;
  enabled?: boolean;
}

interface SourcesPanelProps {
  sources: SourceRecord[];
  now: Date;
  pollIntervalMinutes: number;
  onToggleSource: (source: SourceRecord) => Promise<void>;
  onCreateSource: (payload: SourceMutationPayload) => Promise<void>;
  onUpdateSource: (
    id: number,
    payload: Partial<SourceMutationPayload>
  ) => Promise<void>;
  onDeleteSource: (id: number, journalName: string) => Promise<void>;
  onCheckSourcesHealth: (payload: {
    sourceId?: number;
    mode: HealthCheckConditionMode;
    onlyEnabled?: boolean;
    timeoutMs?: number;
  }) => Promise<SourceHealthCheckReport>;
}

const DEFAULT_SELECTOR = 'article a[href], h2 a[href], h3 a[href]';

const HEALTH_MODE_OPTIONS: Array<{ value: HealthCheckConditionMode; label: string }> = [
  { value: 'standard', label: 'بررسی کامل (API + RSS + سایت ناشر)' },
  { value: 'strict_fresh', label: 'بررسی زنده بدون کش و تایم‌اوت سریع' },
  { value: 'api_only', label: 'فقط کانال‌های API (PubMed / Crossref / OpenAlex / Europe PMC)' },
  { value: 'rss_only', label: 'فقط فیدهای RSS و OPML' },
  { value: 'direct_publisher', label: 'بررسی مستقیم وب‌سایت ناشر (تشخیص 403 / Cloudflare)' },
];

function getProbeOverallBadge(status: SourceHealthCheckItem['overallStatus']): {
  label: string;
  classes: string;
} {
  switch (status) {
    case 'OPEN':
      return {
        label: 'کاملاً باز',
        classes: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'PARTIAL':
      return {
        label: 'دسترسی نسبی (جایگزین فعال)',
        classes: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'BLOCKED':
      return {
        label: 'مسدودشده (403 / Cloudflare)',
        classes: 'bg-rose-50 text-rose-800 border-rose-200',
      };
    default:
      return {
        label: 'غیرقابل دسترس',
        classes: 'bg-slate-100 text-slate-700 border-slate-200',
      };
  }
}

function getProbeChannelChipClasses(status: AccessChannelStatus): string {
  switch (status) {
    case AccessChannelStatus.WORKING:
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case AccessChannelStatus.BLOCKED:
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case AccessChannelStatus.UNAVAILABLE:
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-slate-50 text-slate-500 border-slate-200';
  }
}

export const SourcesPanel: React.FC<SourcesPanelProps> = ({
  sources,
  now,
  pollIntervalMinutes,
  onToggleSource,
  onCreateSource,
  onUpdateSource,
  onDeleteSource,
  onCheckSourcesHealth,
}) => {
  const [expandedTechIds, setExpandedTechIds] = useState<Record<number, boolean>>({});
  const [togglingId, setTogglingId] = useState<number | null>(null);

  // Source connectivity health-check state
  const [healthMode, setHealthMode] = useState<HealthCheckConditionMode>('standard');
  const [includeDisabledInCheck, setIncludeDisabledInCheck] = useState(false);
  const [checkingAllHealth, setCheckingAllHealth] = useState(false);
  const [checkingSourceId, setCheckingSourceId] = useState<number | null>(null);
  const [healthReport, setHealthReport] = useState<SourceHealthCheckReport | null>(null);
  const [perSourceProbes, setPerSourceProbes] = useState<Record<number, SourceHealthCheckItem>>({});
  const [healthCheckError, setHealthCheckError] = useState<string | null>(null);

  // Add new custom source form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newWebsiteUrl, setNewWebsiteUrl] = useState('');
  const [newRssUrl, setNewRssUrl] = useState('');
  const [newIssn, setNewIssn] = useState('');
  const [newPubmedQuery, setNewPubmedQuery] = useState('');
  const [newSelector, setNewSelector] = useState(DEFAULT_SELECTOR);
  const [newEnabled, setNewEnabled] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Edit existing custom source state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editWebsiteUrl, setEditWebsiteUrl] = useState('');
  const [editRssUrl, setEditRssUrl] = useState('');
  const [editIssn, setEditIssn] = useState('');
  const [editPubmedQuery, setEditPubmedQuery] = useState('');
  const [editSelector, setEditSelector] = useState(DEFAULT_SELECTOR);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // 2-step delete confirmation for custom sources
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const activeCount = sources.filter((s) => s.enabled).length;
  const customCount = sources.filter((s) => s.isCustomSource).length;

  const toggleTech = (id: number) => {
    setExpandedTechIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleToggle = async (source: SourceRecord) => {
    setTogglingId(source.id);
    try {
      await onToggleSource(source);
    } finally {
      setTogglingId(null);
    }
  };

  const resetAddForm = () => {
    setNewName('');
    setNewWebsiteUrl('');
    setNewRssUrl('');
    setNewIssn('');
    setNewPubmedQuery('');
    setNewSelector(DEFAULT_SELECTOR);
    setNewEnabled(true);
    setCreateError(null);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newName.trim();
    if (!trimmedName) {
      setCreateError('وارد کردن نام مجله یا منبع الزامی است.');
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      await onCreateSource({
        journalName: trimmedName,
        websiteUrl: newWebsiteUrl.trim() || undefined,
        rssUrl: newRssUrl.trim() || undefined,
        issn: newIssn.trim() || undefined,
        pubmedQuery: newPubmedQuery.trim() || undefined,
        articleLinkSelector: newSelector.trim() || undefined,
        enabled: newEnabled,
      });
      resetAddForm();
      setShowAddForm(false);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'خطا در افزودن منبع جدید');
    } finally {
      setCreating(false);
    }
  };

  const startEditing = (source: SourceRecord) => {
    setEditingId(source.id);
    setConfirmDeleteId(null);
    setEditError(null);
    setEditName(source.journalName);
    setEditWebsiteUrl(source.websiteUrl || '');
    setEditRssUrl(typeof source.configJson.rssUrl === 'string' ? source.configJson.rssUrl : '');
    setEditIssn(typeof source.configJson.issn === 'string' ? source.configJson.issn : '');
    setEditPubmedQuery(
      typeof source.configJson.pubmedQuery === 'string' ? source.configJson.pubmedQuery : ''
    );
    setEditSelector(
      typeof source.configJson.articleLinkSelector === 'string' &&
        source.configJson.articleLinkSelector.trim()
        ? source.configJson.articleLinkSelector
        : DEFAULT_SELECTOR
    );
  };

  const handleEditSubmit = async (e: React.FormEvent, id: number) => {
    e.preventDefault();
    const trimmedName = editName.trim();
    if (!trimmedName) {
      setEditError('نام مجله نمی‌تواند خالی باشد.');
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      await onUpdateSource(id, {
        journalName: trimmedName,
        websiteUrl: editWebsiteUrl.trim(),
        rssUrl: editRssUrl.trim(),
        issn: editIssn.trim(),
        pubmedQuery: editPubmedQuery.trim(),
        articleLinkSelector: editSelector.trim(),
      });
      setEditingId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'خطا در ویرایش منبع');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async (source: SourceRecord) => {
    setDeletingId(source.id);
    try {
      await onDeleteSource(source.id, source.journalName);
      setConfirmDeleteId(null);
      if (editingId === source.id) {
        setEditingId(null);
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleCheckAllHealth = async () => {
    setCheckingAllHealth(true);
    setHealthCheckError(null);
    try {
      const report = await onCheckSourcesHealth({
        mode: healthMode,
        onlyEnabled: !includeDisabledInCheck,
      });
      setHealthReport(report);
      setPerSourceProbes((prev) => {
        const next = { ...prev };
        for (const item of report.results) {
          next[item.sourceId] = item;
        }
        return next;
      });
    } catch (err) {
      setHealthCheckError(err instanceof Error ? err.message : 'خطا در بررسی وضعیت دسترسی منابع');
    } finally {
      setCheckingAllHealth(false);
    }
  };

  const handleCheckSingleHealth = async (sourceId: number) => {
    setCheckingSourceId(sourceId);
    setHealthCheckError(null);
    try {
      const report = await onCheckSourcesHealth({
        sourceId,
        mode: healthMode,
      });
      if (report.results[0]) {
        setPerSourceProbes((prev) => ({
          ...prev,
          [sourceId]: report.results[0],
        }));
      }
    } catch (err) {
      setHealthCheckError(err instanceof Error ? err.message : 'خطا در تست اتصال منبع');
    } finally {
      setCheckingSourceId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Summary + Connectivity Check + Unlimited Custom Journal Action */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">مجلات و منابع تحت پایش</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {activeCount} منبع از {sources.length} منبع فعال است
              {customCount > 0 ? ` (${customCount} منبع دلخواه)` : ''} • بررسی خودکار کانال‌های{' '}
              <span className="ltr-text">API / RSS</span> هر{' '}
              <strong className="font-mono tabular-nums text-slate-700">{pollIntervalMinutes}</strong>{' '}
              دقیقه یک‌بار انجام می‌شود.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowAddForm((prev) => !prev);
              setCreateError(null);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            {showAddForm ? (
              <>
                <X className="w-4 h-4" aria-hidden="true" />
                <span>بستن فرم افزودن</span>
              </>
            ) : (
              <>
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>افزودن مجله / منبع علمی جدید</span>
              </>
            )}
          </button>
        </div>

        {/* Multi-Condition Source Connectivity Probe Bar */}
        <div className="pt-4 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <label htmlFor="health-check-mode" className="text-xs font-medium text-slate-700 shrink-0">
              شرایط تست دسترسی:
            </label>
            <select
              id="health-check-mode"
              value={healthMode}
              onChange={(e) => setHealthMode(e.target.value as HealthCheckConditionMode)}
              disabled={checkingAllHealth || checkingSourceId !== null}
              className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 min-w-[240px]"
            >
              {HEALTH_MODE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={includeDisabledInCheck}
                onChange={(e) => setIncludeDisabledInCheck(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              <span>شامل منابع غیرفعال</span>
            </label>
          </div>

          <button
            type="button"
            onClick={() => void handleCheckAllHealth()}
            disabled={checkingAllHealth || checkingSourceId !== null || sources.length === 0}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors shrink-0 cursor-pointer disabled:opacity-60"
          >
            {checkingAllHealth ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Activity className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>
              {checkingAllHealth ? 'در حال بررسی دسترسی کانال‌ها...' : 'بررسی باز بودن منابع'}
            </span>
          </button>
        </div>

        {healthCheckError && (
          <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
            {healthCheckError}
          </div>
        )}

        {healthReport && (
          <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-3.5 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-slate-800">
                نتیجه بررسی دسترسی ({HEALTH_MODE_OPTIONS.find((o) => o.value === healthReport.conditionMode)?.label})
              </div>
              <div className="text-[11px] text-slate-500">
                زمان بررسی: {formatUtcToTehranFriendly(healthReport.checkedAt, now)} (ایران)
                {healthReport.summary.avgLatencyMs !== null && (
                  <>
                    {' '}
                    • میانگین پاسخ:{' '}
                    <span className="font-mono ltr-text">{healthReport.summary.avgLatencyMs}ms</span>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium">
                کاملاً باز: {healthReport.summary.openSources}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-amber-50 text-amber-800 border border-amber-200 font-medium">
                دسترسی نسبی: {healthReport.summary.partialSources}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-rose-50 text-rose-800 border border-rose-200 font-medium">
                مسدودشده: {healthReport.summary.blockedSources}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 border border-slate-200 font-medium">
                غیرقابل دسترس: {healthReport.summary.unavailableSources}
              </span>
              <span className="text-[11px] text-slate-600 mr-auto">
                کانال‌های باز: <span className="ltr-text">API ({healthReport.summary.apiOpenCount})</span> •{' '}
                <span className="ltr-text">RSS ({healthReport.summary.rssOpenCount})</span> •{' '}
                <span className="ltr-text">HTML ({healthReport.summary.directHtmlOpenCount})</span>
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Inline Form to Add Unlimited Custom Journals / Feeds */}
      {showAddForm && (
        <section className="bg-white border border-teal-200 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">افزودن مجله یا منبع علمی دلخواه</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                می‌توانید به تعداد نامحدود مجلات جدید با <span className="ltr-text">ISSN</span>، فید{' '}
                <span className="ltr-text">RSS</span> یا نشانی وب اضافه کنید. در صورت ثبت{' '}
                <span className="ltr-text">ISSN</span>، پایش کامل از طریق{' '}
                <span className="ltr-text">PubMed / Crossref / Europe PMC</span> نیز فعال می‌شود.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="new-source-name" className="block text-xs font-medium text-slate-700 mb-1">
                نام مجله یا منبع علمی <span className="text-rose-600">*</span>
              </label>
              <input
                id="new-source-name"
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="مثلاً: NEJM Evidence یا BMJ Open"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="new-source-issn" className="block text-xs font-medium text-slate-700 mb-1">
                شناسه <span className="ltr-text">ISSN / eISSN</span> (توصیه‌شده برای پایش API)
              </label>
              <input
                id="new-source-issn"
                type="text"
                dir="ltr"
                value={newIssn}
                onChange={(e) => setNewIssn(e.target.value)}
                placeholder="2766-5526 یا 2044-6055"
                className="w-full px-3 py-2 text-sm font-mono ltr-text text-left border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="new-source-url" className="block text-xs font-medium text-slate-700 mb-1">
                نشانی صفحه مجله (URL - اختیاری)
              </label>
              <input
                id="new-source-url"
                type="url"
                dir="ltr"
                value={newWebsiteUrl}
                onChange={(e) => setNewWebsiteUrl(e.target.value)}
                placeholder="https://evidence.nejm.org/"
                className="w-full px-3 py-2 text-sm font-mono ltr-text text-left border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="new-source-rss" className="block text-xs font-medium text-slate-700 mb-1">
                نشانی فید <span className="ltr-text">RSS</span> رسمی (اختیاری)
              </label>
              <input
                id="new-source-rss"
                type="url"
                dir="ltr"
                value={newRssUrl}
                onChange={(e) => setNewRssUrl(e.target.value)}
                placeholder="https://example-journal.org/rss.xml"
                className="w-full px-3 py-2 text-sm font-mono ltr-text text-left border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="new-source-pubmed" className="block text-xs font-medium text-slate-700 mb-1">
                کوئری سفارشی <span className="ltr-text">PubMed</span> (اختیاری)
              </label>
              <input
                id="new-source-pubmed"
                type="text"
                dir="ltr"
                value={newPubmedQuery}
                onChange={(e) => setNewPubmedQuery(e.target.value)}
                placeholder='"NEJM Evid"[Journal]'
                className="w-full px-3 py-2 text-sm font-mono ltr-text text-left border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="new-source-selector" className="block text-xs font-medium text-slate-700 mb-1">
                انتخابگر لینک مقالات (<span className="ltr-text">CSS Selector</span>)
              </label>
              <input
                id="new-source-selector"
                type="text"
                dir="ltr"
                value={newSelector}
                onChange={(e) => setNewSelector(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono ltr-text text-left border border-slate-200 rounded-lg"
              />
            </div>

            <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newEnabled}
                  onChange={(e) => setNewEnabled(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                <span>بلافاصله در پایش خودکار فعال شود</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    resetAddForm();
                    setShowAddForm(false);
                  }}
                  className="px-3.5 py-2 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {creating ? 'در حال ثبت...' : 'افزودن منبع'}
                </button>
              </div>
            </div>

            {createError && (
              <div className="md:col-span-2 text-xs text-rose-700 font-medium">{createError}</div>
            )}
          </form>
        </section>
      )}

      {/* Journal List (9 Core Protected + Unlimited Custom Sources) */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100">
        {sources.map((source) => {
          const statusClasses = getEffectiveStatusClasses(source.effectiveMonitoringStatus);
          const friendlyStatus =
            SOURCE_FRIENDLY_STATUS_FA[source.effectiveMonitoringStatus] || 'فعال';
          const detailedStatus =
            SOURCE_DETAILED_STATUS_FA[source.effectiveMonitoringStatus] || friendlyStatus;
          const techOpen = Boolean(expandedTechIds[source.id]);
          const isToggling = togglingId === source.id;
          const isEditing = editingId === source.id;
          const isConfirmingDelete = confirmDeleteId === source.id;
          const isDeleting = deletingId === source.id;

          return (
            <div key={source.id} className="p-4 sm:px-6 sm:py-4">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                {/* Journal Name & Simple Status */}
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-sm font-bold text-slate-900 ltr-text">
                      {source.journalName}
                    </h3>
                    {source.isCustomSource && (
                      <span className="text-[11px] font-medium text-teal-700 bg-teal-50 px-2 py-0.5 rounded">
                        منبع دلخواه
                      </span>
                    )}
                    {typeof source.configJson.issn === 'string' && source.configJson.issn.trim() && (
                      <span className="text-[11px] font-mono text-slate-500 ltr-text">
                        ISSN: {source.configJson.issn}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${statusClasses.dot}`}
                        aria-hidden="true"
                      />
                      <span className={statusClasses.text}>{friendlyStatus}</span>
                    </span>

                    <span>
                      <span className="ltr-text font-medium text-slate-600">API</span>:{' '}
                      <strong className={getChannelStatusClass(source.primaryApiStatus)}>
                        {CHANNEL_STATUS_LABELS[source.primaryApiStatus]}
                      </strong>
                    </span>

                    <span>
                      <span className="ltr-text font-medium text-slate-600">RSS</span>:{' '}
                      <strong className={getChannelStatusClass(source.rssStatus)}>
                        {CHANNEL_STATUS_LABELS[source.rssStatus]}
                      </strong>
                    </span>

                    <span>
                      آخرین بررسی موفق:{' '}
                      <strong className="font-medium text-slate-700">
                        {formatUtcToTehranFriendly(source.lastSuccessfulScan, now)}
                      </strong>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 pt-0.5">
                    <span>
                      کل مقالات:{' '}
                      <strong className="font-mono tabular-nums font-semibold text-slate-800">
                        {source.discoveredCount}
                      </strong>
                    </span>
                    <span className="ltr-text">
                      API:{' '}
                      <strong className="font-mono tabular-nums text-slate-700">
                        {source.apiDiscoveredCount}
                      </strong>
                    </span>
                    <span className="ltr-text">
                      RSS:{' '}
                      <strong className="font-mono tabular-nums text-slate-700">
                        {source.rssDiscoveredCount}
                      </strong>
                    </span>
                    <span className="ltr-text">
                      Matched:{' '}
                      <strong className="font-mono tabular-nums text-emerald-700">
                        {source.matchedCount}
                      </strong>
                    </span>
                    <span className="ltr-text">
                      Unverified:{' '}
                      <strong className="font-mono tabular-nums text-slate-600">
                        {source.unverifiedCount}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Controls: Technical Details + Custom Edit/Delete + Enable/Disable Toggle */}
                <div className="flex flex-wrap items-center justify-between md:justify-end gap-3 shrink-0">
                  {source.isCustomSource && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => (isEditing ? setEditingId(null) : startEditing(source))}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isEditing ? 'بستن ویرایش' : 'ویرایش'}</span>
                      </button>

                      {isConfirmingDelete ? (
                        <div className="inline-flex items-center gap-1.5 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1">
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => void handleConfirmDelete(source)}
                            className="text-xs font-semibold text-rose-700 hover:text-rose-900 px-1.5 py-0.5 cursor-pointer disabled:opacity-60"
                          >
                            {isDeleting ? '...' : 'تأیید حذف'}
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => setConfirmDeleteId(null)}
                            className="text-xs text-slate-600 hover:text-slate-900 px-1.5 py-0.5 cursor-pointer"
                          >
                            انصراف
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(source.id)}
                          aria-label={`حذف ${source.journalName}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:text-rose-900 bg-rose-50/70 hover:bg-rose-100 border border-rose-200 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>حذف</span>
                        </button>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    aria-label={`تست دسترسی ${source.journalName}`}
                    disabled={checkingAllHealth || checkingSourceId === source.id}
                    onClick={() => void handleCheckSingleHealth(source.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50/70 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {checkingSourceId === source.id ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{checkingSourceId === source.id ? 'در حال تست...' : 'تست دسترسی'}</span>
                  </button>

                  <button
                    type="button"
                    aria-expanded={techOpen}
                    onClick={() => toggleTech(source.id)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
                  >
                    <span>جزئیات فنی</span>
                    {techOpen ? (
                      <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={source.enabled}
                    aria-label={`تغییر وضعیت پایش ${source.journalName}`}
                    disabled={isToggling}
                    onClick={() => void handleToggle(source)}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
                      source.enabled
                        ? 'bg-emerald-50/70 text-emerald-800 border-emerald-200 hover:bg-emerald-100/70'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        source.enabled ? 'bg-emerald-600' : 'bg-slate-400'
                      }`}
                      aria-hidden="true"
                    />
                    <span>{source.enabled ? 'فعال' : 'غیرفعال'}</span>
                  </button>
                </div>
              </div>

              {/* Per-Source Live Connectivity Probe Breakdown */}
              {perSourceProbes[source.id] && (
                <div className="mt-3 pt-3 border-t border-slate-100 flex flex-col gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    {(() => {
                      const badge = getProbeOverallBadge(perSourceProbes[source.id].overallStatus);
                      return (
                        <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${badge.classes}`}>
                          {badge.label}
                        </span>
                      );
                    })()}
                    <span className="text-[11px] text-slate-600">
                      مسیر فعال پیشنهادی:{' '}
                      <strong className="text-slate-800">{perSourceProbes[source.id].recommendedChannel}</strong>
                    </span>
                    {perSourceProbes[source.id].avgLatencyMs !== null && (
                      <span className="text-[11px] font-mono text-slate-500 ltr-text">
                        avg {perSourceProbes[source.id].avgLatencyMs}ms
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {perSourceProbes[source.id].channels.map((ch, idx) => (
                      <span
                        key={`${ch.name}-${idx}`}
                        title={ch.detail}
                        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] ${getProbeChannelChipClasses(ch.status)}`}
                      >
                        <span className="font-medium ltr-text">{ch.name}</span>
                        <span>• {CHANNEL_STATUS_LABELS[ch.status]}</span>
                        {ch.httpStatus && (
                          <span className="font-mono ltr-text opacity-80">({ch.httpStatus})</span>
                        )}
                        {ch.latencyMs > 0 && (
                          <span className="font-mono ltr-text opacity-75">{ch.latencyMs}ms</span>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Inline Edit Form for Custom Sources */}
              {isEditing && source.isCustomSource && (
                <form
                  onSubmit={(e) => void handleEditSubmit(e, source.id)}
                  className="mt-4 pt-4 border-t border-slate-200 bg-slate-50/60 rounded-lg p-4 grid grid-cols-1 md:grid-cols-2 gap-3"
                >
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      نام مجله
                    </label>
                    <input
                      type="text"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      شناسه <span className="ltr-text">ISSN / eISSN</span>
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={editIssn}
                      onChange={(e) => setEditIssn(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs font-mono ltr-text text-left bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      نشانی صفحه مجله (URL)
                    </label>
                    <input
                      type="url"
                      dir="ltr"
                      value={editWebsiteUrl}
                      onChange={(e) => setEditWebsiteUrl(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs font-mono ltr-text text-left bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      نشانی فید RSS
                    </label>
                    <input
                      type="url"
                      dir="ltr"
                      value={editRssUrl}
                      onChange={(e) => setEditRssUrl(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs font-mono ltr-text text-left bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      کوئری سفارشی <span className="ltr-text">PubMed</span>
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={editPubmedQuery}
                      onChange={(e) => setEditPubmedQuery(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs font-mono ltr-text text-left bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      انتخابگر CSS لینک مقالات
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={editSelector}
                      onChange={(e) => setEditSelector(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs font-mono ltr-text text-left bg-white border border-slate-200 rounded-lg"
                    />
                  </div>

                  {editError && (
                    <div className="md:col-span-2 text-xs text-rose-700 font-medium">{editError}</div>
                  )}

                  <div className="md:col-span-2 flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="px-3 py-1.5 text-xs text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg cursor-pointer"
                    >
                      انصراف
                    </button>
                    <button
                      type="submit"
                      disabled={savingEdit}
                      className="px-4 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg cursor-pointer"
                    >
                      {savingEdit ? 'در حال ذخیره...' : 'ذخیره تغییرات'}
                    </button>
                  </div>
                </form>
              )}

              {/* Collapsible Technical Details (Hidden by Default) */}
              {techOpen && (
                <div className="mt-4 pt-3.5 border-t border-slate-100 bg-slate-50/70 rounded-lg p-4 space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div>
                      <div className="text-slate-500">وضعیت دقیق کانال</div>
                      <div className="font-medium text-slate-800 mt-0.5">{detailedStatus}</div>
                    </div>

                    <div>
                      <div className="text-slate-500">کانال فعال دریافت داده</div>
                      <div className="font-mono font-medium text-slate-800 mt-0.5 ltr-text text-right">
                        {source.activeRetrievalMethod
                          ? RETRIEVAL_METHOD_LABELS[source.activeRetrievalMethod] ||
                            source.activeRetrievalMethod
                          : '—'}
                      </div>
                    </div>

                    <div>
                      <div className="text-slate-500">تأیید تاریخ از صفحه ناشر</div>
                      <div className="font-medium text-slate-800 mt-0.5">
                        {source.publisherDateVerifiable
                          ? 'در دسترس'
                          : 'محدود (تاریخ‌های جایگزین جداگانه ثبت می‌شوند)'}
                      </div>
                    </div>

                    <div>
                      <div className="text-slate-500">
                        آخرین بررسی <span className="ltr-text">API</span> (ایران)
                      </div>
                      <div className="font-medium text-slate-800 mt-0.5">
                        {formatUtcToTehranFriendly(source.lastApiCheck, now)}
                      </div>
                    </div>

                    <div>
                      <div className="text-slate-500">
                        آخرین بررسی <span className="ltr-text">RSS</span> (ایران)
                      </div>
                      <div className="font-medium text-slate-800 mt-0.5">
                        {formatUtcToTehranFriendly(source.lastRssCheck, now)}
                      </div>
                    </div>

                    <div>
                      <div className="text-slate-500">دسترسی مستقیم (Publisher Page)</div>
                      <div className={`mt-0.5 ${getChannelStatusClass(source.directAccessStatus)}`}>
                        {CHANNEL_STATUS_LABELS[source.directAccessStatus]}
                      </div>
                    </div>

                    <div>
                      <div className="text-slate-500">کانال پشتیبان (RSS / API)</div>
                      <div className={`mt-0.5 ${getChannelStatusClass(source.fallbackAccessStatus)}`}>
                        {CHANNEL_STATUS_LABELS[source.fallbackAccessStatus]}
                      </div>
                    </div>

                    {isSafeExternalUrl(source.websiteUrl) && (
                      <div>
                        <div className="text-slate-500">نشانی منبع</div>
                        <a
                          href={source.websiteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-teal-700 hover:text-teal-900 mt-0.5 ltr-text break-words max-w-full"
                        >
                          <span>{source.websiteUrl}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                        </a>
                      </div>
                    )}
                  </div>

                  {source.channelDiagnostics.length > 0 && (
                    <div className="pt-2 border-t border-slate-200/70 space-y-1.5">
                      <div className="font-medium text-slate-700">گزارش کانال‌های آزمایش‌شده:</div>
                      <ul className="space-y-1 text-[11px] text-slate-600">
                        {source.channelDiagnostics.map((diag, idx) => (
                          <li key={`${diag.channel}-${idx}`} className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-semibold text-slate-800 ltr-text">
                              {diag.channel}
                            </span>
                            <span className={getChannelStatusClass(diag.status)}>
                              ({CHANNEL_STATUS_LABELS[diag.status]})
                            </span>
                            <span className="text-slate-500 ltr-text">{diag.detail}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {source.lastError && (
                    <div className="pt-2 border-t border-slate-200/70 text-[11px] text-amber-800">
                      آخرین یادداشت فنی: <span className="ltr-text">{source.lastError}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
};
