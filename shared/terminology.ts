import {
  AccessChannelStatus,
  DateVerificationStatus,
  DetectionBasis,
  EffectiveMonitoringStatus,
  RetrievalMethod,
  ReviewCategory,
  SourceHealthStatus,
  SystematicReviewStatus,
  TimingClassification,
  VerificationState,
} from './types';

/**
 * Centralized scientific & technical terminology dictionary.
 * Policy: General UI text is Persian (RTL), while standardized scientific and
 * technical labels MUST remain in exact English across every view, table,
 * card, filter, chart, modal, tooltip, and log entry.
 */
export const SCIENTIFIC_TERMS = {
  ARTICLE_TYPE: 'Article Type',
  ABSTRACT: 'Abstract',
  DOI: 'DOI',
  PMID: 'PMID',
  PMCID: 'PMCID',
  RSS: 'RSS',
  API: 'API',
  ONLINE_FIRST: 'Online First',
  FIRST_DETECTED: 'First Detected',
  PUBLISHER_PUBLICATION_DATE: 'Publisher Publication Date',
  TIME_SINCE_PUBLICATION: 'Time Since Publication',
  SOURCE_HISTORY: 'Source History',
  API_INDEXED_AT: 'API Indexed Time',
  RSS_TIMESTAMP: 'RSS Timestamp',
  FLAGGED: 'Flagged',
  CONFIRMED: 'Confirmed',
  PROBABLE: 'Probable',
  MANUAL_REVIEW_REQUIRED: 'Manual Review Required',
  NOT_SYSTEMATIC_REVIEW: 'Not Systematic Review',
  SYSTEMATIC_REVIEW: 'Systematic Review',
  META_ANALYSIS: 'Meta-Analysis',
  NETWORK_META_ANALYSIS: 'Network Meta-Analysis',
  IPD_SYNTHESIS: 'Individual Participant Data Synthesis',
  IPD_META_ANALYSIS: 'Individual Participant Data Meta-Analysis',
  SCOPING_REVIEW: 'Scoping Review',
  UMBRELLA_REVIEW: 'Umbrella Review',
  OVERVIEW_OF_REVIEWS: 'Overview of Reviews',
  NARRATIVE_REVIEW: 'Narrative Review',
  RAPID_REVIEW: 'Rapid Review',
  OTHER_SYNTHESIS: 'Other Evidence Synthesis',
} as const;

export const VERIFICATION_STATE_LABELS: Record<VerificationState, string> = {
  [VerificationState.API_DISCOVERED]: 'API Discovered',
  [VerificationState.API_AND_RSS_MATCHED]: 'API + RSS Matched',
  [VerificationState.RSS_ONLY]: 'RSS Only',
  [VerificationState.MULTIPLE_API_SOURCES_MATCHED]: 'Multiple API Sources Matched',
  [VerificationState.SOURCE_METADATA_CONFLICT]: 'Source Metadata Conflict',
  [VerificationState.MANUAL_VERIFICATION_REQUIRED]: 'Manual Verification Required',
};

export const VERIFICATION_STATE_SHORT_LABELS: Record<VerificationState, string> = {
  [VerificationState.API_DISCOVERED]: 'API',
  [VerificationState.API_AND_RSS_MATCHED]: 'API + RSS',
  [VerificationState.RSS_ONLY]: 'RSS Only',
  [VerificationState.MULTIPLE_API_SOURCES_MATCHED]: 'Multi-API',
  [VerificationState.SOURCE_METADATA_CONFLICT]: 'Metadata Conflict',
  [VerificationState.MANUAL_VERIFICATION_REQUIRED]: 'Manual Check',
};

export const CATEGORY_LABELS: Record<ReviewCategory, string> = {
  [ReviewCategory.SYSTEMATIC_REVIEW]: 'Systematic Review',
  [ReviewCategory.META_ANALYSIS]: 'Meta-Analysis',
  [ReviewCategory.NETWORK_META_ANALYSIS]: 'Network Meta-Analysis',
  [ReviewCategory.INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS]: 'Individual Participant Data Synthesis',
  [ReviewCategory.SCOPING_REVIEW]: 'Scoping Review',
  [ReviewCategory.UMBRELLA_REVIEW]: 'Umbrella Review',
  [ReviewCategory.OVERVIEW_OF_REVIEWS]: 'Overview of Reviews',
  [ReviewCategory.OTHER_RELEVANT_EVIDENCE_SYNTHESIS]: 'Other Evidence Synthesis',
};

export const SR_STATUS_LABELS: Record<SystematicReviewStatus, string> = {
  [SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED]: 'Confirmed',
  [SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE]: 'Probable',
  [SystematicReviewStatus.MANUAL_REVIEW_REQUIRED]: 'Manual Review Required',
  [SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW]: 'Not Systematic Review',
};

export const SR_STATUS_FULL_LABELS: Record<SystematicReviewStatus, string> = {
  [SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED]: 'Confirmed Systematic Review',
  [SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE]: 'Probable Systematic Review',
  [SystematicReviewStatus.MANUAL_REVIEW_REQUIRED]: 'Manual Review Required',
  [SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW]: 'Not Systematic Review',
};

export const BASIS_LABELS: Record<DetectionBasis, string> = {
  [DetectionBasis.TITLE]: 'Title',
  [DetectionBasis.SUBTITLE]: 'Subtitle',
  [DetectionBasis.ABSTRACT]: 'Abstract',
  [DetectionBasis.PUBLISHER_ARTICLE_TYPE]: 'Article Type',
  [DetectionBasis.METHODOLOGICAL_DESCRIPTION]: 'Methods Description',
};

export const TIMING_LABELS: Record<TimingClassification, string> = {
  [TimingClassification.CONFIRMED_IN_WINDOW]: 'تأییدشده در بازه پایش (با ساعت دقیق ناشر)',
  [TimingClassification.OBSERVED_IN_WINDOW]: 'کشف‌شده در بازه پایش (زمان دقیق انتشار ناموجود)',
  [TimingClassification.DATE_ONLY_UNCERTAIN]: 'فقط تاریخ بدون ساعت (زمان دقیق انتشار نامشخص)',
  [TimingClassification.INITIAL_SCAN_UNVERIFIED]: 'کشف‌شده در اسکن اولیه',
  [TimingClassification.RECOVERED_AFTER_DOWNTIME]: 'بازیابی‌شده پس از وقفه سامانه',
  [TimingClassification.OUTSIDE_WINDOW]: 'خارج از بازه پایش جاری',
};

export const DATE_VERIFICATION_LABELS: Record<DateVerificationStatus, string> = {
  [DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE]: 'تأییدشده از صفحه مقاله در سایت ناشر',
  [DateVerificationStatus.VERIFIED_ISSUE_DATE_ONLY]: 'فقط تاریخ شماره مجله در صفحه ناشر موجود است',
  [DateVerificationStatus.NOT_AVAILABLE_ON_ARTICLE_PAGE]: 'تاریخ انتشار در صفحه ناشر درج نشده است',
  [DateVerificationStatus.ARTICLE_PAGE_UNREACHABLE]: 'صفحه ناشر در لحظه بررسی در دسترس نبود',
  [DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE]: 'صفحه ناشر محدودیت دسترسی داشت (تاریخ جایگزین به جای تاریخ ناشر ثبت نشده است)',
};

/**
 * Simple, non-technical Persian statuses for the Sources Monitoring page.
 * Technical details (HTTP 403, Cloudflare, channel logs) stay inside the
 * expandable "جزئیات فنی" panel.
 */
export const SOURCE_FRIENDLY_STATUS_FA: Record<EffectiveMonitoringStatus, string> = {
  [EffectiveMonitoringStatus.WORKING]: 'فعال',
  [EffectiveMonitoringStatus.WORKING_THROUGH_RSS]: 'فعال از طریق RSS',
  [EffectiveMonitoringStatus.WORKING_THROUGH_API]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_PUBMED]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_CROSSREF]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_EUROPE_PMC]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_FALLBACK]: 'فعال (API + RSS)',
  [EffectiveMonitoringStatus.CLOUDFLARE_BLOCKED]: 'موقتاً غیرقابل دسترس',
  [EffectiveMonitoringStatus.TEMPORARILY_UNAVAILABLE]: 'موقتاً غیرقابل دسترس',
  [EffectiveMonitoringStatus.MANUAL_VERIFICATION_REQUIRED]: 'نیازمند بررسی',
  [EffectiveMonitoringStatus.DISABLED]: 'غیرفعال',
};

export const SOURCE_DETAILED_STATUS_FA: Record<EffectiveMonitoringStatus, string> = {
  [EffectiveMonitoringStatus.WORKING]: 'فعال (دسترسی مستقیم)',
  [EffectiveMonitoringStatus.WORKING_THROUGH_RSS]: 'فعال از طریق RSS رسمی',
  [EffectiveMonitoringStatus.WORKING_THROUGH_API]: 'فعال از طریق API ناشر',
  [EffectiveMonitoringStatus.WORKING_THROUGH_PUBMED]: 'فعال از طریق PubMed API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_CROSSREF]: 'فعال از طریق Crossref API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_EUROPE_PMC]: 'فعال از طریق Europe PMC API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_FALLBACK]: 'فعال از طریق API + RSS Cross-Verification',
  [EffectiveMonitoringStatus.CLOUDFLARE_BLOCKED]: 'محدودیت دسترسی صفحه مستقیم (Cloudflare)',
  [EffectiveMonitoringStatus.TEMPORARILY_UNAVAILABLE]: 'موقتاً غیرقابل دسترس',
  [EffectiveMonitoringStatus.MANUAL_VERIFICATION_REQUIRED]: 'نیازمند بررسی',
  [EffectiveMonitoringStatus.DISABLED]: 'غیرفعال',
};

export const SOURCE_HEALTH_LABELS_FA: Record<SourceHealthStatus, string> = {
  [SourceHealthStatus.WORKING]: 'فعال',
  [SourceHealthStatus.SCANNING]: 'در حال بررسی',
  [SourceHealthStatus.TEMPORARILY_UNAVAILABLE]: 'موقتاً غیرقابل دسترس',
  [SourceHealthStatus.ERROR]: 'نیازمند بررسی',
  [SourceHealthStatus.DISABLED]: 'غیرفعال',
};

export const CHANNEL_STATUS_LABELS: Record<AccessChannelStatus, string> = {
  [AccessChannelStatus.WORKING]: 'فعال',
  [AccessChannelStatus.BLOCKED]: 'مسدودشده',
  [AccessChannelStatus.UNAVAILABLE]: 'غیرقابل دسترس',
  [AccessChannelStatus.NOT_CONFIGURED]: 'تنظیم‌نشده',
  [AccessChannelStatus.NOT_ATTEMPTED]: 'بررسی‌نشده',
};

export const RETRIEVAL_METHOD_LABELS: Record<string, string> = {
  [RetrievalMethod.DIRECT_HTML]: 'Publisher Page',
  [RetrievalMethod.OFFICIAL_RSS]: 'RSS',
  [RetrievalMethod.PUBLISHER_API]: 'Publisher API',
  [RetrievalMethod.PUBMED_EUTILITIES]: 'PubMed API',
  [RetrievalMethod.CROSSREF_API]: 'Crossref API',
  [RetrievalMethod.EUROPE_PMC_API]: 'Europe PMC API',
  [RetrievalMethod.HYBRID_FALLBACK]: 'API + RSS',
};
