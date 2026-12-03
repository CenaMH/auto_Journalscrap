import { DateTime } from 'luxon';
import { AppConfig } from '../config';
import { createDatabaseBackup } from '../database/db';
import { getMonitoringWindowInfo } from './cycleManager';
import { MonitoringEngine } from './monitor';

/**
 * Single-instance persistent background scheduler.
 * Runs independently of browser sessions on the Express Node.js process.
 * Respects the configurable Asia/Tehran 23h 59m window (default [18:30 Day 1, 18:29 Day 2)) and 1-minute rollover gap.
 */
export class PersistentMonitoringScheduler {
  private static activeInstance: PersistentMonitoringScheduler | null = null;
  private readonly engine: MonitoringEngine;
  private readonly config: AppConfig;
  private running = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private nextScheduledScanUtc: string | null = null;
  private lastBackupCycleKey: string | null = null;

  constructor(engine: MonitoringEngine, config: AppConfig) {
    if (PersistentMonitoringScheduler.activeInstance) {
      PersistentMonitoringScheduler.activeInstance.stop();
    }
    this.engine = engine;
    this.config = config;
    PersistentMonitoringScheduler.activeInstance = this;
  }

  isRunning(): boolean {
    return this.running;
  }

  getNextScheduledScanUtc(): string | null {
    return this.running ? this.nextScheduledScanUtc : null;
  }

  start(runImmediateCheck = false) {
    if (this.running) return;
    this.running = true;

    const cycle = this.engine.ensureCurrentCycle();
    this.scheduleNextTimestamp();

    this.engine.logEvent({
      severity: 'INFO',
      component: 'SCHEDULER',
      eventType: 'MONITORING_STARTED',
      message: `زمان‌بند پایش خودکار فعال شد (چرخه ${cycle.cycleKey}، بازه تکرار هر ${this.engine.getRuntimeSettings().pollIntervalMinutes} دقیقه).`,
    });

    // Check every 15 seconds for cycle transitions, scheduled scans, and heartbeat updates
    this.tickTimer = setInterval(() => {
      void this.tick();
    }, 15000);

    if (runImmediateCheck && cycle.windowInfo.isWindowActive) {
      const trigger = cycle.isRecoveryNeeded
        ? 'RECOVERY'
        : cycle.isBaselineNeeded
          ? 'BASELINE'
          : 'SCHEDULED';
      void this.triggerScheduledScan(trigger);
    }
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.nextScheduledScanUtc = null;
    this.engine.logEvent({
      severity: 'INFO',
      component: 'SCHEDULER',
      eventType: 'MONITORING_STOPPED',
      message: 'زمان‌بند پایش خودکار توسط کاربر متوقف شد.',
    });
  }

  rescheduleAfterSettingsChange() {
    if (this.running) {
      this.scheduleNextTimestamp();
    }
  }

  private scheduleNextTimestamp() {
    const rt = this.engine.getRuntimeSettings();
    const windowInfo = getMonitoringWindowInfo(undefined, rt.cycleStartTimeTehran);
    if (!windowInfo.isWindowActive) {
      this.nextScheduledScanUtc = windowInfo.nextCycleStartUtc;
      return;
    }
    this.nextScheduledScanUtc = DateTime.utc().plus({ minutes: rt.pollIntervalMinutes }).toISO() || null;
  }

  private async tick() {
    if (!this.running) return;

    const nowUtc = DateTime.utc();
    const rt = this.engine.getRuntimeSettings();
    const windowInfo = getMonitoringWindowInfo(nowUtc.toJSDate(), rt.cycleStartTimeTehran);

    // During the 1-minute Tehran daily rollover period: finalize cycle and run automatic local DB backup
    if (!windowInfo.isWindowActive) {
      this.engine.ensureCurrentCycle(nowUtc.toJSDate());
      this.nextScheduledScanUtc = windowInfo.nextCycleStartUtc;
      if (this.lastBackupCycleKey !== windowInfo.cycleKey && this.config.dbPath !== ':memory:') {
        this.lastBackupCycleKey = windowInfo.cycleKey;
        try {
          const backup = createDatabaseBackup(this.config.dbPath, this.config.backupDir);
          this.engine.logEvent({
            severity: 'INFO',
            component: 'BACKUP',
            eventType: 'AUTO_BACKUP',
            message: `نسخه پشتیبان خودکار پایگاه داده ذخیره شد: ${backup.fileName}`,
          });
        } catch (err) {
          this.engine.logEvent({
            severity: 'WARNING',
            component: 'BACKUP',
            eventType: 'AUTO_BACKUP_FAILED',
            message: `خطا در پشتیبان‌گیری خودکار: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
      return;
    }

    // Active window: keep cycle heartbeat fresh
    const cycle = this.engine.ensureCurrentCycle(nowUtc.toJSDate());
    this.engine.recordHeartbeat(nowUtc.toJSDate());

    if (this.engine.getIsScanning()) return;

    const dueDt = this.nextScheduledScanUtc ? DateTime.fromISO(this.nextScheduledScanUtc, { zone: 'utc' }) : null;
    if (!dueDt || nowUtc >= dueDt || cycle.isBaselineNeeded) {
      const trigger = cycle.isRecoveryNeeded
        ? 'RECOVERY'
        : cycle.isBaselineNeeded
          ? 'BASELINE'
          : 'SCHEDULED';
      await this.triggerScheduledScan(trigger);
    }
  }

  private async triggerScheduledScan(trigger: 'SCHEDULED' | 'BASELINE' | 'RECOVERY') {
    if (this.engine.getIsScanning()) return;
    try {
      await this.engine.runScanAllSources({ triggerType: trigger });
    } catch (err) {
      this.engine.logEvent({
        severity: 'ERROR',
        component: 'SCHEDULER',
        eventType: 'SCHEDULED_SCAN_ERROR',
        message: `خطا در اجرای اسکن زمان‌بندی‌شده: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      this.scheduleNextTimestamp();
    }
  }
}
