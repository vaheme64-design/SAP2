/**
 * ENG-3: Demo Data Isolation Guard
 * Ensures factory production databases are never polluted by INITIAL_* demo records
 * and demo seed/clean operations only execute under explicit DEMO_SEED=1 in development.
 */

import type { Response } from 'express';
import { isDatabaseUrlConfigured } from '../db/prisma';

export function isDemoSeedFlagEnabled(): boolean {
  return process.env.DEMO_SEED === '1' && process.env.NODE_ENV === 'development';
}

export function isProductionDatabaseActive(): boolean {
  if (process.env.NODE_ENV === 'production') {
    return true;
  }
  return isDatabaseUrlConfigured() && process.env.DEMO_SEED !== '1';
}

/**
 * Returns true only when fallback in-memory sample seeding is safe
 * (e.g. unit tests running without DATABASE_URL, or explicit DEMO_SEED=1 in dev).
 */
export function isInMemoryDemoFallbackAllowed(): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  if (!isDatabaseUrlConfigured()) {
    return true;
  }
  return process.env.DEMO_SEED === '1';
}

export function assertDemoEndpointAllowed(res: Response): boolean {
  if (process.env.NODE_ENV === 'production') {
    res.status(403).json({
      success: false,
      code: 'DEMO_OPERATION_BLOCKED_IN_PRODUCTION',
      error:
        'عملیات داده‌های نمونه (Seed / Clean) در محیط عملیاتی (Production) مسدود است. فقط با DEMO_SEED=1 در محیط توسعه مجاز است.',
    });
    return false;
  }

  if (isDatabaseUrlConfigured() && process.env.DEMO_SEED !== '1') {
    res.status(403).json({
      success: false,
      code: 'DEMO_SEED_FLAG_REQUIRED',
      error:
        'برای محافظت از داده‌های واقعی کارخانه، اجرای عملیات دمو روی پایگاه‌داده متصل فقط با تنظیم صریح DEMO_SEED=1 در محیط توسعه مجاز است.',
    });
    return false;
  }

  return true;
}
