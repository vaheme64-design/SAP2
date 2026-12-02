import zlib from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

interface CachedResponseEntry {
  statusCode: number;
  jsonText: string;
  gzipped: Buffer | null;
  expiresAt: number;
}

interface CachedComputeEntry<T = unknown> {
  value: T;
  expiresAt: number;
}

interface InFlightResponseWaiter {
  promise: Promise<CachedResponseEntry | null>;
  resolve: (entry: CachedResponseEntry | null) => void;
  epoch: number;
}

const DEFAULT_RESPONSE_TTL_MS = 45_000;
const MAX_RESPONSE_CACHE_ENTRIES = 250;
const MAX_COMPUTE_CACHE_ENTRIES = 100;

let cacheEpoch = 1;
const responseCache = new Map<string, CachedResponseEntry>();
const inFlightResponses = new Map<string, InFlightResponseWaiter>();
const computeCache = new Map<string, CachedComputeEntry>();
const inFlightComputes = new Map<string, { epoch: number; promise: Promise<unknown> }>();

let hitsCount = 0;
let coalescedCount = 0;
let missesCount = 0;

/**
 * Immediately invalidates all server-side API read caches and shared query caches.
 * Increments cacheEpoch so any older in-flight DB reads cannot pollute the cache after a mutation.
 */
export function invalidateAllApiReadCache(): void {
  cacheEpoch += 1;
  responseCache.clear();
  computeCache.clear();
  inFlightComputes.clear();
  for (const [, waiter] of inFlightResponses.entries()) {
    waiter.resolve(null);
  }
  inFlightResponses.clear();
}

/**
 * Shared read-through + in-flight coalescing cache for expensive internal Prisma read models
 * (e.g. getRelationalPlanningReadModel, MO_INCLUDE queries).
 */
export async function getOrComputeCached<T>(
  key: string,
  ttlMs: number,
  computeFn: () => Promise<T>,
  bypass = false,
): Promise<T> {
  if (bypass) {
    return computeFn();
  }

  const now = Date.now();
  const cached = computeCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value as T;
  }

  const startEpoch = cacheEpoch;
  const existing = inFlightComputes.get(key);
  if (existing && existing.epoch === startEpoch) {
    return existing.promise as Promise<T>;
  }

  const promise = computeFn()
    .then((result) => {
      if (cacheEpoch === startEpoch) {
        if (computeCache.size >= MAX_COMPUTE_CACHE_ENTRIES) {
          const oldestKey = computeCache.keys().next().value;
          if (oldestKey !== undefined) computeCache.delete(oldestKey);
        }
        computeCache.set(key, { value: result, expiresAt: Date.now() + ttlMs });
      }
      return result;
    })
    .finally(() => {
      const current = inFlightComputes.get(key);
      if (current && current.promise === promise) {
        inFlightComputes.delete(key);
      }
    });

  inFlightComputes.set(key, { epoch: startEpoch, promise });
  return promise;
}

const NEVER_CACHE_PATH_PREFIXES = [
  '/health',
  '/test-erp-flow',
  '/db/',
  '/auth/',
  '/export',
  '/backup',
];

const READ_ONLY_POST_PATHS = new Set<string>([
  '/planning/validate-mo-compatibility',
]);

function shouldBypassGetCache(req: Request): boolean {
  const pathStr = req.path || '';
  if (NEVER_CACHE_PATH_PREFIXES.some((prefix) => pathStr.startsWith(prefix))) {
    return true;
  }
  const q = req.query || {};
  if (
    q.fresh === '1' ||
    q.fresh === 'true' ||
    q.force === '1' ||
    q.force === 'true' ||
    q.nocache === '1' ||
    q.nocache === 'true'
  ) {
    return true;
  }
  const noCacheHeader = String(req.header('x-kpims-nocache') || '').trim();
  if (noCacheHeader === '1' || noCacheHeader.toLowerCase() === 'true') {
    return true;
  }
  const cacheControl = String(req.header('cache-control') || '').toLowerCase();
  if (cacheControl.includes('no-cache') || cacheControl.includes('no-store')) {
    return true;
  }
  return false;
}

function sendCachedEntry(
  req: Request,
  res: Response,
  entry: CachedResponseEntry,
  cacheHeader: 'HIT' | 'COALESCED',
): void {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  res.setHeader('X-KPIMS-Cache', cacheHeader);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (entry.gzipped && acceptEncoding.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', String(entry.gzipped.length));
    res.status(entry.statusCode).send(entry.gzipped);
    return;
  }
  res.status(entry.statusCode).send(entry.jsonText);
}

/**
 * Express middleware mounted on apiRouter:
 * - Any mutating request (POST/PUT/PATCH/DELETE) immediately invalidates all read caches
 *   before and after handling so UI never observes stale data after writes.
 * - Cacheable GET requests are served in <1ms from pre-serialized/pre-gzipped memory cache
 *   with automatic in-flight request coalescing for concurrent tab loads.
 */
export function apiReadCacheMiddleware(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();

  if (method !== 'GET' && method !== 'HEAD') {
    if (!(method === 'POST' && READ_ONLY_POST_PATHS.has(req.path))) {
      invalidateAllApiReadCache();
      res.on('finish', () => {
        invalidateAllApiReadCache();
      });
    }
    return next();
  }

  if (method === 'HEAD') {
    return next();
  }

  const q = req.query || {};
  const explicitForceFresh =
    q.fresh === '1' ||
    q.fresh === 'true' ||
    q.nocache === '1' ||
    q.nocache === 'true' ||
    String(req.header('x-kpims-nocache') || '').trim() === '1';

  if (explicitForceFresh) {
    invalidateAllApiReadCache();
    return next();
  }

  if (shouldBypassGetCache(req)) {
    return next();
  }

  const cacheKey = req.originalUrl || req.url;
  const now = Date.now();
  const cached = responseCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    hitsCount += 1;
    sendCachedEntry(req, res, cached, 'HIT');
    return;
  }

  const startEpoch = cacheEpoch;
  const existingWaiter = inFlightResponses.get(cacheKey);
  if (existingWaiter && existingWaiter.epoch === startEpoch) {
    existingWaiter.promise
      .then((entry) => {
        if (res.headersSent) return;
        if (entry && cacheEpoch === startEpoch) {
          coalescedCount += 1;
          sendCachedEntry(req, res, entry, 'COALESCED');
        } else {
          next();
        }
      })
      .catch(() => {
        if (!res.headersSent) next();
      });
    return;
  }

  missesCount += 1;

  let resolveWaiter!: (entry: CachedResponseEntry | null) => void;
  let settled = false;
  const waiterPromise = new Promise<CachedResponseEntry | null>((resolve) => {
    resolveWaiter = (entry) => {
      if (!settled) {
        settled = true;
        resolve(entry);
      }
    };
  });

  const waiter: InFlightResponseWaiter = {
    promise: waiterPromise,
    resolve: resolveWaiter,
    epoch: startEpoch,
  };
  inFlightResponses.set(cacheKey, waiter);

  const cleanupWaiter = (entry: CachedResponseEntry | null) => {
    resolveWaiter(entry);
    const current = inFlightResponses.get(cacheKey);
    if (current === waiter) {
      inFlightResponses.delete(cacheKey);
    }
  };

  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    try {
      const statusCode = res.statusCode || 200;
      if (statusCode >= 200 && statusCode < 300 && cacheEpoch === startEpoch) {
        const jsonText = JSON.stringify(body);
        // Only cache reasonably sized JSON payloads (<= 10MB)
        if (jsonText && jsonText.length <= 10 * 1024 * 1024) {
          const gzipped = jsonText.length > 2048 ? zlib.gzipSync(Buffer.from(jsonText, 'utf8')) : null;
          const entry: CachedResponseEntry = {
            statusCode,
            jsonText,
            gzipped,
            expiresAt: Date.now() + DEFAULT_RESPONSE_TTL_MS,
          };
          if (responseCache.size >= MAX_RESPONSE_CACHE_ENTRIES) {
            const oldestKey = responseCache.keys().next().value;
            if (oldestKey !== undefined) responseCache.delete(oldestKey);
          }
          responseCache.set(cacheKey, entry);
          cleanupWaiter(entry);
          res.setHeader('X-KPIMS-Cache', 'MISS');
          // Send directly using our pre-serialized / pre-gzipped payload so server.ts doesn't re-stringify & re-gzip
          const acceptEncoding = String(req.headers['accept-encoding'] || '');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          if (gzipped && acceptEncoding.includes('gzip')) {
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Vary', 'Accept-Encoding');
            res.setHeader('Content-Length', String(gzipped.length));
            return res.status(statusCode).send(gzipped);
          }
          return res.status(statusCode).send(jsonText);
        }
      }
    } catch {
      // Fallback cleanly to default res.json
    }
    cleanupWaiter(null);
    return origJson(body);
  }) as Response['json'];

  res.on('finish', () => cleanupWaiter(null));
  res.on('close', () => cleanupWaiter(null));

  next();
}

export function getApiReadCacheStats() {
  return {
    epoch: cacheEpoch,
    responseEntries: responseCache.size,
    computeEntries: computeCache.size,
    hitsCount,
    coalescedCount,
    missesCount,
  };
}
