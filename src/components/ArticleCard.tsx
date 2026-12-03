import React from 'react';
import {
  ArticleSummaryDTO,
  SystematicReviewStatus,
  TimingClassification,
} from '../../shared/types';
import {
  CATEGORY_LABELS,
  SCIENTIFIC_TERMS,
  SR_STATUS_LABELS,
  VERIFICATION_STATE_SHORT_LABELS,
} from '../../shared/terminology';
import {
  computeTimeSincePublication,
  formatFirstDetectedRelative,
  formatUtcToTehranFriendly,
  getEffectivePublicationDate,
} from '../utils/time';
import {
  getSrStatusDotClass,
  getSrStatusTextClass,
  getVerificationStateClasses,
  isSafeExternalUrl,
} from '../utils/formatters';
import { AlertTriangle, CheckCircle2, ExternalLink, ChevronLeft } from 'lucide-react';

interface ArticleCardProps {
  article: ArticleSummaryDTO;
  now: Date;
  onOpenDetail: (id: number) => void;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: number) => void;
}

export const ArticleCard: React.FC<ArticleCardProps> = ({
  article,
  now,
  onOpenDetail,
  selectable = false,
  selected = false,
  onToggleSelect,
}) => {
  const timeSince = computeTimeSincePublication(article, now);
  const effectivePub = getEffectivePublicationDate(article);
  const firstDetectedRel = formatFirstDetectedRelative(article.firstObservedAt, now);
  const firstDetectedTehran = formatUtcToTehranFriendly(article.firstObservedAt, now);
  const publisherUrl = article.originalPublisherUrl || article.canonicalUrl;
  const dateConflict = article.metadataConflicts.find((c) => c.field === 'publication_date');

  const isConfirmed =
    article.effectiveSystematicReviewStatus === SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED;
  const isManual =
    article.effectiveSystematicReviewStatus === SystematicReviewStatus.MANUAL_REVIEW_REQUIRED;

  return (
    <article
      className={`bg-white border rounded-xl p-4 sm:p-5 transition-colors ${
        selected
          ? 'border-teal-500 ring-1 ring-teal-200 bg-teal-50/15'
          : 'border-slate-200 hover:border-slate-300'
      }`}
    >
      {/* Top Row: Optional Checkbox + Journal + Classification Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {selectable && onToggleSelect && (
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect(article.id)}
              aria-label={`انتخاب مقاله ${article.title}`}
              className="w-4 h-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600 cursor-pointer ml-0.5"
            />
          )}
          <span className="font-semibold text-slate-800 ltr-text">{article.journal}</span>
          {article.isFlagged && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="text-[11px] font-medium text-teal-800 ltr-text">
                {SCIENTIFIC_TERMS.FLAGGED}
              </span>
            </>
          )}
          <span
            className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-medium ltr-text ${getVerificationStateClasses(
              article.verificationState
            )}`}
          >
            {VERIFICATION_STATE_SHORT_LABELS[article.verificationState] || article.verificationState}
          </span>
          {article.timingClassification === TimingClassification.OUTSIDE_WINDOW && (
            <span className="inline-block px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-[10px] font-medium text-slate-600 ltr-text">
              Outside 23h 59m Window
            </span>
          )}
          {article.hasManualOverride && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="text-[11px] text-slate-500">بازبینی‌شده</span>
            </>
          )}
        </div>

        <div className="inline-flex items-center gap-1.5 text-xs shrink-0">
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
      </div>

      {/* Clickable English Title */}
      <div className="mb-3">
        <button
          type="button"
          onClick={() => onOpenDetail(article.id)}
          className="text-left w-full text-[15px] sm:text-base font-semibold text-slate-900 hover:text-teal-800 leading-snug ltr-text transition-colors cursor-pointer"
        >
          {article.title}
        </button>
        {article.subtitle && (
          <p className="text-xs text-slate-500 mt-1 ltr-text text-left line-clamp-1">
            {article.subtitle}
          </p>
        )}
      </div>

      {/* Article Type (English Scientific Categories) */}
      <div className="flex flex-wrap items-center gap-1.5 mb-3.5 text-xs">
        <span className="text-slate-500 ml-1">نوع مقاله:</span>
        {article.effectiveDetectedCategories.length > 0 ? (
          article.effectiveDetectedCategories.map((cat) => (
            <span
              key={cat}
              className={`inline-block px-2 py-0.5 rounded border text-[11px] font-medium ltr-text ${
                isConfirmed
                  ? 'bg-emerald-50/70 border-emerald-200/80 text-emerald-900'
                  : isManual
                    ? 'bg-amber-50/70 border-amber-200/80 text-amber-900'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              {CATEGORY_LABELS[cat] || cat}
            </span>
          ))
        ) : (
          <span className="text-slate-500 ltr-text">
            {article.articleType || 'Unclassified'}
          </span>
        )}
      </div>

      {/* Temporal Metadata Grid & Actions */}
      <div className="pt-3 border-t border-slate-100 flex flex-col md:flex-row md:items-center md:justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-600">
          {/* Verified Consensus Publication Date */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-500">تاریخ انتشار:</span>
            {effectivePub ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="font-mono tabular-nums font-semibold text-slate-900 ltr-text">
                  {effectivePub.date}
                </span>
                {effectivePub.agreeingCount >= 2 ? (
                  <span
                    className="inline-flex items-center gap-0.5 text-[11px] text-emerald-700"
                    title="تاریخ انتشار در چند منبع علمی تطبیق داده شده است"
                  >
                    <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>تطبیق {effectivePub.agreeingCount} منبع</span>
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500 ltr-text">
                    ({effectivePub.source})
                  </span>
                )}
                {dateConflict && (
                  <span
                    className="inline-flex items-center gap-0.5 text-[11px] text-amber-700"
                    title={dateConflict.note || 'اختلاف تاریخ انتشار بین منابع'}
                  >
                    <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>اختلاف منبع</span>
                  </span>
                )}
              </span>
            ) : (
              <span className="text-slate-500">ناموجود</span>
            )}
          </div>

          <span className="text-slate-300 hidden sm:inline" aria-hidden="true">|</span>

          {/* Strict Time Since Publication */}
          <div className="flex items-center gap-1.5">
            {timeSince.isReliable && timeSince.publishedAgoLabel ? (
              <span className="font-medium text-teal-800 ltr-text">
                {timeSince.publishedAgoLabel}
              </span>
            ) : (
              <span className="text-slate-500 ltr-text">
                {timeSince.uncertaintyMessage}
              </span>
            )}
          </div>

          <span className="text-slate-300 hidden sm:inline" aria-hidden="true">|</span>

          {/* First Detected (Iran Time — clearly separate from Published) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-500">زمان اولین مشاهده:</span>
            <span className="font-medium text-slate-800">{firstDetectedTehran}</span>
            <span className="text-slate-500">(ایران)</span>
            {firstDetectedRel && (
              <span className="text-[11px] text-slate-500 ltr-text">
                ({firstDetectedRel})
              </span>
            )}
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-3 shrink-0 self-end md:self-auto">
          <button
            type="button"
            onClick={() => onOpenDetail(article.id)}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 transition-colors cursor-pointer"
          >
            <span>مشاهده جزئیات</span>
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          {isSafeExternalUrl(publisherUrl) && (
            <a
              href={publisherUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-teal-800 bg-teal-50/80 hover:bg-teal-100 border border-teal-200/80 rounded-lg transition-colors ltr-text"
            >
              <span>Open Article</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    </article>
  );
};
