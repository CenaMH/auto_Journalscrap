import { ReviewCategory } from '../../shared/types';

export interface CategoryPhraseConfig {
  category: ReviewCategory;
  phrases: string[];
}

export const DEFAULT_DETECTION_DICTIONARY: Record<ReviewCategory, string[]> = {
  [ReviewCategory.SYSTEMATIC_REVIEW]: [
    'systematic review',
    'systematic reviews',
    'systematic literature review',
    'systematic literature reviews',
    'systematic evidence review',
    'systematic review and meta-analysis',
    'updated systematic review',
    'living systematic review',
    'living review',
    'cochrane systematic review',
    'rapid systematic review',
    'systematic critical review',
    'comparative effectiveness review',
    'diagnostic test accuracy review',
    'health technology assessment',
    'systematically reviewed',
  ],
  [ReviewCategory.META_ANALYSIS]: [
    'meta-analysis',
    'metaanalysis',
    'meta-analyses',
    'meta-analytic',
    'meta-regression',
    'pooled meta-analysis',
    'pooled analysis',
    'bayesian meta-analysis',
    'dose-response meta-analysis',
    'cumulative meta-analysis',
    'subgroup meta-analysis',
  ],
  [ReviewCategory.NETWORK_META_ANALYSIS]: [
    'network meta-analysis',
    'network meta-analyses',
    'bayesian network meta-analysis',
    'frequentist network meta-analysis',
    'indirect treatment comparison',
    'mixed treatment comparison',
    'multiple treatments meta-analysis',
    'component network meta-analysis',
  ],
  [ReviewCategory.INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS]: [
    'individual participant data meta-analysis',
    'individual participant data synthesis',
    'individual participant data systematic review',
    'individual participant data network meta-analysis',
    'individual patient data meta-analysis',
    'individual patient data synthesis',
    'meta-analysis of individual participant data',
    'meta-analysis of individual patient data',
    'synthesis of individual participant data',
    'synthesis of individual patient data',
    'systematic review of individual participant data',
    'ipd meta-analysis',
    'ipd-ma',
  ],
  [ReviewCategory.SCOPING_REVIEW]: [
    'scoping review',
    'scoping reviews',
    'scoping literature review',
    'systematic scoping review',
    'scoping study',
    'scoping evidence review',
  ],
  [ReviewCategory.UMBRELLA_REVIEW]: [
    'umbrella review',
    'umbrella reviews',
    'umbrella systematic review',
    'umbrella meta-analysis',
  ],
  [ReviewCategory.OVERVIEW_OF_REVIEWS]: [
    'overview of reviews',
    'overview of systematic reviews',
    'overviews of reviews',
    'overviews of systematic reviews',
    'review of systematic reviews',
    'review of reviews',
    'meta-review of systematic reviews',
    'tertiary review',
  ],
  [ReviewCategory.OTHER_RELEVANT_EVIDENCE_SYNTHESIS]: [
    'evidence synthesis',
    'evidence syntheses',
    'qualitative evidence synthesis',
    'mixed methods systematic review',
    'mixed-methods review',
    'rapid review',
    'realist review',
    'realist synthesis',
    'integrative review',
    'living evidence synthesis',
    'systematic mapping review',
    'mapping review',
    'evidence gap map',
    'evidence and gap map',
    'meta-synthesis',
    'meta-ethnography',
  ],
};

/**
 * Builds a tolerant regex for a phrase that handles case-insensitivity,
 * hyphen/space equivalence, and common plural forms.
 */
export function buildTolerantPhraseRegex(phrase: string): RegExp {
  const escaped = phrase
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // Allow hyphen or space interchangeably
    .replace(/[\s-]+/g, '[\\s-]+');
  return new RegExp(`\\b${escaped}\\b`, 'gi');
}

export interface MethodologicalRule {
  id: string;
  label: string;
  domain:
    | 'search_strategy'
    | 'databases'
    | 'eligibility'
    | 'selection'
    | 'extraction'
    | 'risk_of_bias'
    | 'prisma_protocol'
    | 'synthesis_pooling';
  weight: number;
  patterns: RegExp[];
}

export const METHODOLOGICAL_RULES: MethodologicalRule[] = [
  {
    id: 'bibliographic_databases',
    label: 'Multiple bibliographic databases searched',
    domain: 'databases',
    weight: 2.0,
    patterns: [
      /\b(medline|pubmed|embase|cochrane\s+(?:library|central|database|register)|web\s+of\s+science|scopus|psycinfo|cinahl|ovid|lilacs|google\s+scholar|clinicaltrials\.gov|epistemonikos|who\s+ictrp|pedro|emcare|sciencedirect)\b/i,
    ],
  },
  {
    id: 'systematic_search',
    label: 'Systematic literature search strategy',
    domain: 'search_strategy',
    weight: 1.8,
    patterns: [
      /\bsystematic(?:ally)?\s+(?:searched|literature\s+search|search\s+strategy|identified\s+studies)\b/i,
      /\bsearched\s+(?:electronic\s+)?databases\b/i,
      /\belectronic\s+databases\s+were\s+searched\b/i,
      /\bliterature\s+search\s+was\s+(?:conducted|performed|carried\s+out)\b/i,
      /\bcomprehensive\s+(?:literature\s+)?search\b/i,
      /\bsearch(?:ed)?\s+from\s+(?:inception|database\s+inception)\b/i,
      /\b(?:medical\s+subject\s+headings|mesh\s+terms|search\s+terms\s+included)\b/i,
    ],
  },
  {
    id: 'eligibility_criteria',
    label: 'Predefined eligibility / inclusion-exclusion criteria',
    domain: 'eligibility',
    weight: 1.5,
    patterns: [
      /\b(?:predefined|prespecified|pre-specified)\s+(?:inclusion|exclusion|eligibility)\s+criteria\b/i,
      /\binclusion\s+and\s+exclusion\s+criteria\b/i,
      /\beligible\s+(?:studies|trials|rcts|cohort\s+studies|articles)\b/i,
      /\b(?:studies|trials)\s+were\s+(?:included|eligible)\s+if\b/i,
      /\bpico[ts]?\s+(?:framework|criteria|format)\b/i,
    ],
  },
  {
    id: 'study_selection',
    label: 'Structured study screening and selection',
    domain: 'selection',
    weight: 1.5,
    patterns: [
      /\b(?:two|three|independent)\s+(?:reviewers|authors|investigators)\s+(?:independently\s+)?(?:screened|selected|reviewed|assessed|evaluated)\b/i,
      /\btitle\s+and\s+abstract\s+screening\b/i,
      /\bfull[- ]text\s+(?:screening|review|assessment)\b/i,
      /\bscreened\s+(?:\d[\d,]*\s+)?(?:records|titles|abstracts|citations|studies|articles)\b/i,
      /\bdisagreements\s+were\s+resolved\s+(?:by|through)\s+(?:consensus|discussion|third\s+reviewer)\b/i,
    ],
  },
  {
    id: 'data_extraction',
    label: 'Structured data extraction from primary studies',
    domain: 'extraction',
    weight: 1.5,
    patterns: [
      /\bdata\s+(?:were\s+)?extracted\s+(?:independently|from\s+(?:eligible|included)\s+studies|in\s+duplicate)\b/i,
      /\bextracted\s+data\s+from\s+(?:published|eligible|included|primary)\s+(?:studies|trials)\b/i,
      /\bstandardized\s+data\s+extraction\b/i,
      /\b(?:two|independent)\s+(?:reviewers|authors)\s+extracted\b/i,
    ],
  },
  {
    id: 'risk_of_bias',
    label: 'Risk-of-bias / quality / certainty appraisal',
    domain: 'risk_of_bias',
    weight: 2.0,
    patterns: [
      /\brisk[- ]of[- ]bias\b/i,
      /\b(?:rob\s*2|robins-i|newcastle[- ]ottawa|quadas-?2|amstar|jbi\s+critical\s+appraisal|grade\s+(?:approach|framework|methodology|assessment)|certainty\s+of\s+(?:the\s+)?evidence)\b/i,
      /\bmethodological\s+quality\s+(?:was\s+)?(?:assessed|evaluated)\b/i,
      /\bquality\s+assessment\s+was\s+(?:conducted|performed|assessed)\b/i,
    ],
  },
  {
    id: 'prisma_protocol',
    label: 'PRISMA reporting or registered review protocol (PROSPERO)',
    domain: 'prisma_protocol',
    weight: 2.0,
    patterns: [
      /\bprisma(?:-[a-z]+)?\b/i,
      /\bprospero\b/i,
      /\b(?:registered|published)\s+(?:review\s+)?protocol\b/i,
      /\bcochrane\s+handbook\b/i,
    ],
  },
  {
    id: 'evidence_synthesis_pooling',
    label: 'Quantitative or qualitative synthesis across studies',
    domain: 'synthesis_pooling',
    weight: 1.6,
    patterns: [
      /\b(?:random[- ]effects|fixed[- ]effects?)\s+(?:meta[- ]analysis|model|pooling|synthesis)\b/i,
      /\b(?:pooled|synthesized|synthesised)\s+(?:findings|results|data|estimates|effect\s+sizes|odds\s+ratios?|risk\s+ratios?|hazard\s+ratios?)\s+(?:across|from)\s+(?:eligible|included|\d+)\s+(?:studies|trials)\b/i,
      /\b(?:i2|i²|heterogeneity\s+was\s+assessed|funnel\s+plot|publication\s+bias|forest\s+plot|leave-one-out)\b/i,
      /\bsynthesi[sz](?:ed|ing)\s+(?:the\s+)?(?:evidence|findings)\s+across\s+(?:eligible|included)?\s*studies\b/i,
      /\bquantitative\s+(?:and\s+qualitative\s+)?(?:evidence\s+)?synthesis\b/i,
      /\b(?:pooled\s+(?:odds|risk|hazard)\s+ratios?|standardized\s+mean\s+differences?|weighted\s+mean\s+differences?)\b/i,
    ],
  },
];

export const NARRATIVE_REVIEW_EXCLUSION_PATTERNS: RegExp[] = [
  /\bnarrative\s+review\b/i,
  /\bnon[- ]systematic\s+review\b/i,
  /\bclinical\s+update\b/i,
  /\bexpert\s+(?:opinion|commentary|perspective)\b/i,
  /\bstate[- ]of[- ]the[- ]art\s+review\b/i,
];
