-- =========================================================================
-- KPIMS Phase 1: PostgreSQL Single Source of Truth for Engineering Master Data
-- Tables: boms, bom_items, and additional metadata columns on operations
-- Note: For local review / isolated kpims_test only. Do not apply to production without authorization.
-- =========================================================================

-- AlterTable: operations (optional master operation definition fields)
ALTER TABLE "operations"
  ADD COLUMN IF NOT EXISTS "stationType" TEXT,
  ADD COLUMN IF NOT EXISTS "defaultCycleTimeSec" INTEGER DEFAULT 30,
  ADD COLUMN IF NOT EXISTS "defaultSetupTimeMin" INTEGER DEFAULT 30,
  ADD COLUMN IF NOT EXISTS "category" TEXT,
  ADD COLUMN IF NOT EXISTS "description" TEXT;

-- CreateTable: boms (Engineering BOM Header)
CREATE TABLE IF NOT EXISTS "boms" (
    "id" TEXT NOT NULL,
    "assemblyPartId" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT 'V1.0',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "carModel" TEXT,
    "effectiveDate" TEXT,
    "totalNetWeightKg" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "totalGrossWeightKg" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "yieldEfficiencyPercent" DECIMAL(65,30) NOT NULL DEFAULT 100,
    "notes" TEXT,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "boms_pkey" PRIMARY KEY ("id")
);

-- CreateTable: bom_items (Engineering BOM Component Lines)
CREATE TABLE IF NOT EXISTS "bom_items" (
    "id" TEXT NOT NULL,
    "bomId" TEXT NOT NULL,
    "parentBomItemId" TEXT,
    "componentPartId" TEXT NOT NULL,
    "componentType" TEXT NOT NULL DEFAULT 'SUB_COMPONENT',
    "quantityPerAssembly" DECIMAL(65,30) NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'PCS',
    "grossWeightKg" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "netWeightKg" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "scrapAllowancePercent" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "joiningProcess" TEXT DEFAULT 'NONE',
    "subMoRequired" BOOLEAN NOT NULL DEFAULT false,
    "subRoutingId" TEXT,
    "stageJoinedStepNumber" INTEGER,
    "supplierSource" TEXT,
    "level" INTEGER NOT NULL DEFAULT 1,
    "isSubAssembly" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bom_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "boms_assemblyPartId_version_key" ON "boms"("assemblyPartId", "version");
CREATE INDEX IF NOT EXISTS "boms_assemblyPartId_isActive_idx" ON "boms"("assemblyPartId", "isActive");
CREATE INDEX IF NOT EXISTS "bom_items_bomId_idx" ON "bom_items"("bomId");
CREATE INDEX IF NOT EXISTS "bom_items_componentPartId_idx" ON "bom_items"("componentPartId");

-- AddForeignKey
ALTER TABLE "boms"
  ADD CONSTRAINT "boms_assemblyPartId_fkey"
  FOREIGN KEY ("assemblyPartId") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bom_items"
  ADD CONSTRAINT "bom_items_bomId_fkey"
  FOREIGN KEY ("bomId") REFERENCES "boms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "bom_items"
  ADD CONSTRAINT "bom_items_parentBomItemId_fkey"
  FOREIGN KEY ("parentBomItemId") REFERENCES "bom_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "bom_items"
  ADD CONSTRAINT "bom_items_componentPartId_fkey"
  FOREIGN KEY ("componentPartId") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
