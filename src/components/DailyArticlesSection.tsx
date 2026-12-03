import React, { useMemo, useState } from 'react';
import { ArticleSummaryDTO } from '../../shared/types';
import { groupArticlesByPublicationDate, groupArticlesByTehranDay } from '../utils/time';
import { ArticleCard } from './ArticleCard';
import { CalendarDays, ChevronDown, ChevronLeft } from 'lucide-react';

interface DailyArticlesSectionProps {
  articles: ArticleSummaryDTO[];
  now: Date;
  loading?: boolean;
  onOpenArticle: (id: number) => void;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  selectedIds?: Set<number>;
  onToggleSelect?: (id: number) => void;
  emptyTitle?: string;
  emptySubtitle?: string;
  maxDaysCollapsedByDefault?: boolean;
}

export const DailyArticlesSection: React.FC<DailyArticlesSectionProps> = ({
  articles,
  now,
  loading = false,
  onOpenArticle,
  sortBy = 'publication_date',
  sortDir = 'desc',
  selectedIds,
  onToggleSelect,
  emptyTitle = 'مقاله‌ای با این معیارها یافت نشد.',
  emptySubtitle = 'فیلترها را تغییر دهید یا گزینه «بررسی مقالات جدید» را اجرا کنید.',
}) => {
  const usePubDateGroups = sortBy === 'publication_date' || sortBy === 'publisher_pub_date';
  const useDetectedGroups = sortBy === 'first_observed_at';

  const groups = useMemo(() => {
    if (usePubDateGroups) {
      return groupArticlesByPublicationDate(articles, now, sortDir);
    }
    if (useDetectedGroups) {
      return groupArticlesByTehranDay(articles, now, sortDir);
    }
    return [];
  }, [articles, now, sortDir, usePubDateGroups, useDetectedGroups]);

  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});

  const isGroupExpanded = (dateKey: string, kind: 'today' | 'yesterday' | 'older', idx: number) => {
    if (dateKey in expandedOverrides) {
      return expandedOverrides[dateKey];
    }
    // Keep Today and the first 3 day groups expanded so sorted articles are immediately scannable
    if (kind === 'today') return true;
    if (idx < 3) return true;
    return false;
  };

  const toggleGroup = (dateKey: string, currentExpanded: boolean) => {
    setExpandedOverrides((prev) => ({
      ...prev,
      [dateKey]: !currentExpanded,
    }));
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-7 w-44 bg-slate-200/70 rounded animate-pulse" />
        <div className="h-36 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="h-36 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (articles.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
        <div className="text-sm font-semibold text-slate-800">{emptyTitle}</div>
        <p className="text-xs text-slate-500">{emptySubtitle}</p>
      </div>
    );
  }

  // Non-date sorts (journal, title, status): preserve exact server sort order as clean flat list
  if (!usePubDateGroups && !useDetectedGroups) {
    return (
      <div className="space-y-3">
        {articles.map((article) => (
          <ArticleCard
            key={article.id}
            article={article}
            now={now}
            onOpenDetail={onOpenArticle}
            selectable={Boolean(onToggleSelect)}
            selected={selectedIds?.has(article.id) ?? false}
            onToggleSelect={onToggleSelect}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {groups.map((group, idx) => {
        const expanded = isGroupExpanded(group.dateKey, group.kind, idx);
        return (
          <section key={group.dateKey} className="space-y-3" aria-label={group.headerFa}>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => toggleGroup(group.dateKey, expanded)}
              className="w-full flex items-center justify-between gap-3 px-4 py-2.5 bg-slate-100/80 hover:bg-slate-100 border border-slate-200/80 rounded-lg text-right transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <CalendarDays className="w-4 h-4 text-teal-700 shrink-0" aria-hidden="true" />
                <span className="text-sm font-bold text-slate-900 truncate">
                  {group.headerFa}
                </span>
                <span className="text-xs font-mono text-slate-500 ltr-text hidden sm:inline">
                  {group.subDateEn}
                </span>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <span className="text-xs font-semibold text-slate-700 tabular-nums">
                  {group.count} مقاله
                </span>
                {expanded ? (
                  <ChevronDown className="w-4 h-4 text-slate-500" aria-hidden="true" />
                ) : (
                  <ChevronLeft className="w-4 h-4 text-slate-500" aria-hidden="true" />
                )}
              </div>
            </button>

            {expanded && (
              <div className="space-y-3">
                {group.articles.map((article) => (
                  <ArticleCard
                    key={article.id}
                    article={article}
                    now={now}
                    onOpenDetail={onOpenArticle}
                    selectable={Boolean(onToggleSelect)}
                    selected={selectedIds?.has(article.id) ?? false}
                    onToggleSelect={onToggleSelect}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
};
