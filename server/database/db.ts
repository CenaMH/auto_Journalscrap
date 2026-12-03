import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DateTime } from 'luxon';
import {
  AccessChannelStatus,
  EffectiveMonitoringStatus,
  SourceHealthStatus,
  TimingClassification,
} from '../../shared/types';
import { DEFAULT_DETECTION_DICTIONARY } from '../classification/categories';
import {
  DEFAULT_TEHRAN_CYCLE_START_TIME,
  TEHRAN_TZ,
  getMonitoringWindowInfo,
  isArticleOutsideCycleWindow,
  normalizeTehranCycleStartTime,
  parseTehranCycleStartTime,
} from '../monitoring/cycleManager';

export interface DefaultSourceSeed {
  slug: string;
  journalName: string;
  websiteUrl: string;
  adapterType: string;
  enabled: boolean;
  isCustomSource: boolean;
  configJson: Record<string, unknown>;
}

export const DEFAULT_SOURCES: DefaultSourceSeed[] = [
  {
    slug: 'cochrane',
    journalName: 'Cochrane Library (CDSR)',
    websiteUrl: 'https://www.cochranelibrary.com/cdsr/table-of-contents',
    adapterType: 'cochrane',
    enabled: true,
    isCustomSource: false,
    configJson: {
      dynamicMonthlyIssue: true,
      section: 'reviews',
      issn: '1469-493X',
      rssUrls: ['https://www.cochranelibrary.com/cdsr/table-of-contents/rss.xml'],
      pubmedQuery: '"Cochrane Database Syst Rev"[Journal]',
    },
  },
  {
    slug: 'bmj',
    journalName: 'BMJ',
    websiteUrl: 'https://www.bmj.com/research/research',
    adapterType: 'bmj',
    enabled: true,
    isCustomSource: false,
    configJson: {
      issn: '1756-1833',
      directoryUrls: ['https://www.bmj.com/about-bmj/resources-readers/rss-feeds'],
      opmlUrls: ['https://www.bmj.com/rss/opml.xml'],
      targetFeedTitle: 'BMJ - Latest Research',
      pubmedQuery: '"BMJ"[Journal] AND (research[pt] OR "Systematic Review"[pt] OR "Meta-Analysis"[pt] OR "Clinical Trial"[pt])',
    },
  },
  {
    slug: 'jama',
    journalName: 'JAMA',
    websiteUrl: 'https://jamanetwork.com/journals/jama/newonline',
    adapterType: 'jama',
    enabled: true,
    isCustomSource: false,
    configJson: {
      rssUrls: [
        'https://jamanetwork.com/rss/site_3/onlineFirst_67.xml',
        'https://jamanetwork.com/rss/site_3/67.xml',
      ],
      issn: '1538-3598',
      pubmedQuery: '"JAMA"[Journal]',
    },
  },
  {
    slug: 'lancet',
    journalName: 'The Lancet',
    websiteUrl: 'https://www.thelancet.com/journals/lancet/onlinefirst',
    adapterType: 'lancet',
    enabled: true,
    isCustomSource: false,
    configJson: {
      rssUrls: ['https://www.thelancet.com/rssfeed/lancet_online.xml'],
      issn: '0140-6736',
      pubmedQuery: '"Lancet"[Journal]',
    },
  },
  {
    slug: 'annals',
    journalName: 'Annals of Internal Medicine',
    websiteUrl: 'https://www.acpjournals.org/latest/aim',
    adapterType: 'annals',
    enabled: true,
    isCustomSource: false,
    configJson: {
      rssUrls: ['https://www.acpjournals.org/action/showFeed?type=etoc&feed=rss&jc=aim'],
      issn: '1539-3704',
      pubmedQuery: '"Ann Intern Med"[Journal]',
    },
  },
  {
    slug: 'jama_network_open',
    journalName: 'JAMA Network Open',
    websiteUrl: 'https://jamanetwork.com/journals/jamanetworkopen/currentissue',
    adapterType: 'jama_network_open',
    enabled: true,
    isCustomSource: false,
    configJson: {
      secondaryUrls: ['https://jamanetwork.com/journals/jamanetworkopen/newonline'],
      rssUrls: ['https://jamanetwork.com/rss/site_214/187.xml'],
      issn: '2574-3805',
      pubmedQuery: '"JAMA Netw Open"[Journal]',
    },
  },
  {
    slug: 'eclinicalmedicine',
    journalName: 'eClinicalMedicine',
    websiteUrl: 'https://www.thelancet.com/journals/eclinm/onlinefirst',
    adapterType: 'eclinicalmedicine',
    enabled: true,
    isCustomSource: false,
    configJson: {
      rssUrls: ['https://www.thelancet.com/rssfeed/eclinm_online.xml'],
      issn: '2589-5370',
      pubmedQuery: '"EClinicalMedicine"[Journal]',
    },
  },
  {
    slug: 'cmaj',
    journalName: 'CMAJ',
    websiteUrl: 'https://www.cmaj.ca/content/current',
    adapterType: 'cmaj',
    enabled: true,
    isCustomSource: false,
    configJson: {
      fallbackIssueUrl: 'https://www.cmaj.ca/content/198/39',
      rssUrls: [
        'https://www.cmaj.ca/rss/current.xml',
        'https://www.cmaj.ca/rss/ahead.xml',
      ],
      dynamicLatestIssue: true,
      issn: '1488-2329',
      pubmedQuery: '"CMAJ"[Journal]',
    },
  },
  {
    slug: 'bmc_medicine',
    journalName: 'BMC Medicine — Springer Nature',
    websiteUrl: 'https://link.springer.com/journal/12916/articles',
    adapterType: 'bmc_medicine',
    enabled: true,
    isCustomSource: false,
    configJson: {
      secondaryUrls: ['https://bmcmedicine.biomedcentral.com/articles/most-recent/rss.xml'],
      issn: '1741-7015',
      pubmedQuery: '"BMC Med"[Journal]',
    },
  },
];

export function initializeDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  const requestedMode = (process.env.SQLITE_JOURNAL_MODE || 'WAL').trim().toUpperCase();
  const safeJournalMode = new Set(['WAL', 'DELETE', 'TRUNCATE', 'PERSIST', 'MEMORY']).has(requestedMode)
    ? requestedMode
    : 'WAL';
  try {
    db.exec(`PRAGMA journal_mode = ${safeJournalMode};`);
  } catch {
    db.exec('PRAGMA journal_mode = DELETE;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      journal_name TEXT NOT NULL,
      website_url TEXT NOT NULL DEFAULT '',
      adapter_type TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      polling_interval_minutes INTEGER,
      status TEXT NOT NULL DEFAULT '${SourceHealthStatus.WORKING}',
      direct_access_status TEXT NOT NULL DEFAULT '${AccessChannelStatus.NOT_ATTEMPTED}',
      fallback_access_status TEXT NOT NULL DEFAULT '${AccessChannelStatus.NOT_ATTEMPTED}',
      effective_monitoring_status TEXT NOT NULL DEFAULT '${EffectiveMonitoringStatus.WORKING}',
      active_retrieval_method TEXT,
      publisher_date_verifiable INTEGER NOT NULL DEFAULT 0,
      channel_diagnostics_json TEXT NOT NULL DEFAULT '[]',
      last_successful_scan TEXT,
      last_scan_at TEXT,
      last_error TEXT,
      discovered_count INTEGER NOT NULL DEFAULT 0,
      is_configurable_slot INTEGER NOT NULL DEFAULT 0,
      is_custom INTEGER NOT NULL DEFAULT 0,
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS monitoring_cycles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle_key TEXT NOT NULL UNIQUE,
      start_utc TEXT NOT NULL,
      end_utc TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      scan_count INTEGER NOT NULL DEFAULT 0,
      baseline_completed INTEGER NOT NULL DEFAULT 0,
      new_articles_count INTEGER NOT NULL DEFAULT 0,
      flagged_articles_count INTEGER NOT NULL DEFAULT 0,
      downtime_json TEXT NOT NULL DEFAULT '[]',
      last_heartbeat_utc TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scan_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle_id INTEGER REFERENCES monitoring_cycles(id) ON DELETE SET NULL,
      source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      trigger_type TEXT NOT NULL DEFAULT 'SCHEDULED',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      status TEXT NOT NULL DEFAULT 'RUNNING',
      articles_discovered INTEGER NOT NULL DEFAULT 0,
      new_articles_count INTEGER NOT NULL DEFAULT 0,
      flagged_count INTEGER NOT NULL DEFAULT 0,
      error_message TEXT
    );

    CREATE TABLE IF NOT EXISTS articles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subtitle TEXT,
      normalized_title_key TEXT NOT NULL,
      journal TEXT NOT NULL,
      doi TEXT,
      pmid TEXT,
      pmcid TEXT,
      canonical_url TEXT NOT NULL,
      original_publisher_url TEXT,
      source_record_url TEXT,
      feed_guid TEXT,
      discovery_source TEXT,
      retrieval_method TEXT,
      authors_json TEXT NOT NULL DEFAULT '[]',
      abstract TEXT,
      abstract_source TEXT,
      abstract_retrieval_status TEXT NOT NULL DEFAULT 'AVAILABLE',
      abstract_failure_reason TEXT,
      publisher_pub_date TEXT,
      publisher_pub_date_raw TEXT,
      publisher_pub_date_label TEXT,
      publisher_pub_timestamp TEXT,
      publisher_pub_has_time INTEGER NOT NULL DEFAULT 0,
      publisher_pub_timezone TEXT,
      issue_pub_date TEXT,
      print_pub_date TEXT,
      rss_pub_date TEXT,
      pubmed_pub_date TEXT,
      crossref_pub_date TEXT,
      all_dates_json TEXT NOT NULL DEFAULT '[]',
      date_retrieved_at TEXT,
      date_verification_status TEXT NOT NULL,
      first_observed_at TEXT NOT NULL,
      last_observed_at TEXT NOT NULL,
      first_cycle_id INTEGER REFERENCES monitoring_cycles(id) ON DELETE SET NULL,
      article_type TEXT,
      is_flagged INTEGER NOT NULL DEFAULT 0,
      detected_categories_json TEXT NOT NULL DEFAULT '[]',
      detection_bases_json TEXT NOT NULL DEFAULT '[]',
      systematic_review_status TEXT NOT NULL,
      classification_confidence REAL NOT NULL DEFAULT 0,
      classification_explanation TEXT NOT NULL DEFAULT '',
      methodological_indicators_json TEXT NOT NULL DEFAULT '[]',
      timing_classification TEXT NOT NULL,
      manual_override_status TEXT,
      manual_override_categories_json TEXT,
      manual_override_note TEXT,
      manual_override_at TEXT,
      metadata_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_doi_unique
      ON articles(doi) WHERE doi IS NOT NULL AND doi != '';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_canonical_url_unique
      ON articles(canonical_url);
    CREATE INDEX IF NOT EXISTS idx_articles_journal ON articles(journal);
    CREATE INDEX IF NOT EXISTS idx_articles_flagged ON articles(is_flagged);
    CREATE INDEX IF NOT EXISTS idx_articles_sr_status ON articles(systematic_review_status);
    CREATE INDEX IF NOT EXISTS idx_articles_first_cycle ON articles(first_cycle_id);
    CREATE INDEX IF NOT EXISTS idx_articles_norm_title ON articles(normalized_title_key);

    CREATE TABLE IF NOT EXISTS article_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
      source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      cycle_id INTEGER REFERENCES monitoring_cycles(id) ON DELETE SET NULL,
      scan_run_id INTEGER REFERENCES scan_runs(id) ON DELETE SET NULL,
      observed_at TEXT NOT NULL,
      source_listing_url TEXT,
      individual_article_url TEXT NOT NULL,
      is_baseline INTEGER NOT NULL DEFAULT 0,
      is_recovery INTEGER NOT NULL DEFAULT 0,
      details_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_observations_article ON article_observations(article_id);
    CREATE INDEX IF NOT EXISTS idx_observations_cycle ON article_observations(cycle_id);
    CREATE INDEX IF NOT EXISTS idx_observations_source ON article_observations(source_id);

    CREATE TABLE IF NOT EXISTS classification_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
      classification_source TEXT NOT NULL,
      detected_category TEXT,
      detection_basis TEXT NOT NULL,
      matched_phrase TEXT,
      supporting_sentences_json TEXT NOT NULL DEFAULT '[]',
      methodological_assessment TEXT,
      confidence REAL,
      explanation TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_evidence_article ON classification_evidence(article_id);

    CREATE TABLE IF NOT EXISTS classification_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      previous_categories_json TEXT NOT NULL DEFAULT '[]',
      new_categories_json TEXT NOT NULL DEFAULT '[]',
      changed_by TEXT NOT NULL DEFAULT 'USER',
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_article ON classification_audit(article_id);

    CREATE TABLE IF NOT EXISTS application_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      severity TEXT NOT NULL,
      component TEXT NOT NULL,
      source_slug TEXT,
      article_id INTEGER REFERENCES articles(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL DEFAULT 'SYSTEM',
      message TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON application_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_event_type ON application_logs(event_type);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS http_cache (
      url TEXT PRIMARY KEY,
      etag TEXT,
      last_modified TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_checkpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_slug TEXT NOT NULL,
      provider TEXT NOT NULL,
      issn TEXT,
      last_cursor TEXT,
      last_index_date TEXT,
      last_checked_at TEXT,
      last_success_at TEXT,
      last_reconciliation_at TEXT,
      rate_limit_until TEXT,
      etag TEXT,
      last_modified TEXT,
      cached_response_json TEXT,
      cached_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(source_slug, provider)
    );

    CREATE INDEX IF NOT EXISTS idx_api_checkpoints_lookup
      ON api_checkpoints(source_slug, provider);

    CREATE TABLE IF NOT EXISTS article_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
      source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
      provider_name TEXT NOT NULL,
      source_type TEXT NOT NULL,
      channel_url TEXT,
      external_id TEXT,
      api_indexed_at TEXT,
      rss_entry_timestamp TEXT,
      title_observed TEXT,
      doi_observed TEXT,
      pub_date_observed TEXT,
      discovered_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      UNIQUE(article_id, provider_name)
    );

    CREATE INDEX IF NOT EXISTS idx_article_sources_article
      ON article_sources(article_id);
    CREATE INDEX IF NOT EXISTS idx_article_sources_source_type
      ON article_sources(source_id, source_type);

    CREATE TABLE IF NOT EXISTS channel_check_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      cycle_id INTEGER REFERENCES monitoring_cycles(id) ON DELETE SET NULL,
      channel_category TEXT NOT NULL,
      provider_name TEXT NOT NULL,
      checked_at TEXT NOT NULL,
      status TEXT NOT NULL,
      items_found INTEGER NOT NULL DEFAULT 0,
      matched_items INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      details_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_channel_check_history_source
      ON channel_check_history(source_id, checked_at DESC);
  `);

  runSchemaMigrations(db);
  seedDefaultSourcesAndSettings(db);
  return db;
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function runSchemaMigrations(db: DatabaseSync) {
  // Idempotent migrations for pre-existing local SQLite databases
  ensureColumn(db, 'sources', 'direct_access_status', `TEXT NOT NULL DEFAULT '${AccessChannelStatus.NOT_ATTEMPTED}'`);
  ensureColumn(db, 'sources', 'fallback_access_status', `TEXT NOT NULL DEFAULT '${AccessChannelStatus.NOT_ATTEMPTED}'`);
  ensureColumn(db, 'sources', 'primary_api_status', `TEXT NOT NULL DEFAULT '${AccessChannelStatus.NOT_ATTEMPTED}'`);
  ensureColumn(db, 'sources', 'rss_status', `TEXT NOT NULL DEFAULT '${AccessChannelStatus.NOT_ATTEMPTED}'`);
  ensureColumn(db, 'sources', 'effective_monitoring_status', `TEXT NOT NULL DEFAULT '${EffectiveMonitoringStatus.WORKING}'`);
  ensureColumn(db, 'sources', 'active_retrieval_method', 'TEXT');
  ensureColumn(db, 'sources', 'publisher_date_verifiable', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'sources', 'channel_diagnostics_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'sources', 'last_api_check', 'TEXT');
  ensureColumn(db, 'sources', 'last_rss_check', 'TEXT');
  ensureColumn(db, 'sources', 'discovered_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'sources', 'api_discovered_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'sources', 'rss_discovered_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'sources', 'matched_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'sources', 'unverified_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'sources', 'is_custom', 'INTEGER NOT NULL DEFAULT 0');

  // Remove legacy unconfigured custom_source_10 placeholder if unused; preserve any user-configured custom source as is_custom = 1
  db.prepare(`
    DELETE FROM sources
    WHERE slug = 'custom_source_10'
      AND TRIM(COALESCE(website_url, '')) = ''
      AND discovered_count = 0
      AND NOT EXISTS (SELECT 1 FROM article_observations o WHERE o.source_id = sources.id)
      AND NOT EXISTS (SELECT 1 FROM article_sources s WHERE s.source_id = sources.id)
  `).run();
  db.prepare(`
    UPDATE sources
    SET is_custom = 1
    WHERE is_configurable_slot = 1 AND is_custom = 0
  `).run();

  ensureColumn(db, 'articles', 'pmid', 'TEXT');
  ensureColumn(db, 'articles', 'pmcid', 'TEXT');
  ensureColumn(db, 'articles', 'original_publisher_url', 'TEXT');
  ensureColumn(db, 'articles', 'source_record_url', 'TEXT');
  ensureColumn(db, 'articles', 'feed_guid', 'TEXT');
  ensureColumn(db, 'articles', 'discovery_source', 'TEXT');
  ensureColumn(db, 'articles', 'retrieval_method', 'TEXT');
  ensureColumn(db, 'articles', 'abstract_source', 'TEXT');
  ensureColumn(db, 'articles', 'abstract_retrieved_at', 'TEXT');
  ensureColumn(db, 'articles', 'rss_pub_date', 'TEXT');
  ensureColumn(db, 'articles', 'pubmed_pub_date', 'TEXT');
  ensureColumn(db, 'articles', 'crossref_pub_date', 'TEXT');
  ensureColumn(db, 'articles', 'verification_state', "TEXT NOT NULL DEFAULT 'API_DISCOVERED'");
  ensureColumn(db, 'articles', 'api_provider', 'TEXT');
  ensureColumn(db, 'articles', 'rss_feed_url', 'TEXT');
  ensureColumn(db, 'articles', 'api_indexed_at', 'TEXT');
  ensureColumn(db, 'articles', 'rss_entry_timestamp', 'TEXT');
  ensureColumn(db, 'articles', 'metadata_conflicts_json', "TEXT NOT NULL DEFAULT '[]'");

  // Gentle one-time backfill for historical articles created prior to article_sources table
  const unbackedArticles = db
    .prepare(`
      SELECT a.id, a.title, a.doi, a.discovery_source, a.retrieval_method,
             a.source_record_url, a.rss_pub_date, a.pubmed_pub_date, a.crossref_pub_date,
             a.first_observed_at, a.last_observed_at,
             (SELECT o.source_id FROM article_observations o WHERE o.article_id = a.id ORDER BY o.id ASC LIMIT 1) AS source_id
      FROM articles a
      WHERE NOT EXISTS (SELECT 1 FROM article_sources s WHERE s.article_id = a.id)
    `)
    .all() as Array<Record<string, unknown>>;

  if (unbackedArticles.length > 0) {
    const insertBackfill = db.prepare(`
      INSERT OR IGNORE INTO article_sources (
        article_id, source_id, provider_name, source_type, channel_url,
        external_id, api_indexed_at, rss_entry_timestamp,
        title_observed, doi_observed, pub_date_observed,
        discovered_at, last_seen_at, metadata_json
      ) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, '{}')
    `);
    const updateArticleState = db.prepare(`
      UPDATE articles
      SET verification_state = ?,
          api_provider = COALESCE(api_provider, ?),
          rss_feed_url = COALESCE(rss_feed_url, ?)
      WHERE id = ?
    `);

    for (const row of unbackedArticles) {
      const method = String(row.retrieval_method || '');
      const discSource = String(row.discovery_source || 'Legacy Source');
      const isRss = method === 'OFFICIAL_RSS' || /rss/i.test(discSource);
      const isDirect = method === 'DIRECT_HTML';
      const sourceType = isRss ? 'RSS' : isDirect ? 'DIRECT_HTML' : 'API';
      const providerName = discSource;
      const pubDateObserved =
        (row.rss_pub_date as string | null) ||
        (row.pubmed_pub_date as string | null) ||
        (row.crossref_pub_date as string | null) ||
        null;

      insertBackfill.run(
        Number(row.id),
        row.source_id != null ? Number(row.source_id) : null,
        providerName,
        sourceType,
        (row.source_record_url as string | null) || null,
        String(row.title || ''),
        (row.doi as string | null) || null,
        pubDateObserved,
        String(row.first_observed_at),
        String(row.last_observed_at || row.first_observed_at)
      );

      const verState = isRss ? 'RSS_ONLY' : 'API_DISCOVERED';
      updateArticleState.run(
        verState,
        sourceType === 'API' ? providerName : null,
        isRss ? ((row.source_record_url as string | null) || null) : null,
        Number(row.id)
      );
    }
  }

  // Non-destructive timing reconciliation: ensure any active cycle reflects the configured 23h 59m Iran window
  // (default 18:30 -> 18:29 Asia/Tehran) and every stored article's timing_classification matches its cycle window.
  reclassifyExistingArticleTimings(db);
}

export function reclassifyExistingArticleTimings(db: DatabaseSync, startTimeTehranOverride?: string): number {
  const nowIso = DateTime.utc().toISO() || new Date().toISOString();
  let effectiveStartTimeTehran = DEFAULT_TEHRAN_CYCLE_START_TIME;
  if (startTimeTehranOverride !== undefined) {
    effectiveStartTimeTehran = normalizeTehranCycleStartTime(startTimeTehranOverride);
  } else {
    try {
      const settingRow = db
        .prepare("SELECT value FROM app_settings WHERE key = 'cycleStartTimeTehran' LIMIT 1")
        .get() as { value?: string } | undefined;
      if (settingRow?.value !== undefined) {
        effectiveStartTimeTehran = normalizeTehranCycleStartTime(settingRow.value);
      }
    } catch {
      effectiveStartTimeTehran = DEFAULT_TEHRAN_CYCLE_START_TIME;
    }
  }

  const parsedStart = parseTehranCycleStartTime(effectiveStartTimeTehran);

  // Keep any ACTIVE monitoring cycle aligned with the configured 23h 59m Tehran window definition
  let cycleBoundaryChanged = false;
  const activeCycles = db
    .prepare("SELECT id, cycle_key, start_utc, end_utc FROM monitoring_cycles WHERE status = 'ACTIVE'")
    .all() as Array<{ id: number; cycle_key: string; start_utc: string; end_utc: string }>;
  for (const ac of activeCycles) {
    const cycleDayRefTehran = DateTime.fromISO(ac.cycle_key, { zone: TEHRAN_TZ }).set({
      hour: parsedStart.hour,
      minute: parsedStart.minute,
      second: 1,
      millisecond: 0,
    });
    if (!cycleDayRefTehran.isValid) continue;
    const updatedInfo = getMonitoringWindowInfo(
      cycleDayRefTehran.toUTC().toJSDate(),
      effectiveStartTimeTehran
    );
    if (
      updatedInfo.startUtc &&
      updatedInfo.endUtc &&
      (updatedInfo.startUtc !== ac.start_utc || updatedInfo.endUtc !== ac.end_utc)
    ) {
      db.prepare('UPDATE monitoring_cycles SET start_utc = ?, end_utc = ?, updated_at = ? WHERE id = ?').run(
        updatedInfo.startUtc,
        updatedInfo.endUtc,
        nowIso,
        ac.id
      );
      cycleBoundaryChanged = true;
    }
  }

  const rows = db
    .prepare(`
      SELECT a.id, a.publisher_pub_date, a.publisher_pub_timestamp, a.publisher_pub_has_time,
             a.rss_pub_date, a.pubmed_pub_date, a.crossref_pub_date,
             a.rss_entry_timestamp, a.api_indexed_at, a.timing_classification,
             mc.start_utc, mc.end_utc, mc.status AS cycle_status
      FROM articles a
      JOIN monitoring_cycles mc ON mc.id = a.first_cycle_id
    `)
    .all() as Array<Record<string, unknown>>;

  let updatedCount = 0;
  const updateStmt = db.prepare(
    'UPDATE articles SET timing_classification = ?, updated_at = ? WHERE id = ?'
  );

  for (const row of rows) {
    const currentStatus = String(row.timing_classification || '');
    const outside = isArticleOutsideCycleWindow({
      windowStartUtc: String(row.start_utc),
      windowEndUtc: String(row.end_utc),
      publisherPubDate: (row.publisher_pub_date as string | null) || null,
      publisherTimestampUtc: (row.publisher_pub_timestamp as string | null) || null,
      publisherHasExplicitTime: Number(row.publisher_pub_has_time || 0) === 1,
      rssPubDate: (row.rss_pub_date as string | null) || null,
      pubmedPubDate: (row.pubmed_pub_date as string | null) || null,
      crossrefPubDate: (row.crossref_pub_date as string | null) || null,
      rssEntryTimestamp: (row.rss_entry_timestamp as string | null) || null,
      apiIndexedAt: (row.api_indexed_at as string | null) || null,
    });
    if (outside && currentStatus !== TimingClassification.OUTSIDE_WINDOW) {
      updateStmt.run(TimingClassification.OUTSIDE_WINDOW, nowIso, Number(row.id));
      updatedCount++;
    } else if (
      !outside &&
      currentStatus === TimingClassification.OUTSIDE_WINDOW &&
      String(row.cycle_status || '') === 'ACTIVE'
    ) {
      const nextStatus =
        Number(row.publisher_pub_has_time || 0) === 1 && row.publisher_pub_timestamp
          ? TimingClassification.CONFIRMED_IN_WINDOW
          : TimingClassification.OBSERVED_IN_WINDOW;
      updateStmt.run(nextStatus, nowIso, Number(row.id));
      updatedCount++;
    }
  }

  if (updatedCount > 0 || cycleBoundaryChanged) {
    db.prepare(`
      UPDATE monitoring_cycles
      SET flagged_articles_count = (
        SELECT COUNT(*) FROM articles
        WHERE articles.first_cycle_id = monitoring_cycles.id
          AND articles.is_flagged = 1
          AND articles.timing_classification != ?
      )
    `).run(TimingClassification.OUTSIDE_WINDOW);
  }

  return updatedCount;
}

function seedDefaultSourcesAndSettings(db: DatabaseSync) {
  const now = DateTime.utc().toISO() || new Date().toISOString();
  const insertSource = db.prepare(`
    INSERT OR IGNORE INTO sources (
      slug, journal_name, website_url, adapter_type, enabled,
      polling_interval_minutes, status, is_configurable_slot, is_custom, config_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, ?, ?)
  `);

  for (const s of DEFAULT_SOURCES) {
    insertSource.run(
      s.slug,
      s.journalName,
      s.websiteUrl,
      s.adapterType,
      s.enabled ? 1 : 0,
      s.enabled ? SourceHealthStatus.WORKING : SourceHealthStatus.DISABLED,
      s.isCustomSource ? 1 : 0,
      JSON.stringify(s.configJson),
      now,
      now
    );
  }

  const defaultSettings: Record<string, string> = {
    pollIntervalMinutes: String(process.env.POLL_INTERVAL_MINUTES || 5),
    httpTimeoutMs: String(process.env.HTTP_TIMEOUT_MS || 15000),
    httpRetries: String(process.env.HTTP_RETRIES || 2),
    maxConcurrency: String(process.env.MAX_CONCURRENCY || 4),
    apiLookbackDays: String(process.env.API_LOOKBACK_DAYS || 7),
    cycleStartTimeTehran: normalizeTehranCycleStartTime(
      process.env.CYCLE_START_TIME_TEHRAN || DEFAULT_TEHRAN_CYCLE_START_TIME
    ),
    aiClassificationEnabled: String((process.env.AI_CLASSIFICATION_ENABLED ?? 'false').toLowerCase() === 'true'),
    detectionDictionary: JSON.stringify(DEFAULT_DETECTION_DICTIONARY),
  };

  const insertSetting = db.prepare(`
    INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
  `);
  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, v, now);
  }
}

export function createDatabaseBackup(dbPath: string, backupDir: string): { fileName: string; filePath: string; sizeBytes: number; createdAt: string } {
  if (dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    throw new Error('پایگاه داده روی دیسک یافت نشد.');
  }
  const resolvedBase = path.resolve(backupDir);
  fs.mkdirSync(resolvedBase, { recursive: true });
  const stamp = DateTime.utc().toFormat('yyyyMMdd-HHmmss');
  const fileName = `monitor-backup-${stamp}.sqlite`;
  const targetPath = path.resolve(resolvedBase, fileName);

  // Path confinement check
  if (!targetPath.startsWith(resolvedBase + path.sep)) {
    throw new Error('مسیر فایل پشتیبان نامعتبر است.');
  }

  fs.copyFileSync(dbPath, targetPath);
  const stat = fs.statSync(targetPath);

  // Retain latest 20 local backups automatically
  const existing = fs
    .readdirSync(resolvedBase)
    .filter((f) => f.startsWith('monitor-backup-') && f.endsWith('.sqlite'))
    .sort()
    .reverse();
  for (const oldFile of existing.slice(20)) {
    const oldResolved = path.resolve(resolvedBase, oldFile);
    if (oldResolved.startsWith(resolvedBase + path.sep)) {
      fs.rmSync(oldResolved, { force: true });
    }
  }

  return {
    fileName,
    filePath: targetPath,
    sizeBytes: stat.size,
    createdAt: DateTime.utc().toISO() || new Date().toISOString(),
  };
}

export function listDatabaseBackups(backupDir: string): Array<{ fileName: string; sizeBytes: number; createdAt: string }> {
  const resolvedBase = path.resolve(backupDir);
  if (!fs.existsSync(resolvedBase)) return [];
  return fs
    .readdirSync(resolvedBase)
    .filter((f) => f.startsWith('monitor-backup-') && f.endsWith('.sqlite'))
    .sort()
    .reverse()
    .map((fileName) => {
      const fullPath = path.resolve(resolvedBase, fileName);
      const stat = fs.statSync(fullPath);
      return {
        fileName,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    });
}

export function syncSourceAndCycleCounters(db: DatabaseSync): void {
  const now = DateTime.utc().toISO() || new Date().toISOString();

  // Re-sync monitoring cycle flagged counts
  db.prepare(`
    UPDATE monitoring_cycles
    SET flagged_articles_count = (
          SELECT COUNT(*) FROM articles a
          WHERE a.first_cycle_id = monitoring_cycles.id
            AND a.is_flagged = 1
            AND a.timing_classification != ?
        ),
        new_articles_count = (
          SELECT COUNT(*) FROM articles a
          WHERE a.first_cycle_id = monitoring_cycles.id
        ),
        updated_at = ?
  `).run(TimingClassification.OUTSIDE_WINDOW, now);

  // Re-sync per-source article counters from remaining article_observations / article_sources
  const sources = db.prepare('SELECT id FROM sources').all() as Array<{ id: number }>;
  const updateSource = db.prepare(`
    UPDATE sources
    SET discovered_count = ?,
        api_discovered_count = ?,
        rss_discovered_count = ?,
        matched_count = ?,
        unverified_count = ?,
        updated_at = ?
    WHERE id = ?
  `);

  for (const s of sources) {
    const counts = db
      .prepare(`
        WITH source_articles AS (
          SELECT DISTINCT article_id FROM article_observations WHERE source_id = ?
          UNION
          SELECT DISTINCT article_id FROM article_sources WHERE source_id = ?
        )
        SELECT
          (SELECT COUNT(*) FROM source_articles) AS discoveredCount,
          (SELECT COUNT(DISTINCT article_id) FROM article_sources WHERE source_id = ? AND source_type = 'API') AS apiDiscoveredCount,
          (SELECT COUNT(DISTINCT article_id) FROM article_sources WHERE source_id = ? AND source_type = 'RSS') AS rssDiscoveredCount,
          (SELECT COUNT(*) FROM articles a
            WHERE a.id IN (SELECT article_id FROM source_articles)
              AND a.verification_state IN ('API_AND_RSS_MATCHED', 'MULTIPLE_API_SOURCES_MATCHED')) AS matchedCount,
          (SELECT COUNT(*) FROM articles a
            WHERE a.id IN (SELECT article_id FROM source_articles)
              AND a.verification_state NOT IN ('API_AND_RSS_MATCHED', 'MULTIPLE_API_SOURCES_MATCHED')) AS unverifiedCount
      `)
      .get(s.id, s.id, s.id, s.id) as Record<string, number | null>;

    updateSource.run(
      Number(counts.discoveredCount || 0),
      Number(counts.apiDiscoveredCount || 0),
      Number(counts.rssDiscoveredCount || 0),
      Number(counts.matchedCount || 0),
      Number(counts.unverifiedCount || 0),
      now,
      s.id
    );
  }
}

export function deleteArticlesByIds(db: DatabaseSync, rawIds: number[]): number {
  const uniqueIds = Array.from(
    new Set(rawIds.filter((n) => Number.isInteger(n) && n > 0))
  ).slice(0, 1000);
  if (uniqueIds.length === 0) return 0;

  db.exec('BEGIN');
  try {
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const res = db
      .prepare(`DELETE FROM articles WHERE id IN (${placeholders})`)
      .run(...uniqueIds);
    syncSourceAndCycleCounters(db);
    db.exec('COMMIT');
    return Number(res.changes || 0);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteAllArticles(db: DatabaseSync): number {
  db.exec('BEGIN');
  try {
    const res = db.prepare('DELETE FROM articles').run();
    // Clear cached API responses so future scans re-fetch fresh data cleanly
    db.prepare(`
      UPDATE api_checkpoints
      SET etag = NULL,
          last_modified = NULL,
          cached_response_json = NULL,
          cached_at = NULL
    `).run();
    syncSourceAndCycleCounters(db);
    db.exec('COMMIT');
    return Number(res.changes || 0);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function createCustomSource(
  db: DatabaseSync,
  input: {
    journalName: string;
    websiteUrl?: string;
    rssUrl?: string;
    issn?: string;
    pubmedQuery?: string;
    articleLinkSelector?: string;
    enabled?: boolean;
    pollingIntervalMinutes?: number | null;
  }
): number {
  const now = DateTime.utc().toISO() || new Date().toISOString();
  const baseSlug = input.journalName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  const slug = `custom_${baseSlug || 'journal'}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const enabled = input.enabled !== false;
  const configJson: Record<string, unknown> = {
    rssUrl: (input.rssUrl || '').trim(),
    issn: (input.issn || '').trim(),
    pubmedQuery: (input.pubmedQuery || '').trim(),
    articleLinkSelector:
      (input.articleLinkSelector || '').trim() || 'article a[href], h2 a[href], h3 a[href]',
  };

  const res = db
    .prepare(`
      INSERT INTO sources (
        slug, journal_name, website_url, adapter_type, enabled,
        polling_interval_minutes, status, is_configurable_slot, is_custom,
        config_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'configurable', ?, ?, ?, 0, 1, ?, ?, ?)
    `)
    .run(
      slug,
      input.journalName.trim(),
      (input.websiteUrl || '').trim(),
      enabled ? 1 : 0,
      input.pollingIntervalMinutes ?? null,
      enabled ? SourceHealthStatus.WORKING : SourceHealthStatus.DISABLED,
      JSON.stringify(configJson),
      now,
      now
    );

  return Number(res.lastInsertRowid);
}

export function deleteCustomSource(
  db: DatabaseSync,
  sourceId: number
): { ok: true; slug: string; journalName: string } | { ok: false; reason: 'NOT_FOUND' | 'CORE_SOURCE_PROTECTED' } {
  const row = db
    .prepare('SELECT id, slug, journal_name, is_custom, is_configurable_slot FROM sources WHERE id = ? LIMIT 1')
    .get(sourceId) as
    | { id: number; slug: string; journal_name: string; is_custom?: number; is_configurable_slot?: number }
    | undefined;
  if (!row) {
    return { ok: false, reason: 'NOT_FOUND' };
  }
  const isCustom = Number(row.is_custom || 0) === 1 || Number(row.is_configurable_slot || 0) === 1;
  if (!isCustom) {
    return { ok: false, reason: 'CORE_SOURCE_PROTECTED' };
  }

  db.prepare('DELETE FROM sources WHERE id = ?').run(sourceId);
  return { ok: true, slug: String(row.slug), journalName: String(row.journal_name) };
}


