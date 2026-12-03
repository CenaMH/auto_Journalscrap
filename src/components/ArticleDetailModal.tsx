import React, { useEffect, useState } from 'react';
import {
  ArticleDetailDTO,
  DetectionBasis,
  ReviewCategory,
  SystematicReviewStatus,
} from '../../shared/types';
import {
  BASIS_LABELS,
  CATEGORY_LABELS,
  DATE_VERIFICATION_LABELS,
  RETRIEVAL_METHOD_LABELS,
  SCIENTIFIC_TERMS,
  SR_STATUS_LABELS,
  TIMING_LABELS,
  VERIFICATION_STATE_LABELS,
} from '../../shared/terminology';
import {
  computeTimeSincePublication,
  formatFirstDetectedRelative,
  formatUtcToTehranDateTime,
  formatUtcToTehranFriendly,
} from '../utils/time';
import {
  getDateVerificationTextClass,
  getSrStatusDotClass,
  getSrStatusTextClass,
  getTimingTextClass,
  getVerificationStateClasses,
  isSafeExternalUrl,
} from '../utils/formatters';
import { ChevronDown, ChevronUp, ExternalLink, X } from 'lucide-react';

interface ArticleDetailModalProps {
  article: ArticleDetailDTO | null;
  loading: boolean;
  now: Date;
  onClose: () => void;
  onSaveOverride: (payload: {
    systematicReviewStatus: SystematicReviewStatus;
    detectedCategories: ReviewCategory[];
    note: string;
  }) => Promise<void>;
}

export const ArticleDetailModal: React.FC<ArticleDetailModalProps> = ({
  article,
  loading,
  now,
  onClose,
  onSaveOverride,
}) => {
  const [selectedStatus, setSelectedStatus] = useState<SystematicReviewStatus>(
    SystematicReviewStatus.MANUAL_REVIEW_REQUIRED
  );
  const [selectedCategories, setSelectedCategories] = useState<ReviewCategory[]>([]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showTechnicalAudit, setShowTechnicalAudit] = useState(false);

  useEffect(() => {
    if (article) {
      setSelectedStatus(article.effectiveSystematicReviewStatus);
      setSelectedCategories(article.effectiveDetectedCategories);
      setNote(article.manualOverrideNote || '');
      setSaveMessage(null);
      setSaveError(null);
      setShowTechnicalAudit(false);
    }
  }, [article]);

  if (!article && !loading) return null;

  const toggleCategory = (cat: ReviewCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      await onSaveOverride({
        systematicReviewStatus: selectedStatus,
        detectedCategories: selectedCategories,
        note,
      });
      setSaveMessage(
        'طبقه‌بندی دستی با موفقیت ذخیره شد. طبقه‌بندی اولیه سیستم در تاریخچه نگهداری می‌شود.'
      );
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'خطا در ذخیره اصلاح دستی');
    } finally {
      setSaving(false);
    }
  };

  const timeSince = article ? computeTimeSincePublication(article, now) : null;
  const firstDetectedRel = article
    ? formatFirstDetectedRelative(article.firstObservedAt, now)
    : null;
  const publisherUrl = article ? article.originalPublisherUrl || article.canonicalUrl : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="article-detail-title"
      className="fixed inset-0 z-50 bg-slate-900/45 flex justify-end"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl bg-white h-full overflow-y-auto border-r border-slate-200 flex flex-col">
        {/* Sticky Top Header */}
        <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-5 sm:px-6 py-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs text-slate-500">جزئیات مقاله علمی</div>
            <h2
              id="article-detail-title"
              className="text-sm sm:text-base font-bold text-slate-900 truncate ltr-text text-right"
            >
              {loading || !article ? 'در حال بارگذاری...' : article.journal}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {article && isSafeExternalUrl(publisherUrl) && (
              <a
                href={publisherUrl!}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors ltr-text"
              >
                <span>Open Article</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="بستن جزئیات مقاله"
              className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {loading || !article ? (
          <div className="p-6 space-y-4">
            <div className="h-7 bg-slate-100 rounded animate-pulse" />
            <div className="h-24 bg-slate-100 rounded animate-pulse" />
            <div className="h-44 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : (
          <div className="p-5 sm:p-6 space-y-7">
            {/* SECTION 1: Article Information */}
            <section className="space-y-3 pb-6 border-b border-slate-200">
              <div className="text-xs font-semibold text-slate-500">۱. اطلاعات مقاله</div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 leading-snug ltr-text text-left">
                {article.title}
              </h3>
              {article.subtitle && (
                <p className="text-sm text-slate-600 ltr-text text-left">{article.subtitle}</p>
              )}

              {article.authors.length > 0 && (
                <div className="text-xs text-slate-600 ltr-text text-left leading-relaxed">
                  <span className="font-medium text-slate-700">Authors: </span>
                  {article.authors.join(', ')}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs text-slate-600">
                <div>
                  <span className="text-slate-500">مجله: </span>
                  <strong className="font-semibold text-slate-900 ltr-text">{article.journal}</strong>
                </div>

                {article.doi && (
                  <div className="font-mono ltr-text">
                    <span className="text-slate-500">{SCIENTIFIC_TERMS.DOI}: </span>
                    <span className="text-slate-800">{article.doi}</span>
                  </div>
                )}

                {article.pmid && (
                  <div className="font-mono ltr-text">
                    <span className="text-slate-500">{SCIENTIFIC_TERMS.PMID}: </span>
                    <span className="text-slate-800">{article.pmid}</span>
                  </div>
                )}

                {article.pmcid && (
                  <div className="font-mono ltr-text">
                    <span className="text-slate-500">{SCIENTIFIC_TERMS.PMCID}: </span>
                    <span className="text-slate-800">{article.pmcid}</span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <span className="text-slate-500">
                  نوع مقاله (<span className="ltr-text">{SCIENTIFIC_TERMS.ARTICLE_TYPE}</span>):
                </span>
                {article.effectiveDetectedCategories.length > 0 ? (
                  article.effectiveDetectedCategories.map((cat) => (
                    <span
                      key={cat}
                      className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-800 font-medium ltr-text"
                    >
                      {CATEGORY_LABELS[cat] || cat}
                    </span>
                  ))
                ) : (
                  <span className="text-slate-700 ltr-text">{article.articleType || '—'}</span>
                )}
                {article.articleType && (
                  <span className="text-slate-400 text-[11px] ltr-text">
                    (Publisher label: {article.articleType})
                  </span>
                )}
              </div>
            </section>

            {/* SECTION 2: Publication Information */}
            <section className="space-y-4 pb-6 border-b border-slate-200">
              <div className="text-xs font-semibold text-slate-500">۲. اطلاعات انتشار و زمان‌بندی</div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="bg-slate-50/70 border border-slate-200/80 rounded-lg p-3.5 space-y-2">
                  <div className="text-slate-500 font-medium">
                    تاریخ انتشار ناشر (<span className="ltr-text">{SCIENTIFIC_TERMS.PUBLISHER_PUBLICATION_DATE}</span>)
                  </div>
                  {article.publisherPubDate ? (
                    <div className="text-sm font-semibold text-slate-900 font-mono tabular-nums ltr-text text-right">
                      {article.publisherPubDate}
                    </div>
                  ) : (
                    <div className="text-xs font-medium text-slate-600">
                      ناموجود در صفحه ناشر
                    </div>
                  )}
                  {article.publisherPubDateLabel && (
                    <div className="text-slate-600">
                      برچسب ناشر: <span className="font-medium ltr-text">{article.publisherPubDateLabel}</span>
                    </div>
                  )}
                  <div className="text-slate-600">
                    ساعت دقیق انتشار:{' '}
                    {article.publisherPubHasTime && article.publisherPubTimestamp ? (
                      <span className="font-mono tabular-nums text-slate-900 ltr-text inline-block">
                        {formatUtcToTehranDateTime(article.publisherPubTimestamp)} (ایران)
                      </span>
                    ) : (
                      <span className="text-slate-500 ltr-text">Exact publication time unavailable</span>
                    )}
                  </div>
                  {timeSince && (
                    <div className="pt-1 border-t border-slate-200/70">
                      <span className="text-slate-500">فاصله از انتشار: </span>
                      {timeSince.isReliable && timeSince.publishedAgoLabel ? (
                        <span className="font-semibold text-teal-800 ltr-text">
                          {timeSince.publishedAgoLabel}
                        </span>
                      ) : (
                        <span className="text-slate-600 ltr-text">
                          {timeSince.uncertaintyMessage}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="bg-slate-50/70 border border-slate-200/80 rounded-lg p-3.5 space-y-2">
                  <div className="text-slate-500 font-medium">
                    زمان اولین مشاهده (<span className="ltr-text">{SCIENTIFIC_TERMS.FIRST_DETECTED}</span>)
                  </div>
                  <div className="text-sm font-semibold text-slate-900">
                    {formatUtcToTehranFriendly(article.firstObservedAt, now)}{' '}
                    <span className="text-xs font-normal text-slate-500">(ایران)</span>
                  </div>
                  {firstDetectedRel && (
                    <div className="text-slate-500 ltr-text text-right">{firstDetectedRel}</div>
                  )}
                  <div className={`pt-1 border-t border-slate-200/70 font-medium ${getTimingTextClass(article.timingClassification)}`}>
                    {TIMING_LABELS[article.timingClassification]}
                  </div>
                </div>
              </div>

              {(article.rssPubDate ||
                article.pubmedPubDate ||
                article.crossrefPubDate ||
                article.apiIndexedAt ||
                article.rssEntryTimestamp) && (
                <div className="text-xs text-slate-600 bg-white border border-slate-200 rounded-lg p-3 space-y-1.5">
                  <div className="font-medium text-slate-700">
                    زمان‌بندی کانال‌های <span className="ltr-text">API / RSS</span> (جدا از{' '}
                    <span className="ltr-text">{SCIENTIFIC_TERMS.PUBLISHER_PUBLICATION_DATE}</span>):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 font-mono text-[11px] ltr-text text-left">
                    {article.apiIndexedAt && (
                      <div>
                        <span className="text-slate-500">{SCIENTIFIC_TERMS.API_INDEXED_AT}: </span>
                        <span className="text-slate-800">
                          {formatUtcToTehranDateTime(article.apiIndexedAt)} (IR)
                        </span>
                      </div>
                    )}
                    {article.rssEntryTimestamp && (
                      <div>
                        <span className="text-slate-500">{SCIENTIFIC_TERMS.RSS_TIMESTAMP}: </span>
                        <span className="text-slate-800">
                          {formatUtcToTehranDateTime(article.rssEntryTimestamp)} (IR)
                        </span>
                      </div>
                    )}
                    {article.rssPubDate && <div>RSS Date: {article.rssPubDate}</div>}
                    {article.pubmedPubDate && <div>PubMed / Europe PMC Date: {article.pubmedPubDate}</div>}
                    {article.crossrefPubDate && <div>Crossref Date: {article.crossrefPubDate}</div>}
                  </div>
                </div>
              )}
            </section>

            {/* SECTION 3: Abstract */}
            <section className="space-y-2.5 pb-6 border-b border-slate-200">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-500">
                  ۳. <span className="ltr-text">{SCIENTIFIC_TERMS.ABSTRACT}</span>
                </div>
                {article.abstractSource && (
                  <span className="text-[11px] text-slate-500 ltr-text">
                    Source: {article.abstractSource}
                  </span>
                )}
              </div>

              {article.abstract ? (
                <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-line ltr-text text-left bg-slate-50 p-4 rounded-lg border border-slate-200/80">
                  {article.abstract}
                </p>
              ) : (
                <p className="text-xs text-amber-800 bg-amber-50/70 p-3.5 rounded-lg border border-amber-200/80">
                  <span className="ltr-text font-medium">{SCIENTIFIC_TERMS.ABSTRACT}</span> مقاله در دسترس نبود (
                  {article.abstractFailureReason || 'درج‌نشده در منبع'}).
                </p>
              )}
            </section>

            {/* SECTION 4: Classification & Manual Review */}
            <section className="space-y-4 pb-6 border-b border-slate-200">
              <div className="text-xs font-semibold text-slate-500">۴. طبقه‌بندی علمی و ارزیابی</div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="space-y-1.5">
                  <div className="text-slate-500">وضعیت نهایی</div>
                  <div className="inline-flex items-center gap-2 text-sm">
                    <span
                      className={`w-2.5 h-2.5 rounded-full ${getSrStatusDotClass(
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
                    {article.isFlagged && (
                      <span className="text-xs font-medium text-teal-800 ltr-text">
                        · {SCIENTIFIC_TERMS.FLAGGED}
                      </span>
                    )}
                  </div>
                  <div className="text-slate-500">
                    میزان اطمینان مدل:{' '}
                    <span className="font-mono tabular-nums font-medium text-slate-800">
                      {Math.round(article.classificationConfidence * 100)}%
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-slate-500">مبنای تشخیص</div>
                  <div className="text-slate-800 font-medium ltr-text text-right">
                    {article.detectionBases.length > 0
                      ? article.detectionBases.map((b) => BASIS_LABELS[b] || b).join(' · ')
                      : '—'}
                  </div>
                  <div className="text-slate-500">
                    ارزیابی اولیه سیستم:{' '}
                    <span className="font-medium text-slate-700 ltr-text">
                      {SR_STATUS_LABELS[article.systematicReviewStatus]}
                    </span>
                  </div>
                </div>
              </div>

              <div className="text-xs text-slate-700 leading-relaxed bg-slate-50 p-3.5 rounded-lg border border-slate-200/80">
                <span className="font-semibold text-slate-900">توضیح ارزیابی: </span>
                {article.classificationExplanation}
              </div>

              {article.methodologicalIndicators.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-800">
                    شواهد روش‌شناختی در <span className="ltr-text">{SCIENTIFIC_TERMS.ABSTRACT}</span>:
                  </div>
                  <ul className="space-y-2 text-xs">
                    {article.methodologicalIndicators.map((ind, idx) => (
                      <li
                        key={`${ind.category}-${idx}`}
                        className="p-3 bg-slate-50 rounded-lg border border-slate-200/70"
                      >
                        <div className="font-medium text-slate-900">{ind.indicator}</div>
                        <div className="text-slate-600 mt-1 ltr-text text-left">
                          "{ind.matchedSentence}"
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Manual Classification Override */}
              <form
                onSubmit={handleSubmit}
                className="pt-4 border-t border-slate-100 space-y-4"
              >
                <div>
                  <h4 className="text-xs font-bold text-slate-900">اصلاح دستی طبقه‌بندی</h4>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    در صورت نیاز می‌توانید وضعیت یا دسته‌های علمی این مقاله را اصلاح کنید. طبقه‌بندی اولیه سیستم برای ممیزی حفظ می‌شود.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="manual-sr-status"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      وضعیت نهایی
                    </label>
                    <select
                      id="manual-sr-status"
                      value={selectedStatus}
                      onChange={(e) => setSelectedStatus(e.target.value as SystematicReviewStatus)}
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white ltr-text text-left"
                    >
                      {Object.values(SystematicReviewStatus).map((st) => (
                        <option key={st} value={st}>
                          {SR_STATUS_LABELS[st]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="manual-note"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      یادداشت پژوهشگر (اختیاری)
                    </label>
                    <input
                      id="manual-note"
                      type="text"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="توضیح کوتاه درباره علت تغییر..."
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-slate-700 mb-2">
                    دسته‌های علمی (<span className="ltr-text">{SCIENTIFIC_TERMS.ARTICLE_TYPE}</span>)
                  </div>
                  <div className="flex flex-wrap gap-1.5 ltr-text justify-end">
                    {Object.values(ReviewCategory).map((cat) => {
                      const active = selectedCategories.includes(cat);
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => toggleCategory(cat)}
                          className={`px-2.5 py-1.5 text-xs rounded-lg border transition-colors cursor-pointer ${
                            active
                              ? 'bg-teal-50 text-teal-900 border-teal-300 font-medium'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {CATEGORY_LABELS[cat]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {saveMessage && <div className="text-xs text-emerald-700 font-medium">{saveMessage}</div>}
                {saveError && <div className="text-xs text-rose-700 font-medium">{saveError}</div>}

                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {saving ? 'در حال ذخیره...' : 'ذخیره تغییرات طبقه‌بندی'}
                </button>
              </form>
            </section>

            {/* SECTION 5: Source, Verification State & Source History */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-500">۵. منبع و اعتبارسنجی</div>
                <span
                  className={`inline-block px-2 py-0.5 rounded border text-[11px] font-medium ltr-text ${getVerificationStateClasses(
                    article.verificationState
                  )}`}
                >
                  {VERIFICATION_STATE_LABELS[article.verificationState] || article.verificationState}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-slate-500">کانال اولیه کشف: </span>
                  <span className="font-medium text-slate-800 ltr-text">
                    {article.apiProvider ||
                      (article.retrievalMethod
                        ? RETRIEVAL_METHOD_LABELS[article.retrievalMethod] || article.retrievalMethod
                        : article.discoverySource || '—')}
                  </span>
                </div>

                <div>
                  <span className="text-slate-500">تأیید تاریخ ناشر: </span>
                  <span className={getDateVerificationTextClass(article.dateVerificationStatus)}>
                    {DATE_VERIFICATION_LABELS[article.dateVerificationStatus]}
                  </span>
                </div>
              </div>

              {article.metadataConflicts.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-1.5 text-xs">
                  <div className="font-semibold text-amber-900">
                    اختلاف متادیتا بین منابع (<span className="ltr-text">Source Metadata Conflict</span>)
                  </div>
                  <ul className="space-y-1 text-[11px] text-amber-900 ltr-text text-left">
                    {article.metadataConflicts.map((c, idx) => (
                      <li key={`${c.field}-${idx}`}>
                        <strong>{c.field}:</strong> "{c.existingValue}" ({c.existingSource}) vs "
                        {c.incomingValue}" ({c.incomingSource})
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Source History (API + RSS Cross-Verification Trail) */}
              {article.sourceHistory.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700">
                    تاریخچه منابع کشف و تطبیق (<span className="ltr-text">{SCIENTIFIC_TERMS.SOURCE_HISTORY}</span>)
                  </div>
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 bg-white">
                    {article.sourceHistory.map((src) => (
                      <div
                        key={src.id}
                        className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px] font-semibold ltr-text">
                            {src.sourceType}
                          </span>
                          <span className="font-medium text-slate-900 ltr-text">
                            {src.providerName}
                          </span>
                          {src.doiObserved && (
                            <span className="font-mono text-[11px] text-slate-500 ltr-text">
                              DOI: {src.doiObserved}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono tabular-nums ltr-text">
                          {formatUtcToTehranDateTime(src.discoveredAt)} (IR)
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <button
                type="button"
                aria-expanded={showTechnicalAudit}
                onClick={() => setShowTechnicalAudit((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 pt-1 cursor-pointer"
              >
                <span>جزئیات فنی، شواهد عبارتی و تاریخچه مشاهدات</span>
                {showTechnicalAudit ? (
                  <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>

              {showTechnicalAudit && (
                <div className="space-y-4 bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs">
                  {article.evidence.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-semibold text-slate-800">عبارات تطبیق‌یافته:</div>
                      <ul className="space-y-1 text-slate-600">
                        {article.evidence.map((ev) => (
                          <li key={ev.id} className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-slate-900 ltr-text">
                              {ev.detectedCategory
                                ? CATEGORY_LABELS[ev.detectedCategory as ReviewCategory] ||
                                  ev.detectedCategory
                                : 'General'}
                            </span>
                            <span>·</span>
                            <span className="ltr-text">
                              {BASIS_LABELS[ev.detectionBasis as DetectionBasis] || ev.detectionBasis}
                            </span>
                            {ev.matchedPhrase && (
                              <span className="font-mono text-teal-800 ltr-text">
                                "{ev.matchedPhrase}"
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {article.observations.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-slate-200">
                      <div className="font-semibold text-slate-800">تاریخچه مشاهدات در اسکن‌ها:</div>
                      <div className="space-y-1">
                        {article.observations.map((obs) => (
                          <div
                            key={obs.id}
                            className="flex flex-wrap items-center justify-between gap-2 text-slate-600"
                          >
                            <span className="ltr-text">{obs.sourceName}</span>
                            <span className="font-mono tabular-nums ltr-text">
                              {formatUtcToTehranDateTime(obs.observedAt)} (IR)
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {article.classificationAudit.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-slate-200">
                      <div className="font-semibold text-slate-800">تاریخچه تغییرات طبقه‌بندی:</div>
                      {article.classificationAudit.map((item) => (
                        <div key={item.id} className="text-slate-600 space-y-0.5">
                          <div className="flex flex-wrap justify-between gap-2">
                            <span className="ltr-text">
                              {SR_STATUS_LABELS[item.previousStatus as SystematicReviewStatus] ||
                                item.previousStatus}{' '}
                              →{' '}
                              {SR_STATUS_LABELS[item.newStatus as SystematicReviewStatus] ||
                                item.newStatus}
                            </span>
                            <span className="font-mono ltr-text">
                              {formatUtcToTehranDateTime(item.createdAt)}
                            </span>
                          </div>
                          {item.note && <div className="text-slate-500">یادداشت: {item.note}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
