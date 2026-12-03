import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { loadConfig } from './server/config';
import { initializeDatabase } from './server/database/db';
import { MonitoringEngine } from './server/monitoring/monitor';
import { PersistentMonitoringScheduler } from './server/monitoring/scheduler';
import { createApiRouter } from './server/api/routes';

async function startServer() {
  const config = loadConfig();
  fs.mkdirSync(config.logDir, { recursive: true });
  fs.mkdirSync(config.backupDir, { recursive: true });

  const db = initializeDatabase(config.dbPath);
  const engine = new MonitoringEngine({ db, config });
  const scheduler = new PersistentMonitoringScheduler(engine, config);

  // Restore / initialize current Tehran cycle and start persistent background scheduler
  const cycle = engine.ensureCurrentCycle();
  if (config.autoStartScheduler) {
    scheduler.start(cycle.isRecoveryNeeded);
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', createApiRouter({ db, config, engine, scheduler }));

  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndex = path.join(distDir, 'index.html');
  const runningBuiltJs = /\.(?:m?js|cjs)$/i.test(process.argv[1] || '');
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' && runningBuiltJs && fs.existsSync(distIndex));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const { sanitizeViteClientForDisabledHmr } = await import('./server/utils/viteClientSanitizer');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ...(hmrDisabled ? { hmr: false, ws: false } : {}),
      },
      appType: 'spa',
    });
    if (hmrDisabled) {
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const transformed = await vite.transformRequest('/@vite/client');
          if (!transformed?.code) {
            return next();
          }
          const safeCode = sanitizeViteClientForDisabledHmr(transformed.code);
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.status(200).send(safeCode);
        } catch (err) {
          next(err);
        }
      });
    }
    app.use(vite.middlewares);
  } else {
    if (!fs.existsSync(distIndex)) {
      throw new Error(`Production frontend bundle not found at ${distIndex}. Run "npm run build" before starting.`);
    }
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/assets/')) {
        return next();
      }
      res.sendFile(distIndex);
    });
  }

  const server = app.listen(config.port, config.host, () => {
    console.log(
      `[SystematicReviewMonitor] Server listening on http://${config.host}:${config.port} (cycle: ${cycle.cycleKey})`
    );
  });

  const shutdown = () => {
    engine.recordHeartbeat();
    scheduler.stop();
    server.close(() => {
      try {
        db.close();
      } catch {
        // Ignore close errors during shutdown
      }
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('[SystematicReviewMonitor] Fatal startup error:', err);
  process.exit(1);
});
