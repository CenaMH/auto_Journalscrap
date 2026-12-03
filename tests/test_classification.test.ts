import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyArticleRuleBased } from '../server/classification/rules';
import {
  DetectionBasis,
  ReviewCategory,
  SystematicReviewStatus,
} from '../shared/types';

test('1. Systematic Review explicitly in the title', () => {
  const res = classifyArticleRuleBased({
    title: 'Effects of SGLT2 Inhibitors on Heart Failure Hospitalization: A Systematic Review',
    abstract:
      'We systematically searched MEDLINE, Embase, and Cochrane Library from inception to November 2026 using predefined inclusion and exclusion criteria. Two independent reviewers screened 2,410 records, extracted data independently, and assessed risk of bias using RoB 2 according to PRISMA guidelines. Evidence was synthesized across 18 eligible randomized controlled trials.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.SYSTEMATIC_REVIEW));
  assert.ok(res.detectionBases.includes(DetectionBasis.TITLE));
  assert.equal(res.systematicReviewStatus, SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED);
  assert.ok(res.methodologicalIndicators.length >= 4);
});

test('2. Systematic Review detected ONLY through the abstract (title has no review terms)', () => {
  const res = classifyArticleRuleBased({
    title: 'Effects of Digital Interventions on Blood Pressure Control',
    abstract:
      'We searched MEDLINE, Embase, and Cochrane Library for randomized trials evaluating mobile blood pressure interventions. We applied predefined inclusion and exclusion criteria, two independent reviewers screened titles and full-text articles, extracted data from eligible studies, assessed risk of bias with RoB 2, and synthesized findings across eligible studies following PRISMA methodology.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.SYSTEMATIC_REVIEW));
  assert.ok(!res.detectionBases.includes(DetectionBasis.TITLE));
  assert.ok(
    res.detectionBases.includes(DetectionBasis.ABSTRACT) ||
      res.detectionBases.includes(DetectionBasis.METHODOLOGICAL_DESCRIPTION)
  );
  assert.equal(res.systematicReviewStatus, SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED);
});

test('3. Meta-Analysis in the subtitle', () => {
  const res = classifyArticleRuleBased({
    title: 'Anticoagulation Strategies in Older Adults With Atrial Fibrillation',
    subtitle: 'A Updated Meta-Analysis of Randomized Trials',
    abstract:
      'We pooled effect estimates from 12 published clinical trials using a random-effects meta-analysis model to evaluate stroke and bleeding outcomes.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.META_ANALYSIS));
  assert.ok(res.detectionBases.includes(DetectionBasis.SUBTITLE));
  // Section 5: Meta-Analysis alone without systematic search/criteria must NOT automatically be confirmed as SR
  assert.notEqual(res.systematicReviewStatus, SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED);
});

test('4. Network Meta-Analysis in the title', () => {
  const res = classifyArticleRuleBased({
    title: 'Comparative Effectiveness of Antihypertensive Regimens: A Network Meta-Analysis',
    abstract:
      'We searched PubMed, Embase, and Cochrane CENTRAL using predefined eligibility criteria. Two reviewers independently screened studies and extracted data from 44 trials, assessed risk of bias, and performed a Bayesian network meta-analysis.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.NETWORK_META_ANALYSIS));
  assert.ok(res.detectionBases.includes(DetectionBasis.TITLE));
  assert.ok(
    res.systematicReviewStatus === SystematicReviewStatus.SYSTEMATIC_REVIEW_CONFIRMED ||
      res.systematicReviewStatus === SystematicReviewStatus.SYSTEMATIC_REVIEW_PROBABLE
  );
});

test('5. Individual Participant Data Synthesis in the title', () => {
  const res = classifyArticleRuleBased({
    title: 'Statin Therapy Across Age Groups: An Individual Participant Data Meta-Analysis',
    abstract:
      'We searched MEDLINE and Embase with predefined eligibility criteria, screened trials, obtained individual participant data from 28 eligible trials, evaluated risk of bias, and performed one-stage individual participant data synthesis.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.INDIVIDUAL_PARTICIPANT_DATA_SYNTHESIS));
  assert.ok(res.detectionBases.includes(DetectionBasis.TITLE));
});

test('6. Scoping Review in the title (retained & flagged, NOT strict systematic review)', () => {
  const res = classifyArticleRuleBased({
    title: 'Artificial Intelligence Triage Tools in Emergency Departments: A Scoping Review',
    abstract:
      'We conducted a scoping review following PRISMA-ScR guidelines across MEDLINE and Scopus to map the breadth of literature on AI triage tools without formal risk-of-bias appraisal.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.SCOPING_REVIEW));
  assert.equal(res.systematicReviewStatus, SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW);
});

test('7. Umbrella Review in the title', () => {
  const res = classifyArticleRuleBased({
    title: 'Dietary Patterns and Cardiometabolic Risk: An Umbrella Review',
    abstract:
      'We synthesized published meta-analyses of observational and interventional studies across MEDLINE and Embase with predefined inclusion and exclusion criteria to summarize credibility of evidence.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.UMBRELLA_REVIEW));
  assert.ok(res.detectionBases.includes(DetectionBasis.TITLE));
});

test('8. Overview of Reviews in the title', () => {
  const res = classifyArticleRuleBased({
    title: 'Interventions for Chronic Low Back Pain: An Overview of Reviews',
    abstract:
      'This overview of systematic reviews summarizes Cochrane reviews evaluating pharmacological and physical therapies for adults with chronic low back pain.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.OVERVIEW_OF_REVIEWS));
  assert.ok(res.detectionBases.includes(DetectionBasis.TITLE));
});

test('9. Narrative Review with no systematic methodology', () => {
  const res = classifyArticleRuleBased({
    title: 'Recent Advances in Sepsis Management: A Narrative Review',
    abstract:
      'This narrative review discusses recent pathophysiological concepts and clinical updates in early sepsis resuscitation based on selected landmark publications and expert commentary.',
  });

  assert.equal(res.isFlagged, false);
  assert.equal(res.systematicReviewStatus, SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW);
});

test('10. Article with unavailable abstract (flagged title preserved as MANUAL_REVIEW_REQUIRED; non-flagged title not falsely flagged)', () => {
  const flaggedWithoutAbstract = classifyArticleRuleBased({
    title: 'Surgical vs Medical Therapy for Refractory Epilepsy: A Systematic Review',
    abstract: null,
    abstractUnavailableReason: 'HTTP 403 Cloudflare protection blocked abstract extraction.',
  });
  assert.equal(flaggedWithoutAbstract.isFlagged, true);
  assert.ok(flaggedWithoutAbstract.detectedCategories.includes(ReviewCategory.SYSTEMATIC_REVIEW));
  assert.equal(
    flaggedWithoutAbstract.systematicReviewStatus,
    SystematicReviewStatus.MANUAL_REVIEW_REQUIRED
  );
  assert.equal(flaggedWithoutAbstract.requiresManualReview, true);

  const nonFlaggedWithoutAbstract = classifyArticleRuleBased({
    title: 'Hospital Admissions During Winter Respiratory Surges in Ontario',
    abstract: null,
    abstractUnavailableReason: 'Abstract not available on publisher page.',
  });
  assert.equal(nonFlaggedWithoutAbstract.isFlagged, false);
  assert.equal(
    nonFlaggedWithoutAbstract.systematicReviewStatus,
    SystematicReviewStatus.NOT_SYSTEMATIC_REVIEW
  );
});

test('11. Article that requires manual review (ambiguous evidence synthesis without clear systematic methodology)', () => {
  const res = classifyArticleRuleBased({
    title: 'Biomarkers for Early Alzheimer Detection: A Quantitative Evidence Synthesis',
    abstract:
      'We summarize recent biomarker studies evaluating plasma phosphorylated tau assays and present an updated quantitative summary of diagnostic accuracy.',
  });

  assert.equal(res.isFlagged, true);
  assert.ok(res.detectedCategories.includes(ReviewCategory.OTHER_RELEVANT_EVIDENCE_SYNTHESIS));
  assert.equal(res.systematicReviewStatus, SystematicReviewStatus.MANUAL_REVIEW_REQUIRED);
  assert.equal(res.requiresManualReview, true);
});
