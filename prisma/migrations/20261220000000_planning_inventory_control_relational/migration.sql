-- Additive migration for Planning & Inventory Control Relational Models
-- Creates: part_inventory_policies, cycle_count_entries, conwip_line_configs,
--          sop_cycle_decisions, die_changeover_rules, forecast_configs,
--          procurement_order_records
-- Does NOT modify stock_balances or any existing unique constraints/indexes.

-- CreateTable
CREATE TABLE "part_inventory_policies" (
    "id" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "serviceLevelPct" DECIMAL(6,2) NOT NULL DEFAULT 95,
    "lotSizingMethod" TEXT NOT NULL DEFAULT 'EOQ',
    "moq" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "orderMultiple" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "orderCap" DECIMAL(18,6) NOT NULL DEFAULT 100000,
    "aggregationDays" INTEGER NOT NULL DEFAULT 14,
    "orderingCostToman" DECIMAL(18,2) NOT NULL DEFAULT 450000,
    "holdingCostRate" DECIMAL(8,6) NOT NULL DEFAULT 0.24,
    "reviewCycleDays" INTEGER NOT NULL DEFAULT 90,
    "lastReviewedAt" TIMESTAMP(3),
    "demandStdDevDaily" DECIMAL(18,6),
    "leadTimeStdDevDays" DECIMAL(10,4) NOT NULL DEFAULT 2,
    "unitStdMaterialCost" DECIMAL(18,2),
    "unitStdOverheadCost" DECIMAL(18,2),
    "unitActualCost" DECIMAL(18,2),
    "forecastMethod" TEXT NOT NULL DEFAULT 'MOVING_AVG',
    "forecastAlpha" DECIMAL(6,4) NOT NULL DEFAULT 0.35,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "part_inventory_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cycle_count_entries" (
    "id" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "warehouseId" TEXT,
    "abcClass" TEXT NOT NULL DEFAULT 'B',
    "systemQty" DECIMAL(18,6) NOT NULL,
    "countedQty" DECIMAL(18,6) NOT NULL,
    "varianceQty" DECIMAL(18,6) NOT NULL,
    "accuracyPct" DECIMAL(6,2) NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "linkedScrapQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "adjustmentDocId" TEXT,
    "adjustmentDocNumber" TEXT,
    "scrapDocId" TEXT,
    "scrapDocNumber" TEXT,
    "countedBy" TEXT NOT NULL,
    "countedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cycle_count_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conwip_line_configs" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "lineName" TEXT NOT NULL,
    "wipCap" INTEGER NOT NULL DEFAULT 6,
    "releasePolicy" TEXT NOT NULL DEFAULT 'CONWIP',
    "gateStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "notes" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conwip_line_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sop_cycle_decisions" (
    "id" TEXT NOT NULL,
    "monthLabel" TEXT NOT NULL,
    "scenario" TEXT NOT NULL,
    "decisionText" TEXT NOT NULL,
    "ownerName" TEXT NOT NULL,
    "totalDemandUnits" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalCapacityHours" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "projectedMarginPct" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'LOCKED',
    "lockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sop_cycle_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "die_changeover_rules" (
    "id" TEXT NOT NULL,
    "fromFamily" TEXT NOT NULL,
    "toFamily" TEXT NOT NULL,
    "changeoverMinutes" INTEGER NOT NULL,
    "costPerMinuteToman" DECIMAL(18,2) NOT NULL DEFAULT 45000,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "die_changeover_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forecast_configs" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "method" TEXT NOT NULL DEFAULT 'MOVING_AVG',
    "alpha" DECIMAL(6,4) NOT NULL DEFAULT 0.35,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "forecast_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procurement_order_records" (
    "id" TEXT NOT NULL,
    "poNumber" TEXT NOT NULL,
    "prNumber" TEXT,
    "supplierCode" TEXT NOT NULL,
    "supplierName" TEXT NOT NULL,
    "partId" TEXT,
    "partNumber" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "orderedQty" DECIMAL(18,6) NOT NULL,
    "receivedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "invoicedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "unitPriceToman" DECIMAL(18,2) NOT NULL,
    "invoicedUnitPriceToman" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "invoiceNumber" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "threeWayMatchStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "threeWayNote" TEXT,
    "orderDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "actualReceiptDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "procurement_order_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "part_inventory_policies_partId_key" ON "part_inventory_policies"("partId");

-- CreateIndex
CREATE INDEX "part_inventory_policies_lotSizingMethod_idx" ON "part_inventory_policies"("lotSizingMethod");

-- CreateIndex
CREATE INDEX "part_inventory_policies_lastReviewedAt_idx" ON "part_inventory_policies"("lastReviewedAt");

-- CreateIndex
CREATE INDEX "cycle_count_entries_partId_countedAt_idx" ON "cycle_count_entries"("partId", "countedAt");

-- CreateIndex
CREATE INDEX "cycle_count_entries_warehouseId_countedAt_idx" ON "cycle_count_entries"("warehouseId", "countedAt");

-- CreateIndex
CREATE INDEX "cycle_count_entries_adjustmentDocId_idx" ON "cycle_count_entries"("adjustmentDocId");

-- CreateIndex
CREATE INDEX "cycle_count_entries_scrapDocId_idx" ON "cycle_count_entries"("scrapDocId");

-- CreateIndex
CREATE UNIQUE INDEX "conwip_line_configs_lineId_key" ON "conwip_line_configs"("lineId");

-- CreateIndex
CREATE UNIQUE INDEX "conwip_line_configs_lineName_key" ON "conwip_line_configs"("lineName");

-- CreateIndex
CREATE INDEX "conwip_line_configs_gateStatus_idx" ON "conwip_line_configs"("gateStatus");

-- CreateIndex
CREATE INDEX "sop_cycle_decisions_lockedAt_idx" ON "sop_cycle_decisions"("lockedAt");

-- CreateIndex
CREATE UNIQUE INDEX "die_changeover_rules_fromFamily_toFamily_key" ON "die_changeover_rules"("fromFamily", "toFamily");

-- CreateIndex
CREATE UNIQUE INDEX "procurement_order_records_poNumber_key" ON "procurement_order_records"("poNumber");

-- CreateIndex
CREATE INDEX "procurement_order_records_supplierCode_status_idx" ON "procurement_order_records"("supplierCode", "status");

-- CreateIndex
CREATE INDEX "procurement_order_records_partId_idx" ON "procurement_order_records"("partId");

-- CreateIndex
CREATE INDEX "procurement_order_records_orderDate_idx" ON "procurement_order_records"("orderDate");

-- AddForeignKey
ALTER TABLE "part_inventory_policies" ADD CONSTRAINT "part_inventory_policies_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cycle_count_entries" ADD CONSTRAINT "cycle_count_entries_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cycle_count_entries" ADD CONSTRAINT "cycle_count_entries_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cycle_count_entries" ADD CONSTRAINT "cycle_count_entries_adjustmentDocId_fkey" FOREIGN KEY ("adjustmentDocId") REFERENCES "inventory_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cycle_count_entries" ADD CONSTRAINT "cycle_count_entries_scrapDocId_fkey" FOREIGN KEY ("scrapDocId") REFERENCES "inventory_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procurement_order_records" ADD CONSTRAINT "procurement_order_records_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
