import fs from 'node:fs';
import path from 'node:path';

/**
 * Removes unused non-PostgreSQL WASM engines, Edge wasm-base64 bundles,
 * and source maps from @prisma/client/runtime to keep production builds lean.
 * Preserves Node.js PostgreSQL native engine & runtime files untouched.
 */
const runtimeDir = path.resolve('node_modules/@prisma/client/runtime');
let removedBytes = 0;
let removedCount = 0;

if (fs.existsSync(runtimeDir)) {
  const unusedPatterns = [
    /cockroachdb/i,
    /mysql/i,
    /sqlserver/i,
    /sqlite/i,
    /wasm-base64/i,
    /\.map$/i,
  ];

  for (const entry of fs.readdirSync(runtimeDir)) {
    if (unusedPatterns.some(rx => rx.test(entry))) {
      const fullPath = path.join(runtimeDir, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          removedBytes += stat.size;
          fs.unlinkSync(fullPath);
          removedCount += 1;
        }
      } catch {
        // ignore read-only or concurrent deletion
      }
    }
  }
}

// Also remove unused Edge/WASM files in generated .prisma/client (PostgreSQL Node.js uses libquery_engine-*.so.node)
const dotPrismaDir = path.resolve('node_modules/.prisma/client');
if (fs.existsSync(dotPrismaDir)) {
  for (const entry of fs.readdirSync(dotPrismaDir)) {
    if (/\.wasm$/i.test(entry) || /^wasm.*\.m?js$/i.test(entry) || /^edge\.js$/i.test(entry)) {
      const fullPath = path.join(dotPrismaDir, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          removedBytes += stat.size;
          fs.unlinkSync(fullPath);
          removedCount += 1;
        }
      } catch {
        // ignore
      }
    }
  }
}

if (removedCount > 0) {
  const mb = (removedBytes / (1024 * 1024)).toFixed(1);
  console.log(`[build-size] Pruned ${removedCount} unused Prisma runtime/WASM/map files (${mb} MB saved).`);
}
