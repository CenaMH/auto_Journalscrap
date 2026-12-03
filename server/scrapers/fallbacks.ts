import * as cheerio from 'cheerio';
import {
  AccessChannelStatus,
  ChannelDiagnosticEntry,
  RetrievalMethod,
} from '../../shared/types';
import { normalizeCanonicalUrl, normalizeDoi } from '../extraction/metadata';
import {
  DiscoveredListingItem,
  HttpFetchOptions,
  HttpFetcher,
  normalizeLooseDateToIso,
  parseRssOrAtomFeed,
} from './base';

let lastPubMedCallMs = 0;

async function throttlePubMed(hasApiKey: boolean, allowLocalInTests?: boolean) {
  if (allowLocalInTests) return;
  const minInterval = hasApiKey ? 150 : 420;
  const now = Date.now();
  const wait = lastPubMedCallMs + minInterval - now;
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
  lastPubMedCallMs = Date.now();
}

export interface OpmlFeedEntry {
  title: string;
  text: string;
  xmlUrl: string;
  htmlUrl: string | null;
}

/**
 * Parses an OPML feed directory XML document and returns all RSS/Atom outline entries.
 */
export function parseOpmlFeeds(opmlXml: string, baseUrl: string): OpmlFeedEntry[] {
  const $ = cheerio.load(opmlXml, { xmlMode: true });
  const entries: OpmlFeedEntry[] = [];
  const seen = new Set<string>();

  $('outline').each((_, el) => {
    const $el = $(el);
    const rawXmlUrl = ($el.attr('xmlUrl') || $el.attr('xmlurl') || '').trim();
    if (!rawXmlUrl) return;
    const xmlUrl = normalizeCanonicalUrl(rawXmlUrl, baseUrl);
    if (seen.has(xmlUrl)) return;
    seen.add(xmlUrl);

    entries.push({
      title: ($el.attr('title') || $el.attr('text') || '').trim(),
      text: ($el.attr('text') || $el.attr('title') || '').trim(),
      xmlUrl,
      htmlUrl: ($el.attr('htmlUrl') || $el.attr('htmlurl') || '').trim() || null,
    });
  });

  return entries;
}

/**
 * Performs official BMJ RSS autodiscovery and OPML parsing to locate the
 * "BMJ - Latest Research" feed without guessing URLs.
 */
export async function discoverBmjRssFromDirectoryAndOpml(params: {
  directoryUrls: string[];
  opmlUrls: string[];
  targetFeedTitle: string;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
}): Promise<{
  items: DiscoveredListingItem[];
  feedUrl: string | null;
  diagnostic: ChannelDiagnosticEntry;
}> {
  const { directoryUrls, opmlUrls, targetFeedTitle, fetcher, fetchOptions, maxItems } = params;
  const candidateFeeds: Array<{ title: string; url: string; priority: number }> = [];
  const discoveredOpmlUrls = new Set<string>(opmlUrls);
  const errors: string[] = [];

  const targetLower = targetFeedTitle.toLowerCase();

  // Step 1: Inspect official HTML feed directory pages for <link rel="alternate">, OPML links, and RSS links
  for (const dirUrl of directoryUrls) {
    try {
      const res = await fetcher.fetchText(dirUrl, fetchOptions);
      if (res.blockedReason || res.status >= 400) {
        errors.push(`${dirUrl}: ${res.blockedReason || `HTTP ${res.status}`}`);
        continue;
      }

      const $ = cheerio.load(res.body);
      $('link[rel="alternate"][type*="rss"], link[rel="alternate"][type*="atom"], link[rel="alternate"][type*="xml"]').each(
        (_, el) => {
          const href = $(el).attr('href');
          const title = ($(el).attr('title') || '').trim();
          if (!href) return;
          const fullUrl = normalizeCanonicalUrl(href, res.finalUrl);
          const prio = title.toLowerCase().includes(targetLower)
            ? 100
            : /latest\s+research/i.test(title)
              ? 90
              : /research/i.test(title)
                ? 70
                : 40;
          candidateFeeds.push({ title: title || 'BMJ RSS', url: fullUrl, priority: prio });
        }
      );

      $('a[href]').each((_, el) => {
        const href = ($(el).attr('href') || '').trim();
        const text = $(el).text().replace(/\s+/g, ' ').trim();
        if (!href) return;
        const fullUrl = normalizeCanonicalUrl(href, res.finalUrl);
        if (/\.opml(\?|$)/i.test(href) || /opml/i.test(text)) {
          discoveredOpmlUrls.add(fullUrl);
          return;
        }
        if (/(\.xml|\.rss|\/rss\/|feeds\.bmj\.com)/i.test(fullUrl)) {
          const prio =
            text.toLowerCase().includes(targetLower)
              ? 100
              : /latest\s+research/i.test(text)
                ? 95
                : /research/i.test(text) || /research/i.test(fullUrl)
                  ? 75
                  : 30;
          candidateFeeds.push({ title: text || 'BMJ RSS', url: fullUrl, priority: prio });
        }
      });
    } catch (err) {
      errors.push(`${dirUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Step 2: Parse OPML feed directory files and find "BMJ - Latest Research"
  for (const opmlUrl of discoveredOpmlUrls) {
    try {
      const res = await fetcher.fetchText(opmlUrl, fetchOptions);
      if (res.blockedReason || res.status >= 400) {
        errors.push(`${opmlUrl}: ${res.blockedReason || `HTTP ${res.status}`}`);
        continue;
      }
      if (!/<opml\b/i.test(res.body)) {
        errors.push(`${opmlUrl}: Response is not valid OPML XML`);
        continue;
      }
      const outlines = parseOpmlFeeds(res.body, res.finalUrl);
      for (const entry of outlines) {
        const combined = `${entry.title} ${entry.text}`.toLowerCase();
        const prio = combined.includes(targetLower)
          ? 120
          : /bmj.*latest\s+research/i.test(combined)
            ? 110
            : /latest\s+research/i.test(combined)
              ? 95
              : /bmj.*research/i.test(combined)
                ? 80
                : 10;
        if (prio >= 80) {
          candidateFeeds.push({ title: entry.title || entry.text, url: entry.xmlUrl, priority: prio });
        }
      }
    } catch (err) {
      errors.push(`${opmlUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Deduplicate and sort candidates by highest priority first
  const uniqueCandidates = Array.from(
    new Map(
      candidateFeeds
        .sort((a, b) => b.priority - a.priority)
        .map((c) => [c.url, c])
    ).values()
  );

  // Step 3: Validate the discovered feed URLs
  for (const cand of uniqueCandidates) {
    try {
      const res = await fetcher.fetchText(cand.url, fetchOptions);
      if (res.blockedReason || res.status >= 400) {
        errors.push(`${cand.url}: ${res.blockedReason || `HTTP ${res.status}`}`);
        continue;
      }
      if (!/<(?:rss|feed|rdf:RDF)\b/i.test(res.body)) {
        errors.push(`${cand.url}: Not a valid RSS/Atom XML document`);
        continue;
      }
      const parsed = parseRssOrAtomFeed(res.body, res.finalUrl, maxItems, `Official RSS (${cand.title})`);
      if (parsed.length > 0) {
        return {
          items: parsed,
          feedUrl: res.finalUrl,
          diagnostic: {
            channel: 'Official RSS / OPML',
            status: AccessChannelStatus.WORKING,
            url: res.finalUrl,
            itemCount: parsed.length,
            detail: `Discovered feed "${cand.title}" via official directory/OPML (${parsed.length} records).`,
          },
        };
      }
    } catch (err) {
      errors.push(`${cand.url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const anyBlocked = errors.some((e) => /403|cloudflare|challenge/i.test(e));
  return {
    items: [],
    feedUrl: null,
    diagnostic: {
      channel: 'Official RSS / OPML',
      status: anyBlocked ? AccessChannelStatus.BLOCKED : AccessChannelStatus.UNAVAILABLE,
      detail: errors.length > 0 ? errors.slice(0, 2).join(' | ') : 'No valid BMJ Latest Research RSS feed reachable.',
    },
  };
}

/**
 * Validates that a candidate journal name/ISSN matches the expected journal identity.
 */
export function matchesJournalIdentity(params: {
  candidateJournal?: string | null;
  candidateIssns?: string[];
  expectedIssns: string[];
  expectedNames: string[];
}): boolean {
  const normIssns = new Set(
    params.expectedIssns.map((i) => i.replace(/[^0-9xX]/g, '').toLowerCase()).filter(Boolean)
  );
  if (params.candidateIssns && params.candidateIssns.length > 0) {
    for (const issn of params.candidateIssns) {
      const clean = issn.replace(/[^0-9xX]/g, '').toLowerCase();
      if (clean && normIssns.has(clean)) return true;
    }
  }
  const candName = (params.candidateJournal || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!candName) return false;
  return params.expectedNames.some((exp) => {
    const cleanExp = exp.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    return candName === cleanExp || candName.includes(cleanExp) || cleanExp.includes(candName);
  });
}

/**
 * Priority 3 (BMC Medicine): Official Springer Nature Meta / Metadata API.
 * Uses SPRINGER_NATURE_API_KEY from environment (never hardcoded).
 * NOTE: API dates are stored strictly as API metadata, NEVER as publisher-page-verified dates.
 */
export async function fetchSpringerNatureApiRecords(params: {
  issn: string;
  journalMatchNames: string[];
  apiKey: string | null | undefined;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
}): Promise<{
  items: DiscoveredListingItem[];
  endpointUsed: string | null;
  diagnostic: ChannelDiagnosticEntry;
}> {
  const { issn, journalMatchNames, apiKey, fetcher, fetchOptions, maxItems } = params;
  if (!apiKey || !apiKey.trim()) {
    return {
      items: [],
      endpointUsed: null,
      diagnostic: {
        channel: 'Springer Nature API',
        status: AccessChannelStatus.NOT_CONFIGURED,
        detail: 'SPRINGER_NATURE_API_KEY environment variable is not configured.',
      },
    };
  }

  const encodedQuery = encodeURIComponent(`issn:${issn}`);
  const encodedKey = encodeURIComponent(apiKey.trim());
  const endpoints = [
    `https://api.springernature.com/meta/v2/json?q=${encodedQuery}&s=1&p=${maxItems}&api_key=${encodedKey}`,
    `https://api.springernature.com/metadata/json?q=${encodedQuery}&s=1&p=${maxItems}&api_key=${encodedKey}`,
  ];

  const errors: string[] = [];
  for (const endpoint of endpoints) {
    const safeDisplayUrl = endpoint.replace(/api_key=[^&]+/i, 'api_key=***');
    try {
      const res = await fetcher.fetchText(endpoint, fetchOptions);
      if (res.status === 401 || res.status === 403) {
        errors.push(`${safeDisplayUrl}: HTTP ${res.status} (invalid or unauthorized API key)`);
        continue;
      }
      if (res.blockedReason || res.status >= 400) {
        errors.push(`${safeDisplayUrl}: ${res.blockedReason || `HTTP ${res.status}`}`);
        continue;
      }

      const json = JSON.parse(res.body) as {
        records?: Array<{
          doi?: string;
          title?: string;
          publicationName?: string;
          issn?: string;
          eIssn?: string;
          publicationDate?: string;
          onlineDate?: string;
          contentType?: string;
          abstract?: string | { p?: string | string[] };
          creators?: Array<{ creator?: string }>;
          url?: Array<{ format?: string; value?: string }>;
        }>;
      };

      const records = Array.isArray(json.records) ? json.records : [];
      const items: DiscoveredListingItem[] = [];

      for (const rec of records) {
        if (items.length >= maxItems) break;
        const title = (rec.title || '').replace(/\s+/g, ' ').trim();
        if (!title) continue;

        const okJournal = matchesJournalIdentity({
          candidateJournal: rec.publicationName,
          candidateIssns: [rec.issn || '', rec.eIssn || ''].filter(Boolean),
          expectedIssns: [issn],
          expectedNames: journalMatchNames,
        });
        if (!okJournal) continue;

        const doi = normalizeDoi(rec.doi);
        const htmlUrl =
          rec.url?.find((u) => u.format === 'html' && u.value)?.value ||
          rec.url?.find((u) => u.value)?.value ||
          (doi ? `https://doi.org/${doi}` : '');
        if (!htmlUrl) continue;

        let abstractText: string | null = null;
        if (typeof rec.abstract === 'string') {
          abstractText = rec.abstract.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        } else if (rec.abstract && typeof rec.abstract === 'object' && rec.abstract.p) {
          const parts = Array.isArray(rec.abstract.p) ? rec.abstract.p : [rec.abstract.p];
          abstractText = parts.join(' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
        if (abstractText && abstractText.length < 30) abstractText = null;

        const authors = (rec.creators || [])
          .map((c) => (c.creator || '').trim())
          .filter(Boolean);

        const apiDate = normalizeLooseDateToIso(rec.onlineDate || rec.publicationDate);

        items.push({
          title,
          subtitle: null,
          articleUrl: normalizeCanonicalUrl(htmlUrl, htmlUrl),
          originalPublisherUrl: normalizeCanonicalUrl(htmlUrl, htmlUrl),
          sourceListingUrl: safeDisplayUrl,
          sourceRecordUrl: safeDisplayUrl,
          listingDateText: apiDate || rec.onlineDate || rec.publicationDate || null,
          feedGuid: doi || htmlUrl,
          doiHint: doi,
          authorsHint: authors,
          abstractHint: abstractText,
          abstractSourceHint: abstractText ? 'Springer Nature Meta API' : null,
          articleTypeHint: rec.contentType || null,
          discoverySource: 'Springer Nature Meta API',
          retrievalMethod: RetrievalMethod.PUBLISHER_API,
        });
      }

      if (items.length > 0) {
        return {
          items,
          endpointUsed: safeDisplayUrl,
          diagnostic: {
            channel: 'Springer Nature API',
            status: AccessChannelStatus.WORKING,
            url: safeDisplayUrl,
            itemCount: items.length,
            detail: `Retrieved ${items.length} validated BMC Medicine records via Springer Nature API.`,
          },
        };
      }
      errors.push(`${safeDisplayUrl}: Returned 0 matching journal records`);
    } catch (err) {
      errors.push(`${safeDisplayUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    items: [],
    endpointUsed: null,
    diagnostic: {
      channel: 'Springer Nature API',
      status: AccessChannelStatus.UNAVAILABLE,
      detail: errors.join(' | '),
    },
  };
}

/**
 * Priority 5: PubMed E-utilities (esearch + efetch XML) with strict journal identity validation
 * and full abstract extraction.
 */
export async function fetchPubMedJournalRecords(params: {
  pubmedQuery: string;
  expectedIssns: string[];
  journalMatchNames: string[];
  ncbiApiKey?: string | null;
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
}): Promise<{
  items: DiscoveredListingItem[];
  endpointUsed: string | null;
  diagnostic: ChannelDiagnosticEntry;
}> {
  const { pubmedQuery, expectedIssns, journalMatchNames, ncbiApiKey, fetcher, fetchOptions, maxItems } = params;
  const apiKeySuffix = ncbiApiKey?.trim() ? `&api_key=${encodeURIComponent(ncbiApiKey.trim())}` : '';
  const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(
    pubmedQuery
  )}&retmax=${maxItems}&sort=pub_date&retmode=json${apiKeySuffix}`;
  const safeSearchUrl = searchUrl.replace(/api_key=[^&]+/i, 'api_key=***');

  try {
    await throttlePubMed(Boolean(ncbiApiKey), fetchOptions.allowLocalInTests);
    const searchRes = await fetcher.fetchText(searchUrl, fetchOptions);
    if (searchRes.blockedReason || searchRes.status >= 400) {
      return {
        items: [],
        endpointUsed: null,
        diagnostic: {
          channel: 'PubMed E-utilities',
          status: AccessChannelStatus.UNAVAILABLE,
          url: safeSearchUrl,
          detail: searchRes.blockedReason || `HTTP ${searchRes.status}`,
        },
      };
    }

    const searchJson = JSON.parse(searchRes.body) as {
      esearchresult?: { idlist?: string[] };
    };
    const pmids = (searchJson.esearchresult?.idlist || []).slice(0, maxItems);
    if (pmids.length === 0) {
      return {
        items: [],
        endpointUsed: safeSearchUrl,
        diagnostic: {
          channel: 'PubMed E-utilities',
          status: AccessChannelStatus.UNAVAILABLE,
          url: safeSearchUrl,
          detail: 'PubMed esearch returned 0 PMIDs.',
        },
      };
    }

    await throttlePubMed(Boolean(ncbiApiKey), fetchOptions.allowLocalInTests);
    const fetchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${pmids.join(',')}&retmode=xml${apiKeySuffix}`;
    const fetchRes = await fetcher.fetchText(fetchUrl, fetchOptions);
    if (fetchRes.blockedReason || fetchRes.status >= 400) {
      return {
        items: [],
        endpointUsed: null,
        diagnostic: {
          channel: 'PubMed E-utilities',
          status: AccessChannelStatus.UNAVAILABLE,
          url: safeSearchUrl,
          detail: fetchRes.blockedReason || `efetch HTTP ${fetchRes.status}`,
        },
      };
    }

    const $ = cheerio.load(fetchRes.body, { xmlMode: true });
    const items: DiscoveredListingItem[] = [];

    $('PubmedArticle').each((_, el) => {
      if (items.length >= maxItems) return;
      const $art = $(el);
      const pmid = $art.find('MedlineCitation > PMID').first().text().trim();
      const title = $art.find('Article > ArticleTitle').first().text().replace(/\s+/g, ' ').trim();
      if (!pmid || !title) return;

      const journalTitle = $art.find('Article > Journal > Title').first().text().trim();
      const journalIso = $art.find('Article > Journal > ISOAbbreviation').first().text().trim();
      const foundIssns: string[] = [];
      $art.find('Article > Journal > ISSN, MedlineJournalInfo > ISSNLinking').each((__, iEl) => {
        const v = $(iEl).text().trim();
        if (v) foundIssns.push(v);
      });

      const verifiedJournal =
        matchesJournalIdentity({
          candidateJournal: journalTitle,
          candidateIssns: foundIssns,
          expectedIssns,
          expectedNames: journalMatchNames,
        }) ||
        matchesJournalIdentity({
          candidateJournal: journalIso,
          candidateIssns: foundIssns,
          expectedIssns,
          expectedNames: journalMatchNames,
        });

      if (!verifiedJournal) return;

      const doiRaw =
        $art.find('ArticleIdList > ArticleId[IdType="doi"]').first().text().trim() ||
        $art.find('ELocationID[EIdType="doi"]').first().text().trim() ||
        null;
      const doi = normalizeDoi(doiRaw);
      const pmcid = $art.find('ArticleIdList > ArticleId[IdType="pmc"]').first().text().trim() || null;

      // Structured abstract extraction
      const abstractParts: string[] = [];
      $art.find('Article > Abstract > AbstractText').each((__, absEl) => {
        const $a = $(absEl);
        const label = ($a.attr('Label') || '').trim();
        const text = $a.text().replace(/\s+/g, ' ').trim();
        if (!text) return;
        abstractParts.push(label ? `${label}: ${text}` : text);
      });
      const abstractText = abstractParts.length > 0 ? abstractParts.join('\n') : null;

      const authors: string[] = [];
      $art.find('Article > AuthorList > Author').each((__, auEl) => {
        const $au = $(auEl);
        const collective = $au.find('CollectiveName').first().text().trim();
        if (collective) {
          authors.push(collective);
          return;
        }
        const fore = $au.find('ForeName').first().text().trim();
        const last = $au.find('LastName').first().text().trim();
        const full = [fore, last].filter(Boolean).join(' ').trim();
        if (full) authors.push(full);
      });

      const pubTypes: string[] = [];
      $art.find('Article > PublicationTypeList > PublicationType').each((__, ptEl) => {
        const pt = $(ptEl).text().trim();
        if (pt) pubTypes.push(pt);
      });

      // Extract PubMed date strictly as pubmedPubDate (NEVER substituted as publisher-page-verified date)
      const pubDateNode = $art.find('Article > ArticleDate[DateType="Electronic"]').first();
      const fallbackPubDateNode = $art.find('Article > Journal > JournalIssue > PubDate').first();
      const dateNode = pubDateNode.length > 0 ? pubDateNode : fallbackPubDateNode;
      const yr = dateNode.find('Year').first().text().trim();
      const mo = dateNode.find('Month').first().text().trim();
      const dy = dateNode.find('Day').first().text().trim();
      const rawPubDate = [yr, mo, dy].filter(Boolean).join(' ') || null;
      const pubmedPubDate = normalizeLooseDateToIso(rawPubDate) || rawPubDate;

      const pubmedUrl = `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
      const publisherUrl = doi ? `https://doi.org/${doi}` : pubmedUrl;

      items.push({
        title,
        subtitle: null,
        articleUrl: publisherUrl,
        originalPublisherUrl: publisherUrl,
        sourceListingUrl: safeSearchUrl,
        sourceRecordUrl: pubmedUrl,
        listingDateText: pubmedPubDate,
        pubmedPubDate,
        feedGuid: `pmid:${pmid}`,
        doiHint: doi,
        pmidHint: pmid,
        pmcidHint: pmcid,
        authorsHint: authors,
        abstractHint: abstractText && abstractText.length >= 30 ? abstractText : null,
        abstractSourceHint: abstractText && abstractText.length >= 30 ? 'PubMed E-utilities' : null,
        articleTypeHint: pubTypes.join('; ') || null,
        discoverySource: 'PubMed E-utilities',
        retrievalMethod: RetrievalMethod.PUBMED_EUTILITIES,
      });
    });

    return {
      items,
      endpointUsed: safeSearchUrl,
      diagnostic: {
        channel: 'PubMed E-utilities',
        status: items.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
        url: safeSearchUrl,
        itemCount: items.length,
        detail:
          items.length > 0
            ? `Retrieved ${items.length} journal-verified records via PubMed E-utilities.`
            : 'PubMed returned records, but none matched verified journal identity.',
      },
    };
  } catch (err) {
    return {
      items: [],
      endpointUsed: null,
      diagnostic: {
        channel: 'PubMed E-utilities',
        status: AccessChannelStatus.UNAVAILABLE,
        url: safeSearchUrl,
        detail: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

/**
 * Priority 4: Crossref API journal works endpoint.
 * Stores Crossref publication date strictly in crossrefPubDate (never as publisher-page-verified date).
 */
export async function fetchCrossrefJournalRecords(params: {
  issns: string[];
  journalMatchNames: string[];
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
}): Promise<{
  items: DiscoveredListingItem[];
  endpointUsed: string | null;
  diagnostic: ChannelDiagnosticEntry;
}> {
  const { issns, journalMatchNames, fetcher, fetchOptions, maxItems } = params;
  const errors: string[] = [];

  for (const issn of issns) {
    const url = `https://api.crossref.org/journals/${encodeURIComponent(issn)}/works?rows=${maxItems}&sort=published&order=desc`;
    try {
      const res = await fetcher.fetchText(url, fetchOptions);
      if (res.blockedReason || res.status >= 400) {
        errors.push(`${issn}: ${res.blockedReason || `HTTP ${res.status}`}`);
        continue;
      }

      const json = JSON.parse(res.body) as {
        message?: {
          items?: Array<{
            DOI?: string;
            URL?: string;
            title?: string[];
            subtitle?: string[];
            'container-title'?: string[];
            ISSN?: string[];
            type?: string;
            abstract?: string;
            author?: Array<{ given?: string; family?: string; name?: string }>;
            'published-online'?: { 'date-parts'?: number[][] };
            'published-print'?: { 'date-parts'?: number[][] };
            published?: { 'date-parts'?: number[][] };
            issued?: { 'date-parts'?: number[][] };
            created?: { 'date-parts'?: number[][]; 'date-time'?: string };
          }>;
        };
      };

      const rawItems = json.message?.items || [];
      const items: DiscoveredListingItem[] = [];

      for (const work of rawItems) {
        if (items.length >= maxItems) break;
        const title = (work.title?.[0] || '').replace(/\s+/g, ' ').trim();
        if (!title) continue;

        const containerTitle = work['container-title']?.[0] || '';
        const okJournal = matchesJournalIdentity({
          candidateJournal: containerTitle,
          candidateIssns: work.ISSN || [issn],
          expectedIssns: issns,
          expectedNames: journalMatchNames,
        });
        if (!okJournal) continue;

        const doi = normalizeDoi(work.DOI);
        const articleUrl = work.URL || (doi ? `https://doi.org/${doi}` : '');
        if (!articleUrl) continue;

        const abstractText = work.abstract
          ? work.abstract.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
          : null;
        const authors = (work.author || [])
          .map((a) => (a.name ? a.name : [a.given, a.family].filter(Boolean).join(' ')).trim())
          .filter(Boolean);

        const fmtParts = (p?: number[]) =>
          p && p.length >= 1
            ? p.length >= 3
              ? `${p[0]}-${String(p[1]).padStart(2, '0')}-${String(p[2]).padStart(2, '0')}`
              : p.length === 2
                ? `${p[0]}-${String(p[1]).padStart(2, '0')}`
                : String(p[0])
            : null;
        const onlineDate = fmtParts(work['published-online']?.['date-parts']?.[0]);
        const fallbackDate = fmtParts(
          work.published?.['date-parts']?.[0] ||
            work.issued?.['date-parts']?.[0] ||
            work['published-print']?.['date-parts']?.[0]
        );
        const createdDate =
          fmtParts(work.created?.['date-parts']?.[0]) ||
          (work.created?.['date-time'] && /^\d{4}-\d{2}-\d{2}/.test(work.created['date-time'])
            ? work.created['date-time'].slice(0, 10)
            : null);

        let crossrefPubDate = onlineDate || fallbackDate;
        if (!onlineDate && createdDate && /^\d{4}-\d{2}-\d{2}$/.test(createdDate)) {
          if (
            !fallbackDate ||
            (/^\d{4}-\d{2}-\d{2}$/.test(fallbackDate) && createdDate < fallbackDate) ||
            /^\d{4}-\d{2}$/.test(fallbackDate) ||
            /^\d{4}$/.test(fallbackDate)
          ) {
            crossrefPubDate = createdDate;
          }
        }

        items.push({
          title,
          subtitle: work.subtitle?.[0]?.trim() || null,
          articleUrl: normalizeCanonicalUrl(articleUrl, articleUrl),
          originalPublisherUrl: normalizeCanonicalUrl(articleUrl, articleUrl),
          sourceListingUrl: url,
          sourceRecordUrl: doi ? `https://api.crossref.org/works/${encodeURIComponent(doi)}` : url,
          listingDateText: crossrefPubDate,
          crossrefPubDate,
          feedGuid: doi || articleUrl,
          doiHint: doi,
          authorsHint: authors,
          abstractHint: abstractText && abstractText.length >= 30 ? abstractText : null,
          abstractSourceHint: abstractText && abstractText.length >= 30 ? 'Crossref API' : null,
          articleTypeHint: work.type || null,
          discoverySource: 'Crossref API',
          retrievalMethod: RetrievalMethod.CROSSREF_API,
        });
      }

      if (items.length > 0) {
        return {
          items,
          endpointUsed: url,
          diagnostic: {
            channel: 'Crossref API',
            status: AccessChannelStatus.WORKING,
            url,
            itemCount: items.length,
            detail: `Retrieved ${items.length} records via Crossref API (ISSN ${issn}).`,
          },
        };
      }
      errors.push(`${issn}: 0 matching works`);
    } catch (err) {
      errors.push(`${issn}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    items: [],
    endpointUsed: null,
    diagnostic: {
      channel: 'Crossref API',
      status: AccessChannelStatus.UNAVAILABLE,
      detail: errors.join(' | '),
    },
  };
}

/**
 * Priority 6: Europe PMC REST API fallback.
 */
export async function fetchEuropePmcJournalRecords(params: {
  issn: string;
  journalMatchNames: string[];
  fetcher: HttpFetcher;
  fetchOptions: HttpFetchOptions;
  maxItems: number;
}): Promise<{
  items: DiscoveredListingItem[];
  endpointUsed: string | null;
  diagnostic: ChannelDiagnosticEntry;
}> {
  const { issn, journalMatchNames, fetcher, fetchOptions, maxItems } = params;
  const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(
    `ISSN:${issn}`
  )}&format=json&resultType=core&pageSize=${maxItems}&sort=${encodeURIComponent('P_PDATE_D desc')}`;

  try {
    const res = await fetcher.fetchText(url, {
      ...fetchOptions,
      timeoutMs: Math.min(fetchOptions.timeoutMs, 10000),
      retries: 0,
    });
    if (res.blockedReason || res.status >= 400) {
      return {
        items: [],
        endpointUsed: null,
        diagnostic: {
          channel: 'Europe PMC API',
          status: AccessChannelStatus.UNAVAILABLE,
          url,
          detail: res.blockedReason || `HTTP ${res.status}`,
        },
      };
    }

    const json = JSON.parse(res.body) as {
      resultList?: {
        result?: Array<{
          pmid?: string;
          pmcid?: string;
          doi?: string;
          title?: string;
          authorString?: string;
          journalTitle?: string;
          journalInfo?: { journal?: { title?: string; issn?: string; essn?: string } };
          abstractText?: string;
          pubTypeList?: { pubType?: string[] };
          firstPublicationDate?: string;
          fullTextUrlList?: { fullTextUrl?: Array<{ url?: string }> };
        }>;
      };
    };

    const records = json.resultList?.result || [];
    const items: DiscoveredListingItem[] = [];

    for (const rec of records) {
      if (items.length >= maxItems) break;
      const title = (rec.title || '').replace(/\s+/g, ' ').trim();
      if (!title) continue;

      const jTitle = rec.journalTitle || rec.journalInfo?.journal?.title || '';
      const jIssns = [rec.journalInfo?.journal?.issn || '', rec.journalInfo?.journal?.essn || ''].filter(Boolean);
      const okJournal = matchesJournalIdentity({
        candidateJournal: jTitle,
        candidateIssns: jIssns.length > 0 ? jIssns : [issn],
        expectedIssns: [issn],
        expectedNames: journalMatchNames,
      });
      if (!okJournal) continue;

      const doi = normalizeDoi(rec.doi);
      const pmid = rec.pmid?.trim() || null;
      const pmcid = rec.pmcid?.trim() || null;
      const epmcRecordUrl = pmid
        ? `https://europepmc.org/article/MED/${pmid}`
        : pmcid
          ? `https://europepmc.org/article/PMC/${pmcid}`
          : url;
      const publisherUrl =
        rec.fullTextUrlList?.fullTextUrl?.[0]?.url ||
        (doi ? `https://doi.org/${doi}` : epmcRecordUrl);

      const abstractText = rec.abstractText
        ? rec.abstractText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
        : null;
      const authors = rec.authorString
        ? rec.authorString.split(',').map((a) => a.trim()).filter(Boolean)
        : [];
      const pubDate = normalizeLooseDateToIso(rec.firstPublicationDate);

      items.push({
        title,
        subtitle: null,
        articleUrl: normalizeCanonicalUrl(publisherUrl, publisherUrl),
        originalPublisherUrl: normalizeCanonicalUrl(publisherUrl, publisherUrl),
        sourceListingUrl: url,
        sourceRecordUrl: epmcRecordUrl,
        listingDateText: pubDate || rec.firstPublicationDate || null,
        pubmedPubDate: pubDate,
        feedGuid: doi || (pmid ? `pmid:${pmid}` : epmcRecordUrl),
        doiHint: doi,
        pmidHint: pmid,
        pmcidHint: pmcid,
        authorsHint: authors,
        abstractHint: abstractText && abstractText.length >= 30 ? abstractText : null,
        abstractSourceHint: abstractText && abstractText.length >= 30 ? 'Europe PMC API' : null,
        articleTypeHint: rec.pubTypeList?.pubType?.join('; ') || null,
        discoverySource: 'Europe PMC API',
        retrievalMethod: RetrievalMethod.EUROPE_PMC_API,
      });
    }

    return {
      items,
      endpointUsed: url,
      diagnostic: {
        channel: 'Europe PMC API',
        status: items.length > 0 ? AccessChannelStatus.WORKING : AccessChannelStatus.UNAVAILABLE,
        url,
        itemCount: items.length,
        detail:
          items.length > 0
            ? `Retrieved ${items.length} records via Europe PMC API.`
            : 'Europe PMC API returned 0 matching records.',
      },
    };
  } catch (err) {
    return {
      items: [],
      endpointUsed: null,
      diagnostic: {
        channel: 'Europe PMC API',
        status: AccessChannelStatus.UNAVAILABLE,
        url,
        detail: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

/**
 * Merges and deduplicates discovered items from multiple retrieval channels (e.g., RSS + PubMed),
 * preferring DOI match -> Canonical URL match -> normalized title match, and enriching missing abstracts/IDs.
 */
export function mergeDiscoveredItems(lists: DiscoveredListingItem[][], maxItems: number): DiscoveredListingItem[] {
  const merged: DiscoveredListingItem[] = [];
  const byDoi = new Map<string, DiscoveredListingItem>();
  const byUrl = new Map<string, DiscoveredListingItem>();
  const byTitle = new Map<string, DiscoveredListingItem>();

  for (const list of lists) {
    for (const item of list) {
      const doiKey = item.doiHint?.toLowerCase() || null;
      const urlKey = item.articleUrl.toLowerCase();
      const titleKey = item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

      const existing =
        (doiKey ? byDoi.get(doiKey) : undefined) ||
        byUrl.get(urlKey) ||
        (titleKey.length >= 16 ? byTitle.get(titleKey) : undefined);

      if (existing) {
        if (!existing.doiHint && item.doiHint) {
          existing.doiHint = item.doiHint;
          byDoi.set(item.doiHint.toLowerCase(), existing);
        }
        if (!existing.pmidHint && item.pmidHint) existing.pmidHint = item.pmidHint;
        if (!existing.pmcidHint && item.pmcidHint) existing.pmcidHint = item.pmcidHint;
        if ((!existing.abstractHint || existing.abstractHint.length < 60) && item.abstractHint) {
          existing.abstractHint = item.abstractHint;
          existing.abstractSourceHint = item.abstractSourceHint || item.discoverySource || existing.abstractSourceHint;
        }
        if ((!existing.authorsHint || existing.authorsHint.length === 0) && item.authorsHint && item.authorsHint.length > 0) {
          existing.authorsHint = item.authorsHint;
        }
        if (!existing.rssPubDate && item.rssPubDate) existing.rssPubDate = item.rssPubDate;
        if (!existing.crossrefPubDate && item.crossrefPubDate) existing.crossrefPubDate = item.crossrefPubDate;
        if (!existing.pubmedPubDate && item.pubmedPubDate) existing.pubmedPubDate = item.pubmedPubDate;
        if (!existing.articleTypeHint && item.articleTypeHint) existing.articleTypeHint = item.articleTypeHint;
        continue;
      }

      if (merged.length >= maxItems) continue;
      const copy: DiscoveredListingItem = { ...item };
      merged.push(copy);
      if (doiKey) byDoi.set(doiKey, copy);
      byUrl.set(urlKey, copy);
      if (titleKey.length >= 16) byTitle.set(titleKey, copy);
    }
  }

  return merged;
}
