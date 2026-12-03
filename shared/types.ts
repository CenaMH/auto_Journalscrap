export enum ReviewCategory {
  SYSTEMATIC_REVIEW = 'SYSTEMATIC_REVIEW',
  META_ANALYSIS = 'META_ANALYSIS',
  NETWORK_META_ANALYSIS = 'NETWORK_META_ANALYSIS',
  INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS = 'INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS',
  SCOPING_REVIEW = 'SCOPING_REVIEW',
  UMBRELLA_REVIEW = 'UMBRELLA_REVIEW',
  OVERVIEW_OF_REVIEWS = 'OVERVIEW_OF_REVIEWS',
  OTHER_RELEVANT_EVIDENCE_SYNTHESIS = 'OTHER_RELEVANT_EVIDENCE_SYNTHESIS',
}

export enum DetectionBasis {
  TITLE = 'TITLE',
  SUBTITLE = 'SUBTITLE',
  ABSTRACT = 'ABSTRACT',
  PUBLISHER_ARTICLE_TYPE = 'PUBLISHER_ARTICLE_TYPE',
  METHODOLOGICAL_DESCRIPTION = 'METHODOLOGICAL_DESCRIPTION',
}

export enum SystematicReviewStatus {
  SYSTEMATIC_REVIEW_CONFIRMED = 'SYSTEMATIC_REVIEW_CONFIRMED',
  SYSTEMATIC_REVIEW_PROBABLE = 'SYSTEMATIC_REVIEW_PROBABLE',
  NOT_SYSTEMATIC_REVIEW = 'NOT_SYSTEMATIC_REVIEW',
  MANUAL_REVIEW_REQUIRED = 'MANUAL_REVIEW_REQUIRED',
}

export enum TimingClassification {
  CONFIRMED_IN_WINDOW = 'CONFIRMED_IN_WINDOW',
  OBSERVED_IN_WINDOW = 'OBSERVED_IN_WINDOW',
  DATE_ONLY_UNCERTAIN = 'DATE_ONLY_UNCERTAIN',
  INITIAL_SCAN_UNVERIFIED = 'INITIAL_SCAN_UNVERIFIED',
  RECOVERED_AFTER_DOWNTIME = 'RECOVERED_AFTER_DOWNTIME',
  OUTSIDE_WINDOW = 'OUTSIDE_WINDOW',
}

export enum DateVerificationStatus {
  VERIFIED_FROM_ARTICLE_PAGE = 'VERIFIED_FROM_ARTICLE_PAGE',
  VERIFIED_ISSUE_DATE_ONLY = 'VERIFIED_ISSUE_DATE_ONLY',
  NOT_AVAILABLE_ON_ARTICLE_PAGE = 'NOT_AVAILABLE_ON_ARTICLE_PAGE',
  ARTICLE_PAGE_UNREACHABLE = 'ARTICLE_PAGE_UNREACHABLE',
  PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE = 'PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE',
}

export enum SourceHealthStatus {
  WORKING = 'WORKING',
  SCANNING = 'SCANNING',
  TEMPORARILY_UNAVAILABLE = 'TEMPORARILY_UNAVAILABLE',
  ERROR = 'ERROR',
  DISABLED = 'DISABLED',
}

export enum AccessChannelStatus {
  WORKING = 'WORKING',
  BLOCKED = 'BLOCKED',
  UNAVAILABLE = 'UNAVAILABLE',
  NOT_CONFIGURED = 'NOT_CONFIGURED',
  NOT_ATTEMPTED = 'NOT_ATTEMPTED',
}

export enum RetrievalMethod {
  DIRECT_HTML = 'DIRECT_HTML',
  OFFICIAL_RSS = 'OFFICIAL_RSS',
  PUBLISHER_API = 'PUBLISHER_API',
  PUBMED_EUTILITIES = 'PUBMED_EUTILITIES',
  CROSSREF_API = 'CROSSREF_API',
  EUROPE_PMC_API = 'EUROPE_PMC_API',
  HYBRID_FALLBACK = 'HYBRID_FALLBACK',
}

export enum EffectiveMonitoringStatus {
  WORKING = 'WORKING',
  WORKING_THROUGH_RSS = 'WORKING_THROUGH_RSS',
  WORKING_THROUGH_API = 'WORKING_THROUGH_API',
  WORKING_THROUGH_PUBMED = 'WORKING_THROUGH_PUBMED',
  WORKING_THROUGH_CROSSREF = 'WORKING_THROUGH_CROSSREF',
  WORKING_THROUGH_EUROPE_PMC = 'WORKING_THROUGH_EUROPE_PMC',
  WORKING_THROUGH_FALLBACK = 'WORKING_THROUGH_FALLBACK',
  CLOUDFLARE_BLOCKED = 'CLOUDFLARE_BLOCKED',
  TEMPORARILY_UNAVAILABLE = 'TEMPORARILY_UNAVAILABLE',
  MANUAL_VERIFICATION_REQUIRED = 'MANUAL_VERIFICATION_REQUIRED',
  DISABLED = 'DISABLED',
}

export enum VerificationState {
  API_DISCOVERED = 'API_DISCOVERED',
  API_AND_RSS_MATCHED = 'API_AND_RSS_MATCHED',
  RSS_ONLY = 'RSS_ONLY',
  MULTIPLE_API_SOURCES_MATCHED = 'MULTIPLE_API_SOURCES_MATCHED',
  SOURCE_METADATA_CONFLICT = 'SOURCE_METADATA_CONFLICT',
  MANUAL_VERIFICATION_REQUIRED = 'MANUAL_VERIFICATION_REQUIRED',
}

export type DiscoverySourceType = 'API' | 'RSS' | 'DIRECT_HTML';

export interface MetadataConflictDetail {
  field: 'doi' | 'title' | 'publication_year' | 'publication_date' | 'url';
  existingValue: string;
  incomingValue: string;
  existingSource: string;
  incomingSource: string;
  detectedAt: string;
  note?: string;
}

export interface ArticleSourceRecord {
  id: number;
  articleId: number;
  providerName: string;
  sourceType: DiscoverySourceType;
  channelUrl: string | null;
  externalId: string | null;
  apiIndexedAt: string | null;
  rssEntryTimestamp: string | null;
  titleObserved: string | null;
  doiObserved: string | null;
  pubDateObserved: string | null;
  discoveredAt: string;
  lastSeenAt: string;
}

export interface ChannelDiagnosticEntry {
  channel: string;
  status: AccessChannelStatus;
  url?: string;
  itemCount?: number;
  detail: string;
}

export interface ExtractedDateRecord {
  label: string;
  rawText: string;
  normalizedDate: string | null; // YYYY-MM-DD
  timestampUtc: string | null; // ISO UTC only if explicit time exists
  hasExplicitTime: boolean;
  timezone: string | null;
  kind: 'online' | 'published' | 'issue' | 'print' | 'accepted' | 'received' | 'other';
  sourceMethod: 'json-ld' | 'meta-tag' | 'html-text' | 'api-consensus';
}

export interface PublisherDateVerification {
  publisherArticleUrl: string;
  exactDateText: string | null;
  normalizedDate: string | null;
  dateLabel: string | null;
  publisherTimestampUtc: string | null;
  hasExplicitTime: boolean;
  publicationTimezone: string | null;
  issuePublicationDate: string | null;
  printPublicationDate: string | null;
  allDates: ExtractedDateRecord[];
  retrievedAtUtc: string;
  verificationStatus: DateVerificationStatus;
}

export interface PhraseMatch {
  category: ReviewCategory;
  matchedText: string;
  basis: DetectionBasis;
  originalTitle: string;
  originalSubtitle: string | null;
}

export interface MethodologicalIndicatorHit {
  indicator: string;
  category: string;
  matchedSentence: string;
}

export interface ClassificationResult {
  isFlagged: boolean;
  detectedCategories: ReviewCategory[];
  detectionBases: DetectionBasis[];
  categoryDetections: Array<{
    category: ReviewCategory;
    bases: DetectionBasis[];
    matchedPhrases: string[];
  }>;
  phraseMatches: PhraseMatch[];
  systematicReviewStatus: SystematicReviewStatus;
  confidence: number; // 0 to 1
  explanation: string;
  supportingSentences: string[];
  methodologicalIndicators: MethodologicalIndicatorHit[];
  uncertaintyNotes: string[];
  requiresManualReview: boolean;
  classificationSource: 'RULE_BASED' | 'AI_HYBRID';
  aiRawAssessment?: Record<string, unknown> | null;
}

export interface SourceRecord {
  id: number;
  slug: string;
  journalName: string;
  websiteUrl: string;
  adapterType: string;
  enabled: boolean;
  pollingIntervalMinutes: number | null;
  status: SourceHealthStatus;
  directAccessStatus: AccessChannelStatus;
  fallbackAccessStatus: AccessChannelStatus;
  primaryApiStatus: AccessChannelStatus;
  rssStatus: AccessChannelStatus;
  effectiveMonitoringStatus: EffectiveMonitoringStatus;
  activeRetrievalMethod: RetrievalMethod | string | null;
  publisherDateVerifiable: boolean;
  channelDiagnostics: ChannelDiagnosticEntry[];
  lastSuccessfulScan: string | null;
  lastScanAt: string | null;
  lastApiCheck: string | null;
  lastRssCheck: string | null;
  lastError: string | null;
  discoveredCount: number;
  apiDiscoveredCount: number;
  rssDiscoveredCount: number;
  matchedCount: number;
  unverifiedCount: number;
  isCustomSource: boolean;
  configJson: Record<string, unknown>;
}

export interface CycleWindowInfo {
  cycleId?: number;
  cycleKey: string;
  startTimeTehran: string;
  startTehranTimeLabel: string;
  endTehranTimeLabel: string;
  nowUtcIso: string;
  nowTehranIso: string;
  nowTehranFormatted: string;
  timezoneLabel: string;
  startUtc: string;
  endUtc: string;
  startTehranFormatted: string;
  endTehranFormatted: string;
  nextCycleStartUtc: string;
  nextCycleStartTehranFormatted: string;
  isWindowActive: boolean;
  isInactiveGap: boolean;
  remainingSeconds: number;
  gapRemainingSeconds: number;
  elapsedSeconds: number;
}

export interface ArticleSummaryDTO {
  id: number;
  title: string;
  subtitle: string | null;
  journal: string;
  doi: string | null;
  pmid: string | null;
  pmcid: string | null;
  canonicalUrl: string;
  originalPublisherUrl: string | null;
  sourceRecordUrl: string | null;
  discoverySource: string | null;
  retrievalMethod: string | null;
  verificationState: VerificationState;
  apiProvider: string | null;
  rssFeedUrl: string | null;
  apiIndexedAt: string | null;
  rssEntryTimestamp: string | null;
  discoverySourcesList: string[];
  metadataConflicts: MetadataConflictDetail[];
  authors: string[];
  abstract: string | null;
  abstractSource: string | null;
  abstractRetrievedAt: string | null;
  abstractRetrievalStatus: string;
  abstractFailureReason: string | null;
  publisherPubDate: string | null;
  publisherPubDateRaw: string | null;
  publisherPubDateLabel: string | null;
  publisherPubTimestamp: string | null;
  publisherPubHasTime: boolean;
  publisherPubTimezone: string | null;
  issuePubDate: string | null;
  printPubDate: string | null;
  rssPubDate: string | null;
  pubmedPubDate: string | null;
  crossrefPubDate: string | null;
  dateRetrievedAt: string | null;
  dateVerificationStatus: DateVerificationStatus;
  firstObservedAt: string;
  lastObservedAt: string;
  firstCycleId: number | null;
  firstCycleKey: string | null;
  articleType: string | null;
  isFlagged: boolean;
  detectedCategories: ReviewCategory[];
  detectionBases: DetectionBasis[];
  systematicReviewStatus: SystematicReviewStatus;
  effectiveSystematicReviewStatus: SystematicReviewStatus;
  effectiveDetectedCategories: ReviewCategory[];
  classificationConfidence: number;
  classificationExplanation: string;
  timingClassification: TimingClassification;
  hasManualOverride: boolean;
  manualOverrideStatus: SystematicReviewStatus | null;
  manualOverrideCategories: ReviewCategory[] | null;
  manualOverrideNote: string | null;
  manualOverrideAt: string | null;
}

export interface ArticleDetailDTO extends ArticleSummaryDTO {
  allDates: ExtractedDateRecord[];
  methodologicalIndicators: MethodologicalIndicatorHit[];
  sourceHistory: ArticleSourceRecord[];
  evidence: Array<{
    id: number;
    classificationSource: string;
    detectedCategory: string | null;
    detectionBasis: string;
    matchedPhrase: string | null;
    supportingSentences: string[];
    methodologicalAssessment: string | null;
    confidence: number | null;
    explanation: string | null;
    createdAt: string;
  }>;
  observations: Array<{
    id: number;
    sourceId: number;
    sourceName: string;
    cycleId: number | null;
    cycleKey: string | null;
    observedAt: string;
    sourceListingUrl: string | null;
    individualArticleUrl: string;
    isBaseline: boolean;
    isRecovery: boolean;
    details: Record<string, unknown>;
  }>;
  classificationAudit: Array<{
    id: number;
    previousStatus: string;
    newStatus: string;
    previousCategories: string[];
    newCategories: string[];
    changedBy: string;
    note: string | null;
    createdAt: string;
  }>;
}

export const CATEGORY_LABELS_FA: Record<ReviewCategory, string> = {
  [ReviewCategory.SYSTEMATIC_REVIEW]: 'Systematic Review',
  [ReviewCategory.META_ANALYSIS]: 'Meta-Analysis',
  [ReviewCategory.NETWORK_META_ANALYSIS]: 'Network Meta-Analysis',
  [ReviewCategory.INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS]: 'Individual Participant Data Synthesis',
  [ReviewCategory.SCOPING_REVIEW]: 'Scoping Review',
  [ReviewCategory.UMBRELLA_REVIEW]: 'Umbrella Review',
  [ReviewCategory.OVERVIEW_OF_REVIEWS]: 'Overview of Reviews',
  [ReviewCategory.OTHER_RELEVANT_EVIDENCE_SYNTHESIS]: 'Other Evidence Synthesis',
};

export const BASIS_LABELS_FA: Record<DetectionBasis, string> = {
  [DetectionBasis.TITLE]: 'Title',
  [DetectionBasis.SUBTITLE]: 'Subtitle',
  [DetectionBasis.ABSTRACT]: 'Abstract',
  [DetectionBasis.PUBLISHER_ARTICLE_TYPE]: 'Article Type',
  [DetectionBasis.METHODOLOGICAL_DESCRIPTION]: 'Methods Description',
};

export const SR_STATUS_LABELS_FA: Record<SystematicReviewStatus, string> = {
  [SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED]: 'Confirmed',
  [SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE]: 'Probable',
  [SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW]: 'Not Systematic Review',
  [SystematicReviewStatus.MANUAL_REVIEW_REQUIRED]: 'Manual Review Required',
};

export const TIMING_LABELS_FA: Record<TimingClassification, string> = {
  [TimingClassification.CONFIRMED_IN_WINDOW]: 'تأییدشده در بازه پایش (با ساعت دقیق ناشر)',
  [TimingClassification.OBSERVED_IN_WINDOW]: 'کشف‌شده در بازه پایش (زمان دقیق انتشار ناموجود)',
  [TimingClassification.DATE_ONLY_UNCERTAIN]: 'فقط تاریخ بدون ساعت (زمان دقیق انتشار نامشخص)',
  [TimingClassification.INITIAL_SCAN_UNVERIFIED]: 'کشف‌شده در اسکن اولیه',
  [TimingClassification.RECOVERED_AFTER_DOWNTIME]: 'بازیابی‌شده پس از وقفه سامانه',
  [TimingClassification.OUTSIDE_WINDOW]: 'خارج از بازه پایش جاری',
};

export const DATE_VERIFICATION_LABELS_FA: Record<DateVerificationStatus, string> = {
  [DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE]: 'تأییدشده از صفحه مقاله در سایت ناشر',
  [DateVerificationStatus.VERIFIED_ISSUE_DATE_ONLY]: 'فقط تاریخ شماره مجله در صفحه ناشر موجود است',
  [DateVerificationStatus.NOT_AVAILABLE_ON_ARTICLE_PAGE]: 'تاریخ انتشار در صفحه ناشر درج نشده است',
  [DateVerificationStatus.ARTICLE_PAGE_UNREACHABLE]: 'صفحه ناشر در لحظه بررسی در دسترس نبود',
  [DateVerificationStatus.PUBLISHER_PAGE_BLOCKED_BY_CLOUDFLARE]:
    'صفحه ناشر محدودیت دسترسی داشت (تاریخ جایگزین به جای تاریخ ناشر ثبت نشده است)',
};

export const SOURCE_STATUS_LABELS_FA: Record<SourceHealthStatus, string> = {
  [SourceHealthStatus.WORKING]: 'فعال',
  [SourceHealthStatus.SCANNING]: 'در حال بررسی',
  [SourceHealthStatus.TEMPORARILY_UNAVAILABLE]: 'موقتاً غیرقابل دسترس',
  [SourceHealthStatus.ERROR]: 'نیازمند بررسی',
  [SourceHealthStatus.DISABLED]: 'غیرفعال',
};

export const EFFECTIVE_STATUS_LABELS_FA: Record<EffectiveMonitoringStatus, string> = {
  [EffectiveMonitoringStatus.WORKING]: 'فعال',
  [EffectiveMonitoringStatus.WORKING_THROUGH_RSS]: 'فعال از طریق RSS',
  [EffectiveMonitoringStatus.WORKING_THROUGH_API]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_PUBMED]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_CROSSREF]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_EUROPE_PMC]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.WORKING_THROUGH_FALLBACK]: 'فعال از طریق API',
  [EffectiveMonitoringStatus.CLOUDFLARE_BLOCKED]: 'موقتاً غیرقابل دسترس',
  [EffectiveMonitoringStatus.TEMPORARILY_UNAVAILABLE]: 'موقتاً غیرقابل دسترس',
  [EffectiveMonitoringStatus.MANUAL_VERIFICATION_REQUIRED]: 'نیازمند بررسی',
  [EffectiveMonitoringStatus.DISABLED]: 'غیرفعال',
};

export const CHANNEL_STATUS_LABELS_FA: Record<AccessChannelStatus, string> = {
  [AccessChannelStatus.WORKING]: 'فعال',
  [AccessChannelStatus.BLOCKED]: 'مسدودشده',
  [AccessChannelStatus.UNAVAILABLE]: 'غیرقابل دسترس',
  [AccessChannelStatus.NOT_CONFIGURED]: 'تنظیم‌نشده',
  [AccessChannelStatus.NOT_ATTEMPTED]: 'بررسی‌نشده',
};

export const RETRIEVAL_METHOD_LABELS_FA: Record<string, string> = {
  [RetrievalMethod.DIRECT_HTML]: 'Publisher Page',
  [RetrievalMethod.OFFICIAL_RSS]: 'RSS',
  [RetrievalMethod.PUBLISHER_API]: 'Publisher API',
  [RetrievalMethod.PUBMED_EUTILITIES]: 'PubMed API',
  [RetrievalMethod.CROSSREF_API]: 'Crossref API',
  [RetrievalMethod.EUROPE_PMC_API]: 'Europe PMC API',
  [RetrievalMethod.HYBRID_FALLBACK]: 'API Fallback',
};

export type HealthCheckConditionMode =
  | 'standard'
  | 'strict_fresh'
  | 'api_only'
  | 'rss_only'
  | 'direct_publisher';

export interface SourceChannelProbeResult {
  category: 'API' | 'RSS' | 'DIRECT_HTML';
  name: string;
  url: string | null;
  status: AccessChannelStatus;
  httpStatus: number | null;
  latencyMs: number;
  itemCount: number | null;
  detail: string;
}

export interface SourceHealthCheckItem {
  sourceId: number;
  slug: string;
  journalName: string;
  enabled: boolean;
  isCustomSource: boolean;
  overallStatus: 'OPEN' | 'PARTIAL' | 'BLOCKED' | 'UNAVAILABLE';
  recommendedChannel: string;
  avgLatencyMs: number | null;
  channels: SourceChannelProbeResult[];
}

export interface SourceHealthCheckReport {
  checkedAt: string;
  conditionMode: HealthCheckConditionMode;
  onlyEnabled: boolean;
  timeoutMsUsed: number;
  retriesUsed: number;
  pollIntervalMinutes: number;
  summary: {
    totalSources: number;
    openSources: number;
    partialSources: number;
    blockedSources: number;
    unavailableSources: number;
    apiOpenCount: number;
    rssOpenCount: number;
    directHtmlOpenCount: number;
    avgLatencyMs: number | null;
  };
  results: SourceHealthCheckItem[];
}

