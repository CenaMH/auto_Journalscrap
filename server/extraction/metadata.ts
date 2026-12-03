import * as cheerio from 'cheerio';
import { extractPublisherDatesFromArticleHtml } from './publisherDates';
import { PublisherDateVerification } from '../../shared/types';

export interface ExtractedArticlePageData {
  title: string | null;
  subtitle: string | null;
  authors: string[];
  doi: string | null;
  canonicalUrl: string;
  abstract: string | null;
  articleType: string | null;
  dateVerification: PublisherDateVerification;
}

export function normalizeDoi(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
    .trim()
    .toLowerCase();
  if (!/^10\.\d{4,9}\/\S+$/.test(cleaned)) return null;
  return cleaned;
}

export function normalizeCanonicalUrl(rawUrl: string, fallbackUrl: string): string {
  try {
    const u = new URL(rawUrl, fallbackUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return fallbackUrl;
    }
    u.hash = '';
    // Remove common tracking query parameters while keeping meaningful identifiers
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'rss', 'dgcid']) {
      u.searchParams.delete(key);
    }
    let normalized = u.toString();
    if (normalized.endsWith('/') && u.pathname.length > 1) {
      normalized = normalized.slice(0, -1);
    }
    return normalized;
  } catch {
    return fallbackUrl;
  }
}

function cleanText(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function extractArticleMetadataFromHtml(
  html: string,
  pageUrl: string,
  retrievedAtUtc?: string
): ExtractedArticlePageData {
  const $ = cheerio.load(html);

  // 1. Canonical URL
  const canonicalHref =
    $('link[rel="canonical"]').attr('href') ||
    $('meta[property="og:url"]').attr('content') ||
    pageUrl;
  const canonicalUrl = normalizeCanonicalUrl(canonicalHref, pageUrl);

  // 2. Title
  let title =
    cleanText($('meta[name="citation_title"]').attr('content')) ||
    cleanText($('meta[name="DC.Title"], meta[name="dc.Title"], meta[name="dc.title"]').attr('content')) ||
    cleanText($('h1.article-title, h1.c-article-title, h1.wi-article-title, h1.meta-article-title, article h1, h1').first().text()) ||
    cleanText($('meta[property="og:title"]').attr('content'));

  // 3. Subtitle
  let subtitle =
    cleanText($('meta[name="citation_subtitle"]').attr('content')) ||
    cleanText(
      $(
        '.article-subtitle, .c-article-subtitle, .meta-article-subtitle, h2.subtitle, .article-header__subtitle, [data-test="article-subtitle"]'
      )
        .first()
        .text()
    );

  // 4. DOI
  const rawDoi =
    $('meta[name="citation_doi"]').attr('content') ||
    $('meta[name="DC.Identifier"], meta[name="dc.Identifier"], meta[name="dc.identifier"]').attr('content') ||
    $('meta[name="prism.doi"]').attr('content') ||
    $('a[href*="doi.org/10."]').first().attr('href') ||
    (html.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/)?.[1] ?? null);
  const doi = normalizeDoi(rawDoi);

  // 5. Authors
  const authors: string[] = [];
  $('meta[name="citation_author"], meta[name="DC.Creator"], meta[name="dc.Creator"]').each((_, el) => {
    const val = cleanText($(el).attr('content'));
    if (val && !authors.includes(val)) authors.push(val);
  });
  if (authors.length === 0) {
    $('.authors-list .author-name, .c-article-author-list__item a, .contrib-group .author, [data-test="author-name"]').each(
      (_, el) => {
        const val = cleanText($(el).text());
        if (val && !authors.includes(val)) authors.push(val);
      }
    );
  }

  // 6. Article Type
  let articleType =
    cleanText($('meta[name="citation_article_type"]').attr('content')) ||
    cleanText($('meta[name="DC.Type"], meta[name="dc.Type"]').attr('content')) ||
    cleanText(
      $('.article-type, .c-article-identifiers__item, .meta-article-type, .article-header__type, [data-test="article-type"]')
        .first()
        .text()
    );

  // 7. JSON-LD supplement (never overrides publisher date verification which handles JSON-LD separately)
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text();
    if (!raw?.trim()) return;
    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed)
        ? parsed
        : parsed['@graph'] && Array.isArray(parsed['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        if (!title && typeof node.headline === 'string') title = cleanText(node.headline);
        if (!title && typeof node.name === 'string') title = cleanText(node.name);
        if (!subtitle && typeof node.alternativeHeadline === 'string') subtitle = cleanText(node.alternativeHeadline);
        if (!articleType && typeof node.articleSection === 'string') articleType = cleanText(node.articleSection);
        if (authors.length === 0 && Array.isArray(node.author)) {
          for (const a of node.author) {
            const name = typeof a === 'string' ? cleanText(a) : cleanText(a?.name);
            if (name && !authors.includes(name)) authors.push(name);
          }
        }
      }
    } catch {
      // Ignore invalid JSON-LD
    }
  });

  // 8. Abstract extraction (prefer full structured abstract sections over short meta descriptions)
  const abstractSelectors = [
    '#Abs1-content',
    '#abstracts',
    'section[data-title="Abstract"]',
    'section[aria-label="Abstract"]',
    'section.abstract',
    'div.abstract',
    'div[data-testid="abstract"]',
    '.abstract-content',
    '.hlFld-Abstract',
    '.Abstracts',
    '.article-abstract',
    '.article__abstract',
    '.abstract-text',
    '.article-full-text .abstract',
    '.section#abstract-1',
    '.c-article-section__content',
    '#abstract',
    '[data-test="abstract-content"]',
    '.abstractSection',
    '.summary-text',
  ];

  let abstract: string | null = null;
  for (const selector of abstractSelectors) {
    const el = $(selector).first();
    if (el.length > 0) {
      // Skip non-abstract c-article-section__content if another heading clearly precedes it
      if (selector === '.c-article-section__content') {
        const sectionHeading = el.closest('section').find('h2, h3').first().text().trim().toLowerCase();
        if (sectionHeading && !/abstract|summary/.test(sectionHeading)) {
          continue;
        }
      }
      const text = cleanText(el.text());
      if (text && (text.length >= 40 || (text.length >= 25 && /\b(?:background|objective|methods|results|conclusions?)\b/i.test(text)))) {
        abstract = text.replace(/^(?:Abstract|Summary)\s*:?\s*/i, '').trim();
        break;
      }
    }
  }

  if (!abstract) {
    const citationAbstracts = $('meta[name="citation_abstract"]')
      .map((_, el) => cleanText($(el).attr('content')))
      .get()
      .filter((val): val is string => Boolean(val));
    const joinedCitationAbstract = citationAbstracts.length > 0 ? citationAbstracts.join(' ').trim() : null;

    const metaAbstract =
      joinedCitationAbstract ||
      cleanText($('meta[name="DC.Description"], meta[name="dc.Description"], meta[name="dc.description"]').attr('content')) ||
      cleanText($('meta[name="description"]').attr('content'));
    if (metaAbstract && metaAbstract.length >= 40) {
      abstract = metaAbstract.replace(/^(?:Abstract|Summary)\s*:?\s*/i, '').trim();
    }
  }

  // Also inspect JSON-LD for abstract/description if HTML sections yielded nothing
  if (!abstract) {
    $('script[type="application/ld+json"]').each((_, el) => {
      if (abstract) return;
      const raw = $(el).text();
      if (!raw?.trim()) return;
      try {
        const parsed = JSON.parse(raw);
        const nodes = Array.isArray(parsed)
          ? parsed
          : parsed['@graph'] && Array.isArray(parsed['@graph'])
            ? parsed['@graph']
            : [parsed];
        for (const node of nodes) {
          if (!node || typeof node !== 'object') continue;
          const candidate =
            typeof node.abstract === 'string'
              ? cleanText(node.abstract)
              : typeof node.description === 'string'
                ? cleanText(node.description)
                : null;
          if (candidate && candidate.length >= 60) {
            abstract = candidate.replace(/^(?:Abstract|Summary)\s*:?\s*/i, '').trim();
            break;
          }
        }
      } catch {
        // Ignore invalid JSON-LD
      }
    });
  }

  // 9. Authoritative publication date verification from this individual publisher page
  const dateVerification = extractPublisherDatesFromArticleHtml(html, canonicalUrl, retrievedAtUtc);

  return {
    title,
    subtitle,
    authors,
    doi,
    canonicalUrl,
    abstract,
    articleType,
    dateVerification,
  };
}

/**
 * Reconstructs plain-text abstract from an OpenAlex `abstract_inverted_index` object.
 */
export function decodeOpenAlexInvertedIndex(
  invertedIndex: Record<string, number[]> | null | undefined
): string | null {
  if (!invertedIndex || typeof invertedIndex !== 'object') return null;
  const tokens: Array<{ pos: number; word: string }> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number' && Number.isFinite(pos) && pos >= 0) {
        tokens.push({ pos, word });
      }
    }
  }
  if (tokens.length === 0) return null;
  tokens.sort((a, b) => a.pos - b.pos);
  const text = tokens.map((t) => t.word).join(' ').replace(/\s+/g, ' ').trim();
  return text.length >= 40 ? text : null;
}

function titleTokensMatch(expectedTitle: string, candidateTitle: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);
  const a = new Set(norm(expectedTitle));
  const b = new Set(norm(candidateTitle));
  if (a.size < 3 || b.size < 3) return false;
  let overlap = 0;
  for (const w of a) {
    if (b.has(w)) overlap++;
  }
  return overlap / Math.max(a.size, b.size) >= 0.7;
}

/**
 * Supplementary metadata lookup from Crossref / OpenAlex / Europe PMC ONLY for missing DOI, authors, or abstract.
 * CRITICAL RULE: NEVER substitutes publication dates from external APIs.
 */
export async function fetchSupplementaryMetadata(params: {
  doi: string | null;
  pmid?: string | null;
  title: string;
  timeoutMs: number;
}): Promise<{
  abstract: string | null;
  abstractSource: string | null;
  authors: string[];
  doi: string | null;
}> {
  const { doi, pmid = null, title, timeoutMs } = params;
  const perCallTimeout = Math.min(timeoutMs || 6000, 5000);
  let abstract: string | null = null;
  let abstractSource: string | null = null;
  let authors: string[] = [];
  let resolvedDoi: string | null = doi;

  // 1. Crossref REST API (by DOI)
  if (doi) {
    try {
      const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'SystematicReviewMonitor/1.0 (mailto:research-monitor@localhost)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(perCallTimeout),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          message?: {
            abstract?: string;
            author?: Array<{ given?: string; family?: string; name?: string }>;
          };
        };
        const msg = json.message;
        if (msg) {
          const strippedAbstract = msg.abstract
            ? cheerio.load(msg.abstract).text().replace(/\s+/g, ' ').trim()
            : null;
          if (strippedAbstract && strippedAbstract.length >= 40) {
            abstract = strippedAbstract;
            abstractSource = 'Crossref API';
          }
          authors = (msg.author || [])
            .map((a) => (a.name ? a.name : [a.given, a.family].filter(Boolean).join(' ')).trim())
            .filter(Boolean);
        }
      }
    } catch {
      // Proceed to next fallback
    }
  }

  // 2. OpenAlex API fallback (by DOI -> abstract_inverted_index)
  if ((!abstract || authors.length === 0) && doi) {
    try {
      const url = `https://api.openalex.org/works/${encodeURIComponent(`https://doi.org/${doi}`)}`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'SystematicReviewMonitor/1.0 (mailto:research-monitor@localhost)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(perCallTimeout),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          abstract_inverted_index?: Record<string, number[]> | null;
          authorships?: Array<{ author?: { display_name?: string } }>;
        };
        if (!abstract && json.abstract_inverted_index) {
          const reconstructed = decodeOpenAlexInvertedIndex(json.abstract_inverted_index);
          if (reconstructed) {
            abstract = reconstructed;
            abstractSource = 'OpenAlex API';
          }
        }
        if (authors.length === 0 && Array.isArray(json.authorships)) {
          authors = json.authorships
            .map((a) => a.author?.display_name?.trim() || '')
            .filter(Boolean);
        }
      }
    } catch {
      // Proceed to Europe PMC fallback
    }
  }

  // 3. Europe PMC REST fallback (by DOI, PMID, or verified exact Title)
  if (!abstract && (doi || pmid || (title && title.trim().length >= 20))) {
    try {
      const query = doi
        ? `DOI:"${doi}"`
        : pmid
          ? `EXT_ID:${pmid}`
          : `TITLE:"${title.trim().replace(/"/g, '')}"`;
      const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&resultType=core&pageSize=3`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'SystematicReviewMonitor/1.0 (mailto:research-monitor@localhost)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(perCallTimeout),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          resultList?: {
            result?: Array<{
              title?: string;
              doi?: string;
              abstractText?: string;
              authorString?: string;
            }>;
          };
        };
        const candidates = json.resultList?.result || [];
        for (const cand of candidates) {
          if (!doi && !pmid && cand.title && !titleTokensMatch(title, cand.title)) {
            continue;
          }
          const cleaned = cand.abstractText
            ? cheerio.load(cand.abstractText).text().replace(/\s+/g, ' ').trim()
            : null;
          if (cleaned && cleaned.length >= 40) {
            abstract = cleaned;
            abstractSource = 'Europe PMC API';
            if (!resolvedDoi && cand.doi) {
              resolvedDoi = normalizeDoi(cand.doi);
            }
            if (authors.length === 0 && cand.authorString) {
              authors = cand.authorString
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
            }
            break;
          }
        }
      }
    } catch {
      // Ignore network errors on optional enrichment
    }
  }

  return {
    abstract,
    abstractSource,
    authors,
    doi: resolvedDoi,
  };
}
