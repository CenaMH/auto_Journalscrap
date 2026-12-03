import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

export interface AppConfig {
  port: number;
  host: string;
  dbPath: string;
  backupDir: string;
  logDir: string;
  monitorTimezone: string;
  defaultPollIntervalMinutes: number;
  defaultHttpTimeoutMs: number;
  defaultHttpRetries: number;
  defaultMaxConcurrency: number;
  autoStartScheduler: boolean;
  aiClassificationEnabled: boolean;
  geminiApiKey: string | null;
  geminiModel: string;
  springerNatureApiKey: string | null;
  ncbiApiKey: string | null;
  ncbiToolName: string;
  ncbiEmail: string | null;
  crossrefMailto: string | null;
  defaultApiLookbackDays: number;
  apiReconciliationHours: number;
}

function parseIntEnv(key: string, fallback: number, min: number, max: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const cwd = process.cwd();
  const dbPath = path.resolve(cwd, process.env.DB_PATH || './data/monitor.sqlite');
  const backupDir = path.resolve(cwd, process.env.BACKUP_DIR || './backups');
  const logDir = path.resolve(cwd, process.env.LOG_DIR || './logs');

  return {
    port: parseIntEnv('PORT', 3000, 1, 65535),
    host: process.env.HOST || '0.0.0.0',
    dbPath,
    backupDir,
    logDir,
    monitorTimezone: process.env.MONITOR_TIMEZONE || 'Asia/Tehran',
    defaultPollIntervalMinutes: parseIntEnv('POLL_INTERVAL_MINUTES', 5, 1, 1440),
    defaultHttpTimeoutMs: parseIntEnv('HTTP_TIMEOUT_MS', 15000, 2000, 120000),
    defaultHttpRetries: parseIntEnv('HTTP_RETRIES', 2, 0, 5),
    defaultMaxConcurrency: parseIntEnv('MAX_CONCURRENCY', 4, 1, 16),
    autoStartScheduler: (process.env.AUTO_START_SCHEDULER ?? 'true').toLowerCase() !== 'false',
    aiClassificationEnabled: (process.env.AI_CLASSIFICATION_ENABLED ?? 'false').toLowerCase() === 'true',
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || null,
    geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen',
    springerNatureApiKey: process.env.SPRINGER_NATURE_API_KEY?.trim() || null,
    ncbiApiKey: process.env.NCBI_API_KEY?.trim() || null,
    ncbiToolName: process.env.NCBI_TOOL_NAME?.trim() || 'SystematicReviewMonitor',
    ncbiEmail: process.env.NCBI_EMAIL?.trim() || null,
    crossrefMailto: process.env.CROSSREF_MAILTO?.trim() || null,
    defaultApiLookbackDays: parseIntEnv('API_LOOKBACK_DAYS', 7, 1, 90),
    apiReconciliationHours: parseIntEnv('API_RECONCILIATION_HOURS', 24, 1, 168),
    ...overrides,
  };
}
