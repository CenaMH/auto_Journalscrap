import {
  AccessChannelStatus,
  DateVerificationStatus,
  EffectiveMonitoringStatus,
  SourceHealthStatus,
  SystematicReviewStatus,
  TimingClassification,
  VerificationState,
} from '../../shared/types';

export function isSafeExternalUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatDurationSecondsFa(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '۰ دقیقه';
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = Math.floor(totalSeconds % 60);
  if (hrs > 0) {
    return `${hrs} ساعت و ${mins} دقیقه`;
  }
  if (mins > 0) {
    return `${mins} دقیقه و ${secs} ثانیه`;
  }
  return `${secs} ثانیه`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getSrStatusTextClass(status: SystematicReviewStatus): string {
  switch (status) {
    case SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED:
      return 'text-emerald-700 font-semibold';
    case SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE:
      return 'text-[#1E3A5F] font-semibold';
    case SystematicReviewStatus.MANUAL_REVIEW_REQUIRED:
      return 'text-amber-700 font-semibold';
    case SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW:
    default:
      return 'text-slate-600 font-normal';
  }
}

export function getSrStatusDotClass(status: SystematicReviewStatus): string {
  switch (status) {
    case SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED:
      return 'bg-emerald-600';
    case SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE:
      return 'bg-[#1E3A5F]';
    case SystematicReviewStatus.MANUAL_REVIEW_REQUIRED:
      return 'bg-amber-600';
    case SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW:
    default:
      return 'bg-slate-400';
  }
}

export function getEffectiveStatusClasses(status: EffectiveMonitoringStatus): {
  text: string;
  dot: string;
} {
  switch (status) {
    case EffectiveMonitoringStatus.WORKING:
      return { text: 'text-emerald-700 font-medium', dot: 'bg-emerald-600' };
    case EffectiveMonitoringStatus.WORKING_THROUGH_RSS:
    case EffectiveMonitoringStatus.WORKING_THROUGH_API:
    case EffectiveMonitoringStatus.WORKING_THROUGH_PUBMED:
    case EffectiveMonitoringStatus.WORKING_THROUGH_EUROPE_PMC:
    case EffectiveMonitoringStatus.WORKING_THROUGH_CROSSREF:
    case EffectiveMonitoringStatus.WORKING_THROUGH_FALLBACK:
      return { text: 'text-[#1E3A5F] font-medium', dot: 'bg-[#1E3A5F]' };
    case EffectiveMonitoringStatus.CLOUDFLARE_BLOCKED:
    case EffectiveMonitoringStatus.TEMPORARILY_UNAVAILABLE:
      return { text: 'text-amber-700 font-medium', dot: 'bg-amber-600' };
    case EffectiveMonitoringStatus.MANUAL_VERIFICATION_REQUIRED:
      return { text: 'text-rose-700 font-medium', dot: 'bg-rose-600' };
    case EffectiveMonitoringStatus.DISABLED:
    default:
      return { text: 'text-slate-500 font-normal', dot: 'bg-slate-400' };
  }
}

export function getChannelStatusClass(status: AccessChannelStatus): string {
  switch (status) {
    case AccessChannelStatus.WORKING:
      return 'text-emerald-700 font-medium';
    case AccessChannelStatus.BLOCKED:
      return 'text-amber-700 font-medium';
    case AccessChannelStatus.UNAVAILABLE:
      return 'text-rose-700 font-medium';
    case AccessChannelStatus.NOT_CONFIGURED:
    case AccessChannelStatus.NOT_ATTEMPTED:
    default:
      return 'text-slate-500';
  }
}

export function getSourceStatusTextClass(status: SourceHealthStatus): string {
  switch (status) {
    case SourceHealthStatus.WORKING:
      return 'text-emerald-700 font-medium';
    case SourceHealthStatus.SCANNING:
      return 'text-[#1E3A5F] font-medium';
    case SourceHealthStatus.TEMPORARILY_UNAVAILABLE:
      return 'text-amber-700 font-medium';
    case SourceHealthStatus.ERROR:
      return 'text-rose-700 font-medium';
    case SourceHealthStatus.DISABLED:
    default:
      return 'text-slate-500';
  }
}

export function getTimingTextClass(timing: TimingClassification): string {
  switch (timing) {
    case TimingClassification.CONFIRMED_IN_WINDOW:
      return 'text-emerald-700';
    case TimingClassification.OBSERVED_IN_WINDOW:
      return 'text-[#1E3A5F]';
    case TimingClassification.RECOVERED_AFTER_DOWNTIME:
    case TimingClassification.DATE_ONLY_UNCERTAIN:
    case TimingClassification.INITIAL_SCAN_UNVERIFIED:
      return 'text-amber-700';
    case TimingClassification.OUTSIDE_WINDOW:
    default:
      return 'text-slate-500';
  }
}

export function getDateVerificationTextClass(status: DateVerificationStatus): string {
  switch (status) {
    case DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE:
      return 'text-emerald-700';
    case DateVerificationStatus.VERIFIED_ISSUE_DATE_ONLY:
      return 'text-[#1E3A5F]';
    case DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE:
      return 'text-amber-700';
    case DateVerificationStatus.NOT_AVAILABLE_ON_ARTICLE_PAGE:
    case DateVerificationStatus.ARTICLE_PAGE_UNREACHABLE:
    default:
      return 'text-amber-700';
  }
}

export function getVerificationStateClasses(state: VerificationState): string {
  switch (state) {
    case VerificationState.API_AND_RSS_MATCHED:
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case VerificationState.MULTIPLE_API_SOURCES_MATCHED:
      return 'bg-teal-50 text-teal-800 border-teal-200';
    case VerificationState.API_DISCOVERED:
      return 'bg-slate-50 text-slate-700 border-slate-200';
    case VerificationState.RSS_ONLY:
      return 'bg-sky-50 text-sky-800 border-sky-200';
    case VerificationState.SOURCE_METADATA_CONFLICT:
      return 'bg-amber-50 text-amber-800 border-amber-300';
    case VerificationState.MANUAL_VERIFICATION_REQUIRED:
    default:
      return 'bg-rose-50 text-rose-800 border-rose-200';
  }
}
