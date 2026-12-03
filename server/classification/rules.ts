import {
  ClassificationResult,
  DetectionBasis,
  MethodologicalIndicatorHit,
  PhraseMatch,
  ReviewCategory,
  SystematicReviewStatus,
} from '../../shared/types';
import {
  DEFAULT_DETECTION_DICTIONARY,
  METHODOLOGICAL_RULES,
  NARRATIVE_REVIEW_EXCLUSION_PATTERNS,
  buildTolerantPhraseRegex,
} from './categories';

export interface ArticleClassificationInput {
  title: string;
  subtitle?: string | null;
  abstract?: string | null;
  abstractUnavailableReason?: string | null;
  articleType?: string | null;
  journal?: string | null;
  customDictionary?: Partial<Record<ReviewCategory, string[]>>;
}

function splitSentences(text: string): string[] {
  // Normalize structured abstract section headings (e.g. "METHODS: ..." or "Objectives ...") so sentence boundary splitting stays clean
  const normalized = text
    .replace(/\b(BACKGROUND|OBJECTIVES?|METHODS?|RESULTS?|CONCLUSIONS?|DATA SOURCES|STUDY SELECTION|DATA EXTRACTION|SYNTHESIS)\s*:/gi, '$1. ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function countDistinctDatabases(text: string): number {
  const dbPatterns = [
    /\bmedline\b/i,
    /\bpubmed\b/i,
    /\bembase\b/i,
    /\bcochrane\b/i,
    /\bweb\s+of\s+science\b/i,
    /\bscopus\b/i,
    /\bpsycinfo\b/i,
    /\bcinahl\b/i,
    /\blilacs\b/i,
    /\bovid\b/i,
    /\bgoogle\s+scholar\b/i,
    /\bclinicaltrials\.gov\b/i,
    /\bepistemonikos\b/i,
    /\bpedro\b/i,
  ];
  return dbPatterns.filter((rx) => rx.test(text)).length;
}

function mergeDictionaries(
  custom?: Partial<Record<ReviewCategory, string[]>>
): Record<ReviewCategory, string[]> {
  if (!custom) return DEFAULT_DETECTION_DICTIONARY;
  const merged = { ...DEFAULT_DETECTION_DICTIONARY };
  for (const key of Object.values(ReviewCategory)) {
    if (Array.isArray(custom[key]) && custom[key]!.length > 0) {
      merged[key] = Array.from(new Set([...DEFAULT_DETECTION_DICTIONARY[key], ...custom[key]!]));
    }
  }
  return merged;
}

/**
 * Two-stage rule-based biomedical evidence synthesis screening & methodological classifier.
 *
 * Stage 1 (Screening): Identifies all target categories from Title, Subtitle, Abstract,
 *   Publisher Article Type, and Methodological Description.
 * Stage 2 (Methodological Assessment): Separately assesses whether the article meets
 *   strict systematic review methodology (CONFIRMED / PROBABLE / NOT_SYSTEMATIC_REVIEW / MANUAL_REVIEW_REQUIRED).
 */
export function classifyArticleRuleBased(input: ArticleClassificationInput): ClassificationResult {
  const dictionary = mergeDictionaries(input.customDictionary);
  const title = (input.title || '').trim();
  const subtitle = input.subtitle?.trim() || null;
  const abstract = input.abstract?.trim() || null;
  const articleType = input.articleType?.trim() || null;

  const phraseMatches: PhraseMatch[] = [];
  const seenPhraseKeys = new Set<string>();
  const categoryMap = new Map<
    ReviewCategory,
    { bases: Set<DetectionBasis>; phrases: Set<string> }
  >();

  const recordMatch = (
    category: ReviewCategory,
    matchedText: string,
    basis: DetectionBasis
  ) => {
    const dedupKey = `${category}|${basis}|${matchedText.toLowerCase().trim()}`;
    if (seenPhraseKeys.has(dedupKey)) return;
    seenPhraseKeys.add(dedupKey);

    phraseMatches.push({
      category,
      matchedText,
      basis,
      originalTitle: title,
      originalSubtitle: subtitle,
    });
    if (!categoryMap.has(category)) {
      categoryMap.set(category, { bases: new Set(), phrases: new Set() });
    }
    const entry = categoryMap.get(category)!;
    entry.bases.add(basis);
    entry.phrases.add(matchedText);
  };

  const scanTextForCategories = (text: string | null, basis: DetectionBasis) => {
    if (!text) return;
    for (const category of Object.values(ReviewCategory)) {
      const phrases = dictionary[category] || [];
      for (const phrase of phrases) {
        const rx = buildTolerantPhraseRegex(phrase);
        let m: RegExpExecArray | null;
        while ((m = rx.exec(text)) !== null) {
          recordMatch(category, m[0], basis);
          break; // one match per phrase per text block
        }
      }
    }
  };

  // Stage 1A: Title, Subtitle, and Publisher Article Type screening
  scanTextForCategories(title, DetectionBasis.TITLE);
  scanTextForCategories(subtitle, DetectionBasis.SUBTITLE);
  scanTextForCategories(articleType, DetectionBasis.PUBLISHER_ARTICLE_TYPE);

  // Stage 1B: Abstract phrase screening + methodological indicator analysis
  scanTextForCategories(abstract, DetectionBasis.ABSTRACT);

  const methodologicalIndicators: MethodologicalIndicatorHit[] = [];
  const supportingSentencesSet = new Set<string>();
  const matchedDomains = new Set<string>();
  let methodologyScore = 0;

  if (abstract) {
    const sentences = splitSentences(abstract);
    const dbCount = countDistinctDatabases(abstract);

    for (const rule of METHODOLOGICAL_RULES) {
      let matchedSentence: string | null = null;
      for (const sentence of sentences) {
        if (rule.patterns.some((rx) => rx.test(sentence))) {
          matchedSentence = sentence;
          break;
        }
      }
      if (matchedSentence) {
        // For databases rule, require either >=2 databases OR explicit search context
        if (
          rule.id === 'bibliographic_databases' &&
          dbCount < 2 &&
          !/search|screen|identif/i.test(matchedSentence)
        ) {
          continue;
        }
        methodologicalIndicators.push({
          indicator: rule.label,
          category: rule.domain,
          matchedSentence,
        });
        supportingSentencesSet.add(matchedSentence);
        matchedDomains.add(rule.domain);
        methodologyScore += rule.weight + (rule.id === 'bibliographic_databases' && dbCount >= 2 ? 0.6 : 0);
      }
    }

    // Check if abstract implicitly describes systematic review methodology without naming it in title
    const coreSrSignals = [
      matchedDomains.has('databases') || matchedDomains.has('search_strategy'),
      matchedDomains.has('eligibility'),
      matchedDomains.has('selection') || matchedDomains.has('extraction'),
      matchedDomains.has('risk_of_bias') || matchedDomains.has('prisma_protocol'),
      matchedDomains.has('synthesis_pooling'),
    ].filter(Boolean).length;

    if (coreSrSignals >= 3 && !categoryMap.has(ReviewCategory.SYSTEMATIC_REVIEW)) {
      // Do not falsely tag a Scoping/Umbrella/Overview review as SYSTEMATIC_REVIEW solely from search signals
      const isDistinctNonSrType =
        categoryMap.has(ReviewCategory.SCOPING_REVIEW) ||
        categoryMap.has(ReviewCategory.UMBRELLA_REVIEW) ||
        categoryMap.has(ReviewCategory.OVERVIEW_OF_REVIEWS);
      if (!isDistinctNonSrType) {
        recordMatch(
          ReviewCategory.SYSTEMATIC_REVIEW,
          `Methodological indicators (${coreSrSignals} core domains)`,
          DetectionBasis.METHODOLOGICAL_DESCRIPTION
        );
        categoryMap.get(ReviewCategory.SYSTEMATIC_REVIEW)!.bases.add(DetectionBasis.ABSTRACT);
      }
    } else if (
      coreSrSignals >= 2 &&
      categoryMap.size === 0 &&
      (matchedDomains.has('databases') || matchedDomains.has('search_strategy') || matchedDomains.has('prisma_protocol')) &&
      (matchedDomains.has('synthesis_pooling') ||
        matchedDomains.has('risk_of_bias') ||
        matchedDomains.has('selection') ||
        matchedDomains.has('eligibility'))
    ) {
      recordMatch(
        ReviewCategory.SYSTEMATIC_REVIEW,
        `Partial methodological indicators (${coreSrSignals} core domains)`,
        DetectionBasis.METHODOLOGICAL_DESCRIPTION
      );
      categoryMap.get(ReviewCategory.SYSTEMATIC_REVIEW)!.bases.add(DetectionBasis.ABSTRACT);
    }

    // Refine Network Meta-Analysis & IPD if detected in abstract
    if (
      /\bnetwork\s+meta[- ]analy/i.test(abstract) &&
      !categoryMap.has(ReviewCategory.NETWORK_META_ANALYSIS)
    ) {
      recordMatch(ReviewCategory.NETWORK_META_ANALYSIS, 'network meta-analysis', DetectionBasis.ABSTRACT);
    }
    if (
      /\bindividual\s+(?:participant|patient)[- ]data\b/i.test(abstract) &&
      /\b(?:meta[- ]analy|synthes|pool)/i.test(abstract) &&
      !categoryMap.has(ReviewCategory.INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS)
    ) {
      recordMatch(
        ReviewCategory.INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS,
        'individual participant data synthesis',
        DetectionBasis.ABSTRACT
      );
    }
  }

  // If title/subtitle had an IPD match or Network Meta-Analysis match, avoid redundant generic META_ANALYSIS noise
  // ONLY if the phrase itself was purely a substring of the more specific phrase, unless meta-analysis also appears independently.
  const detectedCategories = Array.from(categoryMap.keys());
  const detectionBasesSet = new Set<DetectionBasis>();
  const categoryDetections = detectedCategories.map((category) => {
    const info = categoryMap.get(category)!;
    for (const b of info.bases) detectionBasesSet.add(b);
    return {
      category,
      bases: Array.from(info.bases),
      matchedPhrases: Array.from(info.phrases),
    };
  });

  const isFlagged = detectedCategories.length > 0;
  const uncertaintyNotes: string[] = [];

  // Check explicit narrative / non-systematic review indicators
  const combinedText = [title, subtitle, abstract].filter(Boolean).join(' ');
  const isExplicitNarrative = NARRATIVE_REVIEW_EXCLUSION_PATTERNS.some((rx) => rx.test(combinedText));

  // Stage 2: Separate Systematic Review Methodological Classification
  let systematicReviewStatus: SystematicReviewStatus = SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW;
  let confidence = 0.25;
  let requiresManualReview = false;
  let explanation = '';

  const hasSrCategory = detectedCategories.includes(ReviewCategory.SYSTEMATIC_REVIEW);
  const hasScoping = detectedCategories.includes(ReviewCategory.SCOPING_REVIEW);
  const hasUmbrella = detectedCategories.includes(ReviewCategory.UMBRELLA_REVIEW);
  const hasOverview = detectedCategories.includes(ReviewCategory.OVERVIEW_OF_REVIEWS);
  const hasMetaOnly =
    detectedCategories.includes(ReviewCategory.META_ANALYSIS) && !hasSrCategory;
  const hasNma = detectedCategories.includes(ReviewCategory.NETWORK_META_ANALYSIS);
  const hasIpd = detectedCategories.includes(ReviewCategory.INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS);

  const hasSearchAndCriteria =
    (matchedDomains.has('databases') || matchedDomains.has('search_strategy')) &&
    (matchedDomains.has('eligibility') || matchedDomains.has('selection') || matchedDomains.has('extraction'));
  const hasAppraisalOrProtocol =
    matchedDomains.has('risk_of_bias') || matchedDomains.has('prisma_protocol');

  // Case A: Abstract unavailable
  if (!abstract) {
    if (isFlagged) {
      systematicReviewStatus = SystematicReviewStatus.MANUAL_REVIEW_REQUIRED;
      requiresManualReview = true;
      confidence = 0.45;
      const reason = input.abstractUnavailableReason || 'چکیده مقاله از صفحه ناشر قابل استخراج نبود.';
      uncertaintyNotes.push(reason);
      explanation = `مقاله بر اساس عنوان یا زیرعنوان (${detectedCategories.join(', ')}) پرچم‌گذاری شد، اما به دلیل در دسترس نبودن چکیده امکان راستی‌آزمایی روش‌شناسی مرور نظام‌مند وجود ندارد و بررسی دستی الزامی است.`;
    } else {
      systematicReviewStatus = SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW;
      requiresManualReview = false;
      confidence = 0.2;
      uncertaintyNotes.push(
        input.abstractUnavailableReason || 'چکیده در دسترس نبود و عنوان/زیرعنوان نشانه‌ای از مرور نظام‌مند نداشت.'
      );
      explanation = 'عنوان و زیرعنوان نشانه‌ای از دسته‌های سنتز شواهد نداشتند و چکیده نیز در دسترس نبود؛ در تاریخچه داخلی نگهداری شد.';
    }
  } else if (!isFlagged) {
    // Case B: Not flagged at all (including narrative reviews without systematic methods)
    systematicReviewStatus = SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW;
    confidence = isExplicitNarrative ? 0.92 : 0.85;
    explanation = isExplicitNarrative
      ? 'مقاله به‌عنوان مرور روایی (Narrative Review) یا دیدگاه بدون روش‌شناسی جست‌وجوی نظام‌مند شناسایی شد.'
      : 'هیچ نشانه عنوانی، زیرعنوانی یا روش‌شناختی از مرور نظام‌مند یا سایر سنتزهای شواهد هدف در چکیده مشاهده نشد.';
  } else if (isExplicitNarrative && methodologyScore < 4.5) {
    // Flagged phrase appeared incidentally in a narrative review without systematic methodology
    systematicReviewStatus = SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW;
    confidence = 0.78;
    uncertaintyNotes.push('در متن به مرور روایی/غیرنظام‌مند اشاره شده و شواهد کافی از روش‌شناسی نظام‌مند یافت نشد.');
    explanation = 'اگرچه کلیدواژه‌ای مرتبط مشاهده شد، اما ساختار چکیده بیانگر مرور روایی بدون جست‌وجو و ارزیابی نظام‌مند است.';
  } else if (hasScoping && !hasSrCategory) {
    // Section 5: Scoping Review must be retained & flagged even if it does not meet strict SR criteria
    systematicReviewStatus = SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW;
    confidence = 0.88;
    explanation = 'مرور حیطه‌ای (Scoping Review) شناسایی و حفظ شد؛ این دسته به‌عنوان سنتز شواهد جداگانه پرچم‌گذاری می‌شود و معیار سخت‌گیرانه مرور نظام‌مند کلاسیک محسوب نمی‌گردد.';
  } else if ((hasUmbrella || hasOverview) && !hasSrCategory) {
    // Umbrella Review / Overview of Reviews retained as distinct evidence synthesis category
    systematicReviewStatus = hasSearchAndCriteria
      ? SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE
      : SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW;
    confidence = 0.8;
    uncertaintyNotes.push('مقاله در دسته مرور چتری یا مرور بر مرورها قرار دارد و ارزیابی روش‌شناسی سطح دوم توصیه می‌شود.');
    explanation = 'مقاله به‌عنوان مرور چتری (Umbrella Review) یا مرور بر مرورها (Overview of Reviews) شناسایی و در دسته مستقل سنتز شواهد نگهداری شد.';
  } else {
    // Evaluate strict systematic review methodology
    const isCochraneCdsr =
      /cochrane/i.test(input.journal || '') && /review/i.test(articleType || title);

    if (
      (hasSearchAndCriteria && (hasAppraisalOrProtocol || matchedDomains.has('synthesis_pooling')) && methodologyScore >= 5.0) ||
      (hasSrCategory && hasSearchAndCriteria && methodologyScore >= 4.5) ||
      (isCochraneCdsr && methodologyScore >= 3.0)
    ) {
      systematicReviewStatus = SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED;
      confidence = Math.min(0.97, 0.72 + methodologyScore * 0.03);
      explanation = `روش‌شناسی مرور نظام‌مند بر اساس شواهد چکیده تأیید شد (${methodologicalIndicators.length} شاخص روش‌شناختی شامل جست‌وجوی پایگاه‌ها، معیارهای ورود و سنتز/ارزیابی سوگیری).`;
    } else if (
      (hasSrCategory && methodologyScore >= 2.5) ||
      ((hasNma || hasIpd) && hasSearchAndCriteria) ||
      (methodologyScore >= 3.5 && (matchedDomains.has('databases') || matchedDomains.has('search_strategy')))
    ) {
      systematicReviewStatus = SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE;
      confidence = Math.min(0.82, 0.55 + methodologyScore * 0.04);
      uncertaintyNotes.push('بخشی از جزئیات کامل روش‌شناسی (مانند ارزیابی خطر سوگیری یا پروتکل) در چکیده ذکر نشده است.');
      explanation = `مقاله به احتمال زیاد از روش‌شناسی مرور نظام‌مند استفاده کرده است (${methodologicalIndicators.length} شاخص در چکیده)، اما تأیید قطعی نیازمند بررسی جزئیات بیشتر است.`;
    } else if (hasMetaOnly && !hasSearchAndCriteria) {
      // Section 5: A Meta-Analysis must NOT automatically be considered a systematic review solely because the term appears in its title
      systematicReviewStatus = SystematicReviewStatus.MANUAL_REVIEW_REQUIRED;
      requiresManualReview = true;
      confidence = 0.52;
      uncertaintyNotes.push('عبارت متاآنالیز شناسایی شد اما شواهد کافی از جست‌وجوی نظام‌مند چندپایگاهی و غربالگری در چکیده وجود ندارد.');
      explanation = 'مقاله به‌عنوان متاآنالیز پرچم‌گذاری شد، اما صرف وجود عبارت متاآنالیز به معنای مرور نظام‌مند نیست؛ به دلیل نبود شواهد کافی از جست‌وجوی نظام‌مند در چکیده، بررسی دستی توصیه می‌شود.';
    } else {
      systematicReviewStatus = SystematicReviewStatus.MANUAL_REVIEW_REQUIRED;
      requiresManualReview = true;
      confidence = 0.48;
      uncertaintyNotes.push('عبارت مرتبط با سنتز شواهد شناسایی شد ولی جزئیات روش‌شناسی در چکیده برای طبقه‌بندی قطعی کافی نیست.');
      explanation = 'مقاله بر اساس کلیدواژه یا دسته انتشار پرچم‌گذاری شد اما شواهد روش‌شناختی چکیده برای تأیید یا رد قطعی مرور نظام‌مند ناکافی است؛ نیازمند بررسی دستی.';
    }
  }

  return {
    isFlagged,
    detectedCategories,
    detectionBases: Array.from(detectionBasesSet),
    categoryDetections,
    phraseMatches,
    systematicReviewStatus,
    confidence: Number(confidence.toFixed(2)),
    explanation,
    supportingSentences: Array.from(supportingSentencesSet).slice(0, 6),
    methodologicalIndicators,
    uncertaintyNotes,
    requiresManualReview,
    classificationSource: 'RULE_BASED',
    aiRawAssessment: null,
  };
}
