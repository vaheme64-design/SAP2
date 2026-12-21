-- Additive migration: Stage Input/Output Part Transformation & Configurable Approval Workflow Engine
-- Non-destructive: preserves all existing tables, rows, constraints, and indexes (including NULLS NOT DISTINCT).

-- 1. Optional Stage Input/Output Part Transformation columns on route_operations
ALTER TABLE "route_operations"
  ADD COLUMN IF NOT EXISTS "inputPartId" TEXT,
  ADD COLUMN IF NOT EXISTS "outputPartId" TEXT,
  ADD COLUMN IF NOT EXISTS "transformationRatio" DECIMAL(18, 6);

CREATE INDEX IF NOT EXISTS "route_operations_inputPartId_idx" ON "route_operations"("inputPartId");
CREATE INDEX IF NOT EXISTS "route_operations_outputPartId_idx" ON "route_operations"("outputPartId");

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'route_operations_inputPartId_fkey'
  ) THEN
    ALTER TABLE "route_operations"
      ADD CONSTRAINT "route_operations_inputPartId_fkey"
      FOREIGN KEY ("inputPartId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'route_operations_outputPartId_fkey'
  ) THEN
    ALTER TABLE "route_operations"
      ADD CONSTRAINT "route_operations_outputPartId_fkey"
      FOREIGN KEY ("outputPartId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. Optional Stage Input/Output Part Transformation columns on production_operations
ALTER TABLE "production_operations"
  ADD COLUMN IF NOT EXISTS "inputPartId" TEXT,
  ADD COLUMN IF NOT EXISTS "outputPartId" TEXT,
  ADD COLUMN IF NOT EXISTS "transformationRatio" DECIMAL(18, 6);

CREATE INDEX IF NOT EXISTS "production_operations_inputPartId_idx" ON "production_operations"("inputPartId");
CREATE INDEX IF NOT EXISTS "production_operations_outputPartId_idx" ON "production_operations"("outputPartId");

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'production_operations_inputPartId_fkey'
  ) THEN
    ALTER TABLE "production_operations"
      ADD CONSTRAINT "production_operations_inputPartId_fkey"
      FOREIGN KEY ("inputPartId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'production_operations_outputPartId_fkey'
  ) THEN
    ALTER TABLE "production_operations"
      ADD CONSTRAINT "production_operations_outputPartId_fkey"
      FOREIGN KEY ("outputPartId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. Approval Workflow Enums
DO $$ BEGIN
  CREATE TYPE "ApprovalDocumentType" AS ENUM (
    'INVENTORY_REVERSAL',
    'COUNT_ADJUSTMENT',
    'PURCHASE_REQUISITION',
    'PO_APPROVAL',
    'MO_SCRAP_OVER_NORM'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ApprovalRequestStatus" AS ENUM (
    'PENDING',
    'APPROVED',
    'REJECTED',
    'EXECUTED',
    'CANCELLED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ApprovalStepDecision" AS ENUM (
    'PENDING',
    'APPROVED',
    'REJECTED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 4. Approval Rules table
CREATE TABLE IF NOT EXISTS "approval_rules" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "documentType" "ApprovalDocumentType" NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "priority" INTEGER NOT NULL DEFAULT 100,
  "minAmountToman" DECIMAL(20, 2),
  "minScrapPercent" DECIMAL(8, 4),
  "minAbsVarianceQty" DECIMAL(18, 6),
  "alwaysRequire" BOOLEAN NOT NULL DEFAULT false,
  "requiredSteps" INTEGER NOT NULL DEFAULT 1,
  "stepRolesJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "updatedByName" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "approval_rules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "approval_rules_code_key" ON "approval_rules"("code");
CREATE INDEX IF NOT EXISTS "approval_rules_documentType_isActive_priority_idx"
  ON "approval_rules"("documentType", "isActive", "priority");

-- 5. Approval Requests table
CREATE TABLE IF NOT EXISTS "approval_requests" (
  "id" TEXT NOT NULL,
  "requestNumber" TEXT NOT NULL,
  "ruleId" TEXT,
  "documentType" "ApprovalDocumentType" NOT NULL,
  "targetEntityName" TEXT NOT NULL,
  "targetEntityId" TEXT NOT NULL,
  "targetDocumentNumber" TEXT,
  "status" "ApprovalRequestStatus" NOT NULL DEFAULT 'PENDING',
  "currentStep" INTEGER NOT NULL DEFAULT 1,
  "totalSteps" INTEGER NOT NULL DEFAULT 1,
  "thresholdMetricLabel" TEXT,
  "thresholdMetricValue" DECIMAL(20, 4),
  "ruleThresholdValue" DECIMAL(20, 4),
  "summaryTitle" TEXT NOT NULL,
  "summaryDescription" TEXT,
  "payloadJson" JSONB NOT NULL,
  "requesterName" TEXT NOT NULL,
  "requesterRef" TEXT,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt" TIMESTAMP(3),
  "executedAt" TIMESTAMP(3),
  "executionResultJson" JSONB,
  "executionError" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "approval_requests_requestNumber_key" ON "approval_requests"("requestNumber");
CREATE INDEX IF NOT EXISTS "approval_requests_status_documentType_requestedAt_idx"
  ON "approval_requests"("status", "documentType", "requestedAt");
CREATE INDEX IF NOT EXISTS "approval_requests_targetEntityName_targetEntityId_idx"
  ON "approval_requests"("targetEntityName", "targetEntityId");
CREATE INDEX IF NOT EXISTS "approval_requests_ruleId_idx" ON "approval_requests"("ruleId");

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'approval_requests_ruleId_fkey'
  ) THEN
    ALTER TABLE "approval_requests"
      ADD CONSTRAINT "approval_requests_ruleId_fkey"
      FOREIGN KEY ("ruleId") REFERENCES "approval_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 6. Approval Step Logs table
CREATE TABLE IF NOT EXISTS "approval_step_logs" (
  "id" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "stepNumber" INTEGER NOT NULL,
  "approverRoleLabel" TEXT NOT NULL,
  "approverName" TEXT,
  "approverRef" TEXT,
  "decision" "ApprovalStepDecision" NOT NULL DEFAULT 'PENDING',
  "reason" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "approval_step_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "approval_step_logs_requestId_stepNumber_key"
  ON "approval_step_logs"("requestId", "stepNumber");
CREATE INDEX IF NOT EXISTS "approval_step_logs_requestId_decision_idx"
  ON "approval_step_logs"("requestId", "decision");

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'approval_step_logs_requestId_fkey'
  ) THEN
    ALTER TABLE "approval_step_logs"
      ADD CONSTRAINT "approval_step_logs_requestId_fkey"
      FOREIGN KEY ("requestId") REFERENCES "approval_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
