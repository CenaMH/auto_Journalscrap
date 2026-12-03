/**
 * Journal-specific API-First, RSS-Verified Discovery Strategy Registry.
 * Defines precise journal identifiers (ISSNs, DOI prefixes, PubMed journal filters),
 * prioritized primary API connectors, and secondary RSS verification feeds for all 9
 * core journals without relying on generic keyword searches.
 */

export type ApiProviderId = 'springer_nature' | 'pubmed' | 'crossref' | 'europe_pmc';

export interface JournalDiscoveryStrategy {
  slug: string;
  journalName: string;
  issns: string[];
  doiPrefixes: string[];
  journalMatchNames: string[];
  pubmedQuery: string;
  /** Primary APIs executed in priority order during Stage 1. */
  primaryApis: ApiProviderId[];
  /** Secondary/reconciliation APIs executed when primary APIs yield 0 or during periodic reconciliation. */
  secondaryApis: ApiProviderId[];
  /** Official RSS URLs executed during Stage 2 for cross-verification and RSS-only recovery. */
  rssUrls: string[];
  /** Whether BMJ-style directory/OPML autodiscovery should be used in Stage 2. */
  useOpmlAutodiscovery?: boolean;
  opmlDirectoryUrls?: string[];
  opmlUrls?: string[];
  opmlTargetFeedTitle?: string;
  /** Minimum rolling lookback window in days (always >= 7; monthly-batch journals like Cochrane use wider lookback). */
  minLookbackDays: number;
  /** Human-readable notes on journal-specific indexing cadence and verified live behavior. */
  notes: string;
}

export const JOURNAL_STRATEGIES: Record<string, JournalDiscoveryStrategy> = {
  cochrane: {
    slug: 'cochrane',
    journalName: 'Cochrane Library (CDSR)',
    issns: ['1469-493X', '1361-6137'],
    doiPrefixes: ['10.1002/14651858'],
    journalMatchNames: ['Cochrane Database of Systematic Reviews', 'Cochrane Database Syst Rev'],
    pubmedQuery: '("1469-493X"[ISSN] OR "1361-6137"[ISSN] OR "Cochrane Database Syst Rev"[Journal])',
    primaryApis: ['pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: ['https://www.cochranelibrary.com/cdsr/table-of-contents/rss.xml'],
    minLookbackDays: 35, // CDSR indexes in monthly issue batches on Crossref
    notes: 'PubMed + Crossref primary (with Europe PMC secondary). Official RSS/direct HTML frequently behind Cloudflare.',
  },
  bmj: {
    slug: 'bmj',
    journalName: 'BMJ',
    issns: ['1756-1833', '0959-8138'],
    doiPrefixes: ['10.1136/bmj'],
    journalMatchNames: ['BMJ', 'BMJ (Clinical research ed.)', 'British Medical Journal'],
    pubmedQuery: '("1756-1833"[ISSN] OR "0959-8138"[ISSN] OR "BMJ"[Journal]) AND (research[pt] OR "Systematic Review"[pt] OR "Meta-Analysis"[pt] OR "Clinical Trial"[pt])',
    primaryApis: ['pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: [],
    useOpmlAutodiscovery: true,
    opmlDirectoryUrls: ['https://www.bmj.com/about-bmj/resources-readers/rss-feeds'],
    opmlUrls: ['https://www.bmj.com/rss/opml.xml'],
    opmlTargetFeedTitle: 'BMJ - Latest Research',
    minLookbackDays: 7,
    notes: 'PubMed + Crossref primary (with Europe PMC secondary). Official BMJ RSS directory/OPML checked as secondary verification.',
  },
  jama: {
    slug: 'jama',
    journalName: 'JAMA',
    issns: ['1538-3598', '0098-7484'],
    doiPrefixes: ['10.1001/jama'],
    journalMatchNames: ['JAMA'],
    pubmedQuery: '("1538-3598"[ISSN] OR "0098-7484"[ISSN] OR "JAMA"[Journal])',
    primaryApis: ['pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: [
      'https://jamanetwork.com/rss/site_3/onlineFirst_67.xml',
      'https://jamanetwork.com/rss/site_3/67.xml',
    ],
    minLookbackDays: 7,
    notes: 'PubMed + Crossref primary; JAMA Official Online First & Current RSS feeds actively verify and capture early online releases.',
  },
  lancet: {
    slug: 'lancet',
    journalName: 'The Lancet',
    issns: ['0140-6736', '1474-547X'],
    doiPrefixes: ['10.1016/S0140-6736'],
    journalMatchNames: ['The Lancet', 'Lancet'],
    pubmedQuery: '("0140-6736"[ISSN] OR "1474-547X"[ISSN] OR "Lancet"[Journal])',
    primaryApis: ['pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: ['https://www.thelancet.com/rssfeed/lancet_online.xml'],
    minLookbackDays: 7,
    notes: 'PubMed + Crossref primary; The Lancet Online First RSS feed actively verifies and captures newly posted online articles.',
  },
  annals: {
    slug: 'annals',
    journalName: 'Annals of Internal Medicine',
    issns: ['1539-3704', '0003-4819'],
    doiPrefixes: ['10.7326/'],
    journalMatchNames: ['Annals of Internal Medicine', 'Ann Intern Med'],
    pubmedQuery: '("1539-3704"[ISSN] OR "0003-4819"[ISSN] OR "Ann Intern Med"[Journal])',
    primaryApis: ['pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: ['https://www.acpjournals.org/action/showFeed?type=etoc&feed=rss&jc=aim'],
    minLookbackDays: 7,
    notes: 'PubMed + Crossref primary (with Europe PMC secondary); ACP Journals RSS feed checked as secondary verification.',
  },
  jama_network_open: {
    slug: 'jama_network_open',
    journalName: 'JAMA Network Open',
    issns: ['2574-3805'],
    doiPrefixes: ['10.1001/jamanetworkopen'],
    journalMatchNames: ['JAMA Network Open', 'JAMA Netw Open'],
    pubmedQuery: '("2574-3805"[ISSN] OR "JAMA Netw Open"[Journal])',
    primaryApis: ['pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: ['https://jamanetwork.com/rss/site_214/187.xml'],
    minLookbackDays: 7,
    notes: 'PubMed + Crossref primary; JAMA Network Open official RSS actively verifies and captures new online releases.',
  },
  eclinicalmedicine: {
    slug: 'eclinicalmedicine',
    journalName: 'eClinicalMedicine',
    issns: ['2589-5370'],
    doiPrefixes: ['10.1016/j.eclinm'],
    journalMatchNames: ['eClinicalMedicine', 'EClinicalMedicine'],
    pubmedQuery: '("2589-5370"[ISSN] OR "EClinicalMedicine"[Journal])',
    primaryApis: ['pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: ['https://www.thelancet.com/rssfeed/eclinm_online.xml'],
    minLookbackDays: 7,
    notes: 'PubMed + Crossref primary (with Europe PMC secondary); eClinicalMedicine Online First RSS actively cross-verifies.',
  },
  cmaj: {
    slug: 'cmaj',
    journalName: 'CMAJ',
    issns: ['1488-2329', '0820-3946'],
    doiPrefixes: ['10.1503/cmaj'],
    journalMatchNames: ['CMAJ', 'Canadian Medical Association Journal'],
    pubmedQuery: '("1488-2329"[ISSN] OR "0820-3946"[ISSN] OR "CMAJ"[Journal])',
    primaryApis: ['pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: [
      'https://www.cmaj.ca/rss/current.xml',
      'https://www.cmaj.ca/rss/ahead.xml',
    ],
    minLookbackDays: 7,
    notes: 'PubMed + Crossref primary (with Europe PMC secondary); CMAJ official RSS feeds checked when accessible.',
  },
  bmc_medicine: {
    slug: 'bmc_medicine',
    journalName: 'BMC Medicine — Springer Nature',
    issns: ['1741-7015'],
    doiPrefixes: ['10.1186/s12916'],
    journalMatchNames: ['BMC Medicine', 'BMC Med'],
    pubmedQuery: '("1741-7015"[ISSN] OR "BMC Med"[Journal])',
    primaryApis: ['springer_nature', 'pubmed', 'crossref'],
    secondaryApis: ['europe_pmc'],
    rssUrls: ['https://bmcmedicine.biomedcentral.com/articles/most-recent/rss.xml'],
    minLookbackDays: 7,
    notes: 'Springer Nature Meta API (when SPRINGER_NATURE_API_KEY is configured) + PubMed + Crossref primary; BMC RSS secondary.',
  },
};

export function getJournalStrategy(slug: string): JournalDiscoveryStrategy | null {
  return JOURNAL_STRATEGIES[slug] || null;
}
