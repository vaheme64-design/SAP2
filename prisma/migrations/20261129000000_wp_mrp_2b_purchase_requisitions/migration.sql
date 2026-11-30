-- =========================================================================
-- KPIMS WP-MRP-2B: PostgreSQL-Persisted MRP Purchase Requisitions Migration
-- =========================================================================
-- Additive-only relational migration for MRP Purchase Requisitions (PR):
--   1. Adds PURCHASE_REQUISITION to DocReferenceType enum
--   2. Creates PurchaseRequisitionStatus, PurchaseRequisitionLineStatus, PrSupplySource enums
--   3. Creates purchase_requisitions, purchase_requisition_lines,
--      and purchase_requisition_receipt_links tables with explicit DECIMAL(18,6)
--      precision, nullable unknown weight columns, and integrity CHECK constraints
--
-- NOTE: Intentionally does NOT alter `stock_balances` or its NULLS NOT DISTINCT
-- unique index established in 20261125070000_inventory_p0a_constraints_and_ledger_hardening.
-- No existing table, column, constraint, or index is dropped, renamed, or altered destructively.
-- =========================================================================

-- AlterEnum
ALTER TYPE "DocReferenceType" ADD VALUE IF NOT EXISTS 'PURCHASE_REQUISITION';

-- CreateEnum
CREATE TYPE "PurchaseRequisitionStatus" AS ENUM (
    'OPEN',
    'APPROVED',
    'ORDERED',
    'PARTIALLY_RECEIVED',
    'CLOSED',
    'CANCELLED'
);

-- CreateEnum
CREATE TYPE "PurchaseRequisitionLineStatus" AS ENUM (
    'OPEN',
    'APPROVED',
    'ORDERED',
    'PARTIALLY_RECEIVED',
    'CLOSED',
    'CANCELLED'
);

-- CreateEnum
CREATE TYPE "PrSupplySource" AS ENUM (
    'MARKET_PURCHASE',
    'SAPCO_CONTRACT'
);

-- CreateTable: purchase_requisitions
CREATE TABLE "purchase_requisitions" (
    "id" TEXT NOT NULL,
    "prNumber" TEXT NOT NULL,
    "status" "PurchaseRequisitionStatus" NOT NULL DEFAULT 'OPEN',
    "mrpRunRef" TEXT,
    "mrpHorizonDays" INTEGER,
    "mrpReferenceDate" TIMESTAMP(3),
    "mrpInputSnapshot" JSONB,
    "requestedByUserId" TEXT,
    "requestedByName" TEXT,
    "approvedByUserId" TEXT,
    "approvedByName" TEXT,
    "approvedAt" TIMESTAMP(3),
    "orderedByUserId" TEXT,
    "orderedByName" TEXT,
    "orderedAt" TIMESTAMP(3),
    "externalOrderRef" TEXT,
    "cancelledByUserId" TEXT,
    "cancelledByName" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancellationReason" TEXT,
    "notes" TEXT,
    "idempotencyKey" TEXT,
    "requestFingerprint" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purchase_requisitions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "purchase_requisitions_meta_chk" CHECK (
        "version" >= 1
        AND ("mrpHorizonDays" IS NULL OR "mrpHorizonDays" > 0)
    )
);

-- CreateTable: purchase_requisition_lines
CREATE TABLE "purchase_requisition_lines" (
    "id" TEXT NOT NULL,
    "requisitionId" TEXT NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "partId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "requestedQty" DECIMAL(18,6) NOT NULL,
    "requestedWeightKg" DECIMAL(18,6),
    "receivedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "receivedWeightKg" DECIMAL(18,6),
    "mrpShortageAtCreation" DECIMAL(18,6),
    "requiredDate" TIMESTAMP(3) NOT NULL,
    "supplySource" "PrSupplySource" NOT NULL DEFAULT 'MARKET_PURCHASE',
    "materialContractId" TEXT,
    "status" "PurchaseRequisitionLineStatus" NOT NULL DEFAULT 'OPEN',
    "demandTraceSnapshot" JSONB,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purchase_requisition_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "purchase_requisition_lines_qty_chk" CHECK (
        "lineNumber" >= 1
        AND "requestedQty" > 0
        AND "receivedQty" >= 0
        AND ("requestedWeightKg" IS NULL OR "requestedWeightKg" > 0)
        AND ("receivedWeightKg" IS NULL OR "receivedWeightKg" >= 0)
        AND ("mrpShortageAtCreation" IS NULL OR "mrpShortageAtCreation" >= 0)
        AND "version" >= 1
    )
);

-- CreateTable: purchase_requisition_receipt_links
CREATE TABLE "purchase_requisition_receipt_links" (
    "id" TEXT NOT NULL,
    "requisitionLineId" TEXT NOT NULL,
    "inventoryDocumentId" TEXT NOT NULL,
    "inventoryDocumentLineId" TEXT NOT NULL,
    "creditedQty" DECIMAL(18,6) NOT NULL,
    "creditedWeightKg" DECIMAL(18,6),
    "isReversed" BOOLEAN NOT NULL DEFAULT false,
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purchase_requisition_receipt_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "purchase_requisition_receipt_links_qty_chk" CHECK (
        "creditedQty" > 0
        AND ("creditedWeightKg" IS NULL OR "creditedWeightKg" > 0)
    )
);

-- Unique Indexes
CREATE UNIQUE INDEX "purchase_requisitions_prNumber_key" ON "purchase_requisitions"("prNumber");
CREATE UNIQUE INDEX "purchase_requisitions_idempotencyKey_key" ON "purchase_requisitions"("idempotencyKey");
CREATE UNIQUE INDEX "purchase_requisition_lines_requisitionId_lineNumber_key" ON "purchase_requisition_lines"("requisitionId", "lineNumber");
CREATE UNIQUE INDEX "purchase_requisition_receipt_links_inventoryDocumentLineId_key" ON "purchase_requisition_receipt_links"("inventoryDocumentLineId");

-- Secondary Indexes: purchase_requisitions
CREATE INDEX "purchase_requisitions_status_createdAt_idx" ON "purchase_requisitions"("status", "createdAt");
CREATE INDEX "purchase_requisitions_mrpRunRef_idx" ON "purchase_requisitions"("mrpRunRef");
CREATE INDEX "purchase_requisitions_requestedByUserId_idx" ON "purchase_requisitions"("requestedByUserId");

-- Secondary Indexes: purchase_requisition_lines
CREATE INDEX "purchase_requisition_lines_partId_status_requiredDate_idx" ON "purchase_requisition_lines"("partId", "status", "requiredDate");
CREATE INDEX "purchase_requisition_lines_materialContractId_status_idx" ON "purchase_requisition_lines"("materialContractId", "status");
CREATE INDEX "purchase_requisition_lines_status_requiredDate_idx" ON "purchase_requisition_lines"("status", "requiredDate");

-- Secondary Indexes: purchase_requisition_receipt_links
CREATE INDEX "purchase_requisition_receipt_links_requisitionLineId_isReversed_idx" ON "purchase_requisition_receipt_links"("requisitionLineId", "isReversed");
CREATE INDEX "purchase_requisition_receipt_links_inventoryDocumentId_idx" ON "purchase_requisition_receipt_links"("inventoryDocumentId");

-- Foreign Keys: purchase_requisitions
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_orderedByUserId_fkey" FOREIGN KEY ("orderedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_cancelledByUserId_fkey" FOREIGN KEY ("cancelledByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Foreign Keys: purchase_requisition_lines
ALTER TABLE "purchase_requisition_lines" ADD CONSTRAINT "purchase_requisition_lines_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "purchase_requisitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "purchase_requisition_lines" ADD CONSTRAINT "purchase_requisition_lines_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_requisition_lines" ADD CONSTRAINT "purchase_requisition_lines_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units_of_measure"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_requisition_lines" ADD CONSTRAINT "purchase_requisition_lines_materialContractId_fkey" FOREIGN KEY ("materialContractId") REFERENCES "material_contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Foreign Keys: purchase_requisition_receipt_links
ALTER TABLE "purchase_requisition_receipt_links" ADD CONSTRAINT "purchase_requisition_receipt_links_requisitionLineId_fkey" FOREIGN KEY ("requisitionLineId") REFERENCES "purchase_requisition_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_requisition_receipt_links" ADD CONSTRAINT "purchase_requisition_receipt_links_inventoryDocumentId_fkey" FOREIGN KEY ("inventoryDocumentId") REFERENCES "inventory_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "purchase_requisition_receipt_links" ADD CONSTRAINT "purchase_requisition_receipt_links_inventoryDocumentLineId_fkey" FOREIGN KEY ("inventoryDocumentLineId") REFERENCES "inventory_document_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
