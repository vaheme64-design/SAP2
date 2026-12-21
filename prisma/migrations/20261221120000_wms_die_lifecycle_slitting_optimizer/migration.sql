-- Strictly additive & idempotent migration:
-- 1. InventoryDocType.BIN_TRANSFER for internal bin-to-bin warehouse transfers
-- 2. DieStatus.SERVICE_DUE for stroke-threshold sharpening warnings
-- 3. DieMountLog table + DiePmServiceLog CMMS & post-service dimensional inspection columns
-- 4. CuttingSlittingPlan table for 1D Coil Slitting Optimizer plans
-- Does NOT alter or drop any existing table or stock_balances NULLS NOT DISTINCT unique index.

-- 1. Additive enum values
ALTER TYPE "InventoryDocType" ADD VALUE IF NOT EXISTS 'BIN_TRANSFER';
ALTER TYPE "DieStatus" ADD VALUE IF NOT EXISTS 'SERVICE_DUE';

-- 2. Additive columns on die_pm_service_logs
ALTER TABLE "die_pm_service_logs" ADD COLUMN IF NOT EXISTS "maintenanceRequestId" TEXT;
ALTER TABLE "die_pm_service_logs" ADD COLUMN IF NOT EXISTS "postServiceInspectionPassed" BOOLEAN;
ALTER TABLE "die_pm_service_logs" ADD COLUMN IF NOT EXISTS "postServiceInspectorName" TEXT;
ALTER TABLE "die_pm_service_logs" ADD COLUMN IF NOT EXISTS "postServiceInspectedAt" TIMESTAMP(3);
ALTER TABLE "die_pm_service_logs" ADD COLUMN IF NOT EXISTS "postServiceMeasurementsJson" JSONB;

CREATE INDEX IF NOT EXISTS "die_pm_service_logs_maintenanceRequestId_idx" ON "die_pm_service_logs"("maintenanceRequestId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'die_pm_service_logs_maintenanceRequestId_fkey'
  ) THEN
    ALTER TABLE "die_pm_service_logs"
      ADD CONSTRAINT "die_pm_service_logs_maintenanceRequestId_fkey"
      FOREIGN KEY ("maintenanceRequestId") REFERENCES "maintenance_requests"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. Die Tool Room Mount Lifecycle Log
CREATE TABLE IF NOT EXISTS "die_mount_logs" (
    "id" TEXT NOT NULL,
    "mountNumber" TEXT NOT NULL,
    "dieId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "installerName" TEXT NOT NULL,
    "unmountedByName" TEXT,
    "mountedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unmountedAt" TIMESTAMP(3),
    "strokesAtMount" INTEGER NOT NULL DEFAULT 0,
    "strokesAtUnmount" INTEGER,
    "strokesProduced" INTEGER NOT NULL DEFAULT 0,
    "adapterPlateUsed" BOOLEAN NOT NULL DEFAULT false,
    "clampingType" TEXT,
    "compatibilityVerified" BOOLEAN NOT NULL DEFAULT true,
    "compatibilityNotes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'MOUNTED',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "die_mount_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "die_mount_logs_mountNumber_key" ON "die_mount_logs"("mountNumber");
CREATE INDEX IF NOT EXISTS "die_mount_logs_dieId_mountedAt_idx" ON "die_mount_logs"("dieId", "mountedAt");
CREATE INDEX IF NOT EXISTS "die_mount_logs_machineId_status_idx" ON "die_mount_logs"("machineId", "status");
CREATE INDEX IF NOT EXISTS "die_mount_logs_status_idx" ON "die_mount_logs"("status");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'die_mount_logs_dieId_fkey'
  ) THEN
    ALTER TABLE "die_mount_logs"
      ADD CONSTRAINT "die_mount_logs_dieId_fkey"
      FOREIGN KEY ("dieId") REFERENCES "dies"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'die_mount_logs_machineId_fkey'
  ) THEN
    ALTER TABLE "die_mount_logs"
      ADD CONSTRAINT "die_mount_logs_machineId_fkey"
      FOREIGN KEY ("machineId") REFERENCES "machines"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. 1D Coil Slitting Optimization Plans
CREATE TABLE IF NOT EXISTS "cutting_slitting_plans" (
    "id" TEXT NOT NULL,
    "planNumber" TEXT NOT NULL,
    "coilId" TEXT,
    "coilCode" TEXT NOT NULL,
    "coilWidthMm" DECIMAL(10,2) NOT NULL,
    "coilThicknessMm" DECIMAL(10,3) NOT NULL,
    "materialGrade" TEXT NOT NULL,
    "bladeKerfMm" DECIMAL(10,3) NOT NULL DEFAULT 1.5,
    "edgeTrimMm" DECIMAL(10,2) NOT NULL DEFAULT 20,
    "usedWidthMm" DECIMAL(10,2) NOT NULL,
    "remnantWidthMm" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "trimWasteMm" DECIMAL(10,2) NOT NULL,
    "trimWastePercent" DECIMAL(6,3) NOT NULL,
    "patternJson" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "cuttingProgramId" TEXT,
    "cuttingProgramNumber" TEXT,
    "generatedOffcutId" TEXT,
    "generatedOffcutCode" TEXT,
    "createdBy" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cutting_slitting_plans_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "cutting_slitting_plans_planNumber_key" ON "cutting_slitting_plans"("planNumber");
CREATE INDEX IF NOT EXISTS "cutting_slitting_plans_status_createdAt_idx" ON "cutting_slitting_plans"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "cutting_slitting_plans_coilId_idx" ON "cutting_slitting_plans"("coilId");
CREATE INDEX IF NOT EXISTS "cutting_slitting_plans_cuttingProgramId_idx" ON "cutting_slitting_plans"("cuttingProgramId");
CREATE INDEX IF NOT EXISTS "cutting_slitting_plans_generatedOffcutId_idx" ON "cutting_slitting_plans"("generatedOffcutId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'cutting_slitting_plans_coilId_fkey'
  ) THEN
    ALTER TABLE "cutting_slitting_plans"
      ADD CONSTRAINT "cutting_slitting_plans_coilId_fkey"
      FOREIGN KEY ("coilId") REFERENCES "physical_coils"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'cutting_slitting_plans_cuttingProgramId_fkey'
  ) THEN
    ALTER TABLE "cutting_slitting_plans"
      ADD CONSTRAINT "cutting_slitting_plans_cuttingProgramId_fkey"
      FOREIGN KEY ("cuttingProgramId") REFERENCES "cutting_programs"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'cutting_slitting_plans_generatedOffcutId_fkey'
  ) THEN
    ALTER TABLE "cutting_slitting_plans"
      ADD CONSTRAINT "cutting_slitting_plans_generatedOffcutId_fkey"
      FOREIGN KEY ("generatedOffcutId") REFERENCES "usable_offcuts"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
