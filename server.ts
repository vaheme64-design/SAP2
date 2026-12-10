import 'dotenv/config';

import express from 'express';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Parse CLI flags if provided (e.g. --host 0.0.0.0 --port 3000)
const args = process.argv.slice(2);
const portArgIndex = args.indexOf('--port');
const portFromArgs = portArgIndex !== -1 && args[portArgIndex + 1] ? Number(args[portArgIndex + 1]) : undefined;
const hostArgIndex = args.indexOf('--host');
const hostFromArgs = hostArgIndex !== -1 && args[hostArgIndex + 1] ? args[hostArgIndex + 1] : undefined;

const isDev = process.env.NODE_ENV !== 'production';
const envPort = Number(process.env.PORT);
const defaultAppPort = Number(process.env.DEFAULT_APP_PORT) || 3000;
// In development behind nginx (which listens on NGINX_PORT=8080 / PORT=8080), never collide with nginx
const safeEnvPort = isDev && process.env.NGINX_PORT && String(envPort) === String(process.env.NGINX_PORT)
  ? defaultAppPort
  : envPort;

const PORT = portFromArgs || safeEnvPort || defaultAppPort || 3000;
const HOST = hostFromArgs || process.env.HOST || '0.0.0.0';

async function loadBackendModules() {
  const [apiMod, prismaMod, wipEngineMod, wipServiceMod] = await Promise.all([
    import('./src/server/apiRouter'),
    import('./src/server/db/prisma'),
    import('./src/server/productionWipEngine'),
    import('./src/server/services/productionWipService'),
  ]);
  prismaMod.resolveDatabaseUrl();
  if (!prismaMod.isDatabaseUrlConfigured()) {
    wipEngineMod.initializeProductionWipSeed();
  }
  return { apiMod, prismaMod, wipEngineMod, wipServiceMod };
}

async function startServer() {
  const app = express();

  // Support large Excel/CSV file imports (up to 50MB payloads)
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // Cloud Run / Kubernetes Health Check Endpoint — responds immediately once port 3000 binds
  app.get('/healthz', (_req, res) => {
    res.status(200).send('OK');
  });

  // Start loading heavy backend modules asynchronously so port 3000 opens immediately
  let loadedApiRouter: express.RequestHandler | null = null;
  const backendInitPromise = loadBackendModules()
    .then(mods => {
      loadedApiRouter = mods.apiMod.apiRouter;
      return mods;
    })
    .catch(err => {
      console.error('Backend router initialization error:', err);
      throw err;
    });

  // Lightweight gzip compression for large JSON API responses (e.g. /api/inventory/stock-inquiry)
  app.use('/api', (req, res, next) => {
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (!acceptEncoding.includes('gzip')) {
      return next();
    }
    const origJson = res.json.bind(res);
    res.json = ((body: any) => {
      try {
        const jsonText = JSON.stringify(body);
        if (jsonText.length > 2048) {
          const compressed = zlib.gzipSync(Buffer.from(jsonText, 'utf8'));
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(compressed.length));
          return res.send(compressed);
        }
      } catch {
        // fallback cleanly to standard res.json
      }
      return origJson(body);
    }) as any;
    return next();
  });

  // Mount backend API router (waits cleanly for lazy init on first API request if still loading)
  app.use('/api', async (req, res, next) => {
    try {
      if (loadedApiRouter) {
        return loadedApiRouter(req, res, next);
      }
      const { apiMod } = await backendInitPromise;
      return apiMod.apiRouter(req, res, next);
    } catch (err) {
      return next(err);
    }
  });

  // Global JSON error handler for API routes to always return structured JSON instead of HTML
  app.use('/api', (err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && (err.type === 'entity.too.large' || err.status === 413)) {
      return res.status(413).json({
        success: false,
        error: 'حجم داده‌های فایل ارسالی بیش از حد مجاز سرور است (خطای ۴۱۳). لطفاً فایل را در بخش‌های کوچکتری وارد نمایید.',
      });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({
        success: false,
        error: 'ساختار داده‌های ارسالی نامعتبر است (خطای اعتبارسنجی JSON).',
      });
    }
    console.error('API Error:', err);
    if (res.headersSent) {
      return next(err);
    }
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || 'خطای غیرمنتظره در سرور رخ داد.',
    });
  });

  // In development, initialize Vite middleware asynchronously so port 3000 opens immediately
  if (isDev) {
    let viteMiddleware: express.RequestHandler | null = null;
    const viteModuleName = 'vite';
    const viteInitPromise = import(viteModuleName)
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: {
            middlewareMode: true,
            hmr: false,
            ws: false,
            watch: null,
          },
          appType: 'spa',
        })
      )
      .then(vite => {
        viteMiddleware = vite.middlewares;
        return vite;
      })
      .catch(err => {
        console.error('Vite dev server initialization error:', err);
        throw err;
      });

    app.use(async (req, res, next) => {
      try {
        if (viteMiddleware) {
          return viteMiddleware(req, res, next);
        }
        const vite = await viteInitPromise;
        return vite.middlewares(req, res, next);
      } catch (err) {
        return next(err);
      }
    });
  } else {
    // Serve static assets in production
    const distPath = path.join(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    } else {
      app.get('*', (_req, res) => {
        res.status(503).send('Application is building. Please refresh in a moment.');
      });
    }
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`KPIMS Server successfully started and listening on http://${HOST}:${PORT}`);
    void (async () => {
      try {
        const { apiMod, prismaMod, wipEngineMod, wipServiceMod } = await backendInitPromise;
        await prismaMod.probeDatabaseConnectivity();
        await apiMod.loadInventoryAppState();
        if (prismaMod.isDatabaseUrlConfigured()) {
          await wipServiceMod.syncWipReadCacheFromPostgres();
          const postWipHealed = apiMod.reconcileAllPartReferencesFromCatalog();
          if (postWipHealed.totalUpdated > 0) {
            await apiMod.persistInventoryAppState();
          }
        } else {
          await wipEngineMod.loadProductionWipState();
          const postWipHealed = apiMod.reconcileAllPartReferencesFromCatalog();
          if (postWipHealed.totalUpdated > 0) {
            await apiMod.persistInventoryAppState();
            await wipEngineMod.persistProductionWipState();
          }
        }
        console.log('[KPIMS Startup] Enterprise state hydrated & synchronized successfully.');
      } catch (err) {
        console.warn('[KPIMS Startup] Hydration notice:', err instanceof Error ? err.message : err);
      }
    })();
  });

  server.on('error', (err: any) => {
    console.error('Server listen error:', err);
  });
}

startServer();
