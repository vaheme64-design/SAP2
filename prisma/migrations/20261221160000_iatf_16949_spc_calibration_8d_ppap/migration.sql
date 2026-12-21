-- Migration: IATF 16949 Quality Management Upgrade
-- Adds MeasuringGauge, GaugeCalibrationRecord, SpcCharacteristic, SpcMeasurementSample,
-- QualityEightDReport, PartQualityEngineeringDossier, and nullable gauge links on
-- quality_inspections and first_article_inspections.
-- Strictly additive & idempotent. Never modifies existing stock_balances unique constraints.

-- 1. Enums
DO $$ BEGIN
  CREATE TYPE "GaugeStatus" AS ENUM ('CALIBRATED', 'DUE_SOON', 'EXPIRED', 'OUT_OF_SERVICE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "GaugeType" AS ENUM ('MICROMETER', 'CALIPER', 'CHECKING_FIXTURE', 'CMM', 'HEIGHT_GAUGE', 'TORQUE_WRENCH', 'OTHER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "EightDStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'VERIFIED', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "PpapStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'INTERIM_APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. MeasuringGauge
CREATE TABLE IF NOT EXISTS "measuring_gauges" (
  "id" TEXT NOT NULL,
  "assetCode" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "gaugeType" "GaugeType" NOT NULL DEFAULT 'CALIPER',
  "serialNumber" TEXT,
  "manufacturer" TEXT,
  "model" TEXT,
  "measurementRange" TEXT,
  "resolution" TEXT,
  "accuracySpec" TEXT,
  "location" TEXT,
  "custodianName" TEXT,
  "calibrationCycleDays" INTEGER NOT NULL DEFAULT 180,
  "lastCalibratedAt" TIMESTAMP(3),
  "nextCalibrationDueAt" TIMESTAMP(3),
  "status" "GaugeStatus" NOT NULL DEFAULT 'CALIBRATED',
  "notes" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "measuring_gauges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "measuring_gauges_assetCode_key" ON "measuring_gauges"("assetCode");
CREATE INDEX IF NOT EXISTS "measuring_gauges_status_nextCalibrationDueAt_idx" ON "measuring_gauges"("status", "nextCalibrationDueAt");
CREATE INDEX IF NOT EXISTS "measuring_gauges_gaugeType_idx" ON "measuring_gauges"("gaugeType");

-- 3. GaugeCalibrationRecord
CREATE TABLE IF NOT EXISTS "gauge_calibration_records" (
  "id" TEXT NOT NULL,
  "gaugeId" TEXT NOT NULL,
  "certificateNumber" TEXT NOT NULL,
  "labName" TEXT NOT NULL,
  "calibratedAt" TIMESTAMP(3) NOT NULL,
  "nextDueAt" TIMESTAMP(3) NOT NULL,
  "measurementError" DECIMAL(12,5),
  "uncertainty" DECIMAL(12,5),
  "result" TEXT NOT NULL DEFAULT 'PASS',
  "performedBy" TEXT,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gauge_calibration_records_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "gauge_calibration_records_gaugeId_calibratedAt_idx" ON "gauge_calibration_records"("gaugeId", "calibratedAt");

DO $$ BEGIN
  ALTER TABLE "gauge_calibration_records"
    ADD CONSTRAINT "gauge_calibration_records_gaugeId_fkey"
    FOREIGN KEY ("gaugeId") REFERENCES "measuring_gauges"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 4. Nullable gauge links on existing inspection tables
ALTER TABLE "quality_inspections" ADD COLUMN IF NOT EXISTS "gaugeId" TEXT;
ALTER TABLE "quality_inspections" ADD COLUMN IF NOT EXISTS "gaugeCode" TEXT;

DO $$ BEGIN
  ALTER TABLE "quality_inspections"
    ADD CONSTRAINT "quality_inspections_gaugeId_fkey"
    FOREIGN KEY ("gaugeId") REFERENCES "measuring_gauges"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "first_article_inspections" ADD COLUMN IF NOT EXISTS "gaugeId" TEXT;
ALTER TABLE "first_article_inspections" ADD COLUMN IF NOT EXISTS "gaugeCode" TEXT;

DO $$ BEGIN
  ALTER TABLE "first_article_inspections"
    ADD CONSTRAINT "first_article_inspections_gaugeId_fkey"
    FOREIGN KEY ("gaugeId") REFERENCES "measuring_gauges"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 5. SpcCharacteristic
CREATE TABLE IF NOT EXISTS "spc_characteristics" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "partId" TEXT NOT NULL,
  "machineId" TEXT,
  "stationName" TEXT NOT NULL,
  "unit" TEXT NOT NULL DEFAULT 'mm',
  "nominal" DECIMAL(14,5) NOT NULL,
  "usl" DECIMAL(14,5) NOT NULL,
  "lsl" DECIMAL(14,5) NOT NULL,
  "subgroupSize" INTEGER NOT NULL DEFAULT 5,
  "isCritical" BOOLEAN NOT NULL DEFAULT false,
  "notes" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "spc_characteristics_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "spc_characteristics_code_key" ON "spc_characteristics"("code");
CREATE INDEX IF NOT EXISTS "spc_characteristics_partId_active_idx" ON "spc_characteristics"("partId", "active");
CREATE INDEX IF NOT EXISTS "spc_characteristics_machineId_idx" ON "spc_characteristics"("machineId");

DO $$ BEGIN
  ALTER TABLE "spc_characteristics"
    ADD CONSTRAINT "spc_characteristics_partId_fkey"
    FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "spc_characteristics"
    ADD CONSTRAINT "spc_characteristics_machineId_fkey"
    FOREIGN KEY ("machineId") REFERENCES "machines"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 6. SpcMeasurementSample
CREATE TABLE IF NOT EXISTS "spc_measurement_samples" (
  "id" TEXT NOT NULL,
  "characteristicId" TEXT NOT NULL,
  "gaugeId" TEXT,
  "gaugeCode" TEXT,
  "subgroupNumber" INTEGER NOT NULL,
  "subgroupSize" INTEGER NOT NULL,
  "valuesJson" JSONB NOT NULL,
  "sampleMean" DECIMAL(14,5) NOT NULL,
  "sampleRange" DECIMAL(14,5) NOT NULL,
  "shiftCode" TEXT NOT NULL DEFAULT 'MORNING',
  "moNumber" TEXT,
  "operatorName" TEXT NOT NULL,
  "measuredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "spc_measurement_samples_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "spc_measurement_samples_characteristicId_measuredAt_idx" ON "spc_measurement_samples"("characteristicId", "measuredAt");
CREATE INDEX IF NOT EXISTS "spc_measurement_samples_gaugeId_idx" ON "spc_measurement_samples"("gaugeId");
CREATE INDEX IF NOT EXISTS "spc_measurement_samples_moNumber_idx" ON "spc_measurement_samples"("moNumber");

DO $$ BEGIN
  ALTER TABLE "spc_measurement_samples"
    ADD CONSTRAINT "spc_measurement_samples_characteristicId_fkey"
    FOREIGN KEY ("characteristicId") REFERENCES "spc_characteristics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "spc_measurement_samples"
    ADD CONSTRAINT "spc_measurement_samples_gaugeId_fkey"
    FOREIGN KEY ("gaugeId") REFERENCES "measuring_gauges"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 7. QualityEightDReport
CREATE TABLE IF NOT EXISTS "quality_eight_d_reports" (
  "id" TEXT NOT NULL,
  "reportNumber" TEXT NOT NULL,
  "nonconformanceId" TEXT NOT NULL,
  "ncrNumber" TEXT NOT NULL,
  "status" "EightDStatus" NOT NULL DEFAULT 'OPEN',
  "title" TEXT NOT NULL,
  "d1TeamJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "d2ProblemDescription" TEXT,
  "d3ContainmentAction" TEXT,
  "d4RootCauseAnalysis" TEXT,
  "d4FiveWhysJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "d5PermanentCorrectiveAction" TEXT,
  "d6ImplementationValidation" TEXT,
  "d7PreventiveStandardization" TEXT,
  "d8TeamRecognitionClosure" TEXT,
  "targetCloseDate" TIMESTAMP(3),
  "closedAt" TIMESTAMP(3),
  "createdBy" TEXT NOT NULL,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "quality_eight_d_reports_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "quality_eight_d_reports_reportNumber_key" ON "quality_eight_d_reports"("reportNumber");
CREATE INDEX IF NOT EXISTS "quality_eight_d_reports_nonconformanceId_idx" ON "quality_eight_d_reports"("nonconformanceId");
CREATE INDEX IF NOT EXISTS "quality_eight_d_reports_status_createdAt_idx" ON "quality_eight_d_reports"("status", "createdAt");

DO $$ BEGIN
  ALTER TABLE "quality_eight_d_reports"
    ADD CONSTRAINT "quality_eight_d_reports_nonconformanceId_fkey"
    FOREIGN KEY ("nonconformanceId") REFERENCES "quality_nonconformances"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 8. PartQualityEngineeringDossier
CREATE TABLE IF NOT EXISTS "part_quality_engineering_dossiers" (
  "id" TEXT NOT NULL,
  "partId" TEXT NOT NULL,
  "customerName" TEXT NOT NULL DEFAULT 'ساپکو',
  "ppapLevel" INTEGER NOT NULL DEFAULT 3,
  "ppapStatus" "PpapStatus" NOT NULL DEFAULT 'NOT_STARTED',
  "pswNumber" TEXT,
  "pswDate" TIMESTAMP(3),
  "controlPlanVersion" TEXT,
  "controlPlanStatus" TEXT NOT NULL DEFAULT 'DRAFT',
  "pfmeaVersion" TEXT,
  "pfmeaItemsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "documentsChecklistJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "maxRpn" INTEGER NOT NULL DEFAULT 0,
  "notes" TEXT,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "part_quality_engineering_dossiers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "part_quality_engineering_dossiers_partId_key" ON "part_quality_engineering_dossiers"("partId");
CREATE INDEX IF NOT EXISTS "part_quality_engineering_dossiers_ppapStatus_idx" ON "part_quality_engineering_dossiers"("ppapStatus");
CREATE INDEX IF NOT EXISTS "part_quality_engineering_dossiers_maxRpn_idx" ON "part_quality_engineering_dossiers"("maxRpn");

DO $$ BEGIN
  ALTER TABLE "part_quality_engineering_dossiers"
    ADD CONSTRAINT "part_quality_engineering_dossiers_partId_fkey"
    FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
