import { GoogleGenAI, Type } from '@google/genai';
import {
  ClassificationResult,
  DetectionBasis,
  ReviewCategory,
  SystematicReviewStatus,
} from '../../shared/types';
import { AppConfig } from '../config';

export interface AiStructuredAssessment {
  is_relevant_review: boolean;
  detected_categories: string[];
  detection_basis: string[];
  systematic_review_status: string;
  confidence: number;
  methodological_evidence: string[];
  explanation: string;
  requires_manual_review: boolean;
}

const VALID_CATEGORIES = new Set<string>(Object.values(ReviewCategory));
const VALID_BASES = new Set<string>(Object.values(DetectionBasis));
const VALID_STATUSES = new Set<string>(Object.values(SystematicReviewStatus));

export function validateAiAssessment(raw: unknown): AiStructuredAssessment | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.is_relevant_review !== 'boolean') return null;
  if (!Array.isArray(obj.detected_categories)) return null;
  if (!Array.isArray(obj.detection_basis)) return null;
  if (typeof obj.systematic_review_status !== 'string' || !VALID_STATUSES.has(obj.systematic_review_status)) {
    return null;
  }
  if (typeof obj.confidence !== 'number' || obj.confidence < 0 || obj.confidence > 1) return null;
  if (!Array.isArray(obj.methodological_evidence)) return null;
  if (typeof obj.explanation !== 'string' || obj.explanation.trim().length === 0) return null;
  if (typeof obj.requires_manual_review !== 'boolean') return null;

  return {
    is_relevant_review: obj.is_relevant_review,
    detected_categories: obj.detected_categories.filter((c): c is string => typeof c === 'string' && VALID_CATEGORIES.has(c)),
    detection_basis: obj.detection_basis.filter((b): b is string => typeof b === 'string' && VALID_BASES.has(b)),
    systematic_review_status: obj.systematic_review_status,
    confidence: Number(obj.confidence.toFixed(2)),
    methodological_evidence: obj.methodological_evidence.filter((e): e is string => typeof e === 'string').slice(0, 8),
    explanation: obj.explanation.trim(),
    requires_manual_review: obj.requires_manual_review,
  };
}

/**
 * Optional server-side Gemini semantic classification enhancer.
 * Only executes when AI classification is enabled AND GEMINI_API_KEY is present.
 * Always validates the structured JSON output before merging with the rule-based baseline.
 */
export async function enhanceClassificationWithAI(params: {
  config: AppConfig;
  aiEnabled: boolean;
  title: string;
  subtitle: string | null;
  abstract: string | null;
  articleType: string | null;
  ruleResult: ClassificationResult;
}): Promise<ClassificationResult> {
  const { config, aiEnabled, title, subtitle, abstract, articleType, ruleResult } = params;

  if (!aiEnabled || !config.geminiApiKey || !abstract || abstract.trim().length < 40) {
    return ruleResult;
  }

  try {
    const ai = new GoogleGenAI({
      apiKey: config.geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const prompt = [
      'You are a biomedical research methodology expert evaluating whether a newly published medical journal article is a Systematic Review or other Evidence Synthesis.',
      'Strictly distinguish screening (detected publication category) from methodological confirmation of systematic review methods.',
      'Rules:',
      '- Scoping reviews must be flagged (SCOPING_REVIEW) but are NOT_SYSTEMATIC_REVIEW.',
      '- A meta-analysis without systematic literature search/eligibility/screening is NOT automatically SYSTEMATIC_REVIEW_CONFIRMED.',
      '- Narrative reviews without systematic search/criteria are NOT_SYSTEMATIC_REVIEW.',
      '- Do not fabricate evidence; only cite exact supporting evidence present in the title/subtitle/abstract.',
      '- Write the explanation field in concise, formal Persian.',
      '',
      `Title: ${title}`,
      subtitle ? `Subtitle: ${subtitle}` : 'Subtitle: (none)',
      articleType ? `Publisher Article Type: ${articleType}` : 'Publisher Article Type: (unknown)',
      `Abstract:\n${abstract}`,
    ].join('\n');

    const response = await ai.models.generateContent({
      model: config.geminiModel || 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            is_relevant_review: { type: Type.BOOLEAN },
            detected_categories: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            detection_basis: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            systematic_review_status: { type: Type.STRING },
            confidence: { type: Type.NUMBER },
            methodological_evidence: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            explanation: { type: Type.STRING },
            requires_manual_review: { type: Type.BOOLEAN },
          },
          required: [
            'is_relevant_review',
            'detected_categories',
            'detection_basis',
            'systematic_review_status',
            'confidence',
            'methodological_evidence',
            'explanation',
            'requires_manual_review',
          ],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) return ruleResult;
    const parsed = JSON.parse(rawText);
    const validated = validateAiAssessment(parsed);
    if (!validated) return ruleResult;

    const mergedCategories = Array.from(
      new Set<ReviewCategory>([
        ...ruleResult.detectedCategories,
        ...(validated.detected_categories as ReviewCategory[]),
      ])
    );

    const mergedBases = Array.from(
      new Set<DetectionBasis>([
        ...ruleResult.detectionBases,
        ...(validated.detection_basis as DetectionBasis[]),
      ])
    );

    const isFlagged = ruleResult.isFlagged || (validated.is_relevant_review && mergedCategories.length > 0);
    const mergedSupporting = Array.from(
      new Set([...ruleResult.supportingSentences, ...validated.methodological_evidence])
    ).slice(0, 8);

    return {
      ...ruleResult,
      isFlagged,
      detectedCategories: mergedCategories,
      detectionBases: mergedBases,
      systematicReviewStatus: validated.systematic_review_status as SystematicReviewStatus,
      confidence: validated.confidence,
      explanation: validated.explanation,
      supportingSentences: mergedSupporting,
      requiresManualReview: validated.requires_manual_review,
      classificationSource: 'AI_HYBRID',
      aiRawAssessment: validated as unknown as Record<string, unknown>,
    };
  } catch {
    // Graceful fallback to deterministic rule-based classification if AI call fails
    return ruleResult;
  }
}
