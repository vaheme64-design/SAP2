-- Additive Migration: Relational S&OP Cycles (SopCycle/SopCycleLine),
-- SMED DieChangeoverMatrix + Die.dieFamily, and FactoryCalendarDay (PL-05..PL-07)
-- Strictly additive: does not alter or drop any existing table, column, or index
-- (including stock_balances NULLS NOT DISTINCT unique index).

-- 1. Optional dieFamily column on dies for real SMED family grouping
ALTER TABLE "dies" ADD COLUMN IF NOT EXISTS "dieFamily" TEXT;
CREATE INDEX IF NOT EXISTS "dies_dieFamily_idx" ON "dies"("dieFamily");

-- 2. Relational S&OP Cycles
CREATE TABLE IF NOT EXISTS "sop_cycles" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "monthLabel" TEXT NOT NULL,
    "jalaliYear" INTEGER,
    "jalaliMonth" INTEGER,
    "scenario" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "decisionText" TEXT NOT NULL,
    "ownerName" TEXT NOT NULL,
    "totalDemandUnits" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalRequiredHours" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalAvailableHours" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalCapacityGapHours" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalRevenueToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "totalCostToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "projectedMarginPct" DECIMAL(8,2),
    "lockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sop_cycles_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sop_cycles_status_lockedAt_idx" ON "sop_cycles"("status", "lockedAt");
CREATE INDEX IF NOT EXISTS "sop_cycles_jalaliYear_jalaliMonth_idx" ON "sop_cycles"("jalaliYear", "jalaliMonth");

-- 3. Relational S&OP Cycle Monthly Lines
CREATE TABLE IF NOT EXISTS "sop_cycle_lines" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "monthIndex" INTEGER NOT NULL,
    "monthLabel" TEXT NOT NULL,
    "jalaliYear" INTEGER,
    "jalaliMonth" INTEGER,
    "workingDays" INTEGER NOT NULL DEFAULT 0,
    "demandUnits" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "requiredHours" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "availableHours" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "capacityGapHours" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "utilizationPct" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "revenueToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "costToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "marginPct" DECIMAL(8,2),
    "hasGap" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sop_cycle_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sop_cycle_lines_cycleId_monthIndex_key" ON "sop_cycle_lines"("cycleId", "monthIndex");
CREATE INDEX IF NOT EXISTS "sop_cycle_lines_cycleId_idx" ON "sop_cycle_lines"("cycleId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sop_cycle_lines_cycleId_fkey'
  ) THEN
    ALTER TABLE "sop_cycle_lines"
      ADD CONSTRAINT "sop_cycle_lines_cycleId_fkey"
      FOREIGN KEY ("cycleId") REFERENCES "sop_cycles"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. SMED Die Changeover Matrix (real Die family / Die FK links)
CREATE TABLE IF NOT EXISTS "die_changeover_matrix" (
    "id" TEXT NOT NULL,
    "fromFamily" TEXT NOT NULL,
    "toFamily" TEXT NOT NULL,
    "fromDieId" TEXT,
    "toDieId" TEXT,
    "changeoverMinutes" INTEGER NOT NULL,
    "costPerMinuteToman" DECIMAL(18,2) NOT NULL DEFAULT 45000,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "die_changeover_matrix_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "die_changeover_matrix_fromFamily_toFamily_key" ON "die_changeover_matrix"("fromFamily", "toFamily");
CREATE INDEX IF NOT EXISTS "die_changeover_matrix_fromDieId_idx" ON "die_changeover_matrix"("fromDieId");
CREATE INDEX IF NOT EXISTS "die_changeover_matrix_toDieId_idx" ON "die_changeover_matrix"("toDieId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'die_changeover_matrix_fromDieId_fkey'
  ) THEN
    ALTER TABLE "die_changeover_matrix"
      ADD CONSTRAINT "die_changeover_matrix_fromDieId_fkey"
      FOREIGN KEY ("fromDieId") REFERENCES "dies"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'die_changeover_matrix_toDieId_fkey'
  ) THEN
    ALTER TABLE "die_changeover_matrix"
      ADD CONSTRAINT "die_changeover_matrix_toDieId_fkey"
      FOREIGN KEY ("toDieId") REFERENCES "dies"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 5. Factory Working Calendar & Holidays
CREATE TABLE IF NOT EXISTS "factory_calendar_days" (
    "id" TEXT NOT NULL,
    "calendarDate" TIMESTAMP(3) NOT NULL,
    "jalaliDate" TEXT,
    "isWorkingDay" BOOLEAN NOT NULL DEFAULT true,
    "isHoliday" BOOLEAN NOT NULL DEFAULT false,
    "holidayName" TEXT,
    "availableShiftMultiplier" DECIMAL(6,3) NOT NULL DEFAULT 1.0,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "factory_calendar_days_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "factory_calendar_days_calendarDate_key" ON "factory_calendar_days"("calendarDate");
CREATE INDEX IF NOT EXISTS "factory_calendar_days_calendarDate_isWorkingDay_idx" ON "factory_calendar_days"("calendarDate", "isWorkingDay");
