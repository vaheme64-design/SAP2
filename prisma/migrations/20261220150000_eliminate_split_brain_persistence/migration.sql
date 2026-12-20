-- Additive migration: Eliminate Split-Brain storage (shop-floor kiosk, factory ops, cutting programs, maintenance, and operational UI state)
-- Zero destructive changes to existing tables or constraints.

CREATE TABLE IF NOT EXISTS "first_article_inspections" (
    "id" TEXT NOT NULL,
    "faiNumber" TEXT NOT NULL,
    "manufacturingOrderId" TEXT,
    "moNumber" TEXT NOT NULL,
    "productionOperationId" TEXT,
    "partId" TEXT,
    "partNumber" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "stepNumber" INTEGER NOT NULL,
    "stepName" TEXT NOT NULL,
    "machineId" TEXT,
    "machineCode" TEXT,
    "machineName" TEXT,
    "dieId" TEXT,
    "dieCode" TEXT,
    "shiftCode" TEXT NOT NULL DEFAULT 'MORNING',
    "operatorName" TEXT NOT NULL,
    "inspectorName" TEXT NOT NULL,
    "sampleSize" INTEGER NOT NULL DEFAULT 3,
    "status" TEXT NOT NULL DEFAULT 'PASSED',
    "measurementsJson" JSONB NOT NULL DEFAULT '[]',
    "notes" TEXT,
    "inspectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "first_article_inspections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "first_article_inspections_faiNumber_key" ON "first_article_inspections"("faiNumber");
CREATE INDEX IF NOT EXISTS "first_article_inspections_moNumber_stepNumber_idx" ON "first_article_inspections"("moNumber", "stepNumber");
CREATE INDEX IF NOT EXISTS "first_article_inspections_inspectedAt_idx" ON "first_article_inspections"("inspectedAt");
CREATE INDEX IF NOT EXISTS "first_article_inspections_manufacturingOrderId_idx" ON "first_article_inspections"("manufacturingOrderId");

CREATE TABLE IF NOT EXISTS "machine_downtime_events" (
    "id" TEXT NOT NULL,
    "eventNumber" TEXT NOT NULL,
    "machineId" TEXT,
    "machineCode" TEXT NOT NULL,
    "machineName" TEXT NOT NULL,
    "manufacturingOrderId" TEXT,
    "moNumber" TEXT,
    "partNumber" TEXT,
    "stepNumber" INTEGER,
    "shiftCode" TEXT NOT NULL DEFAULT 'MORNING',
    "reasonCode" TEXT NOT NULL,
    "reasonLabel" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "operatorName" TEXT NOT NULL,
    "notes" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "machine_downtime_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "machine_downtime_events_eventNumber_key" ON "machine_downtime_events"("eventNumber");
CREATE INDEX IF NOT EXISTS "machine_downtime_events_machineCode_startedAt_idx" ON "machine_downtime_events"("machineCode", "startedAt");
CREATE INDEX IF NOT EXISTS "machine_downtime_events_machineId_startedAt_idx" ON "machine_downtime_events"("machineId", "startedAt");
CREATE INDEX IF NOT EXISTS "machine_downtime_events_shiftCode_startedAt_idx" ON "machine_downtime_events"("shiftCode", "startedAt");

CREATE TABLE IF NOT EXISTS "die_pm_service_logs" (
    "id" TEXT NOT NULL,
    "dieId" TEXT,
    "dieCode" TEXT NOT NULL,
    "dieName" TEXT NOT NULL,
    "serviceType" TEXT NOT NULL DEFAULT 'SHARPENING',
    "strokesAtService" INTEGER NOT NULL DEFAULT 0,
    "nextLimitStrokes" INTEGER NOT NULL DEFAULT 50000,
    "performedBy" TEXT NOT NULL,
    "notes" TEXT,
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "die_pm_service_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "die_pm_service_logs_dieCode_performedAt_idx" ON "die_pm_service_logs"("dieCode", "performedAt");
CREATE INDEX IF NOT EXISTS "die_pm_service_logs_dieId_idx" ON "die_pm_service_logs"("dieId");

CREATE TABLE IF NOT EXISTS "subcontract_orders" (
    "id" TEXT NOT NULL,
    "dispatchNumber" TEXT NOT NULL,
    "subcontractorName" TEXT NOT NULL,
    "subcontractorCode" TEXT,
    "serviceType" TEXT NOT NULL DEFAULT 'PLATING',
    "partId" TEXT,
    "partNumber" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "manufacturingOrderId" TEXT,
    "moNumber" TEXT,
    "stepNumber" INTEGER,
    "sentQty" DECIMAL(18,4) NOT NULL,
    "sentWeightKg" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "returnedGoodQty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "returnedReworkQty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "returnedScrapQty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "unitPriceToman" DECIMAL(18,2),
    "sentDate" TEXT NOT NULL,
    "expectedReturnDate" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "driverName" TEXT,
    "vehiclePlate" TEXT,
    "dispatchInventoryDocId" TEXT,
    "dispatchDocNumber" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "subcontract_orders_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "subcontract_orders_dispatchNumber_key" ON "subcontract_orders"("dispatchNumber");
CREATE INDEX IF NOT EXISTS "subcontract_orders_status_expectedReturnDate_idx" ON "subcontract_orders"("status", "expectedReturnDate");
CREATE INDEX IF NOT EXISTS "subcontract_orders_partId_idx" ON "subcontract_orders"("partId");
CREATE INDEX IF NOT EXISTS "subcontract_orders_dispatchInventoryDocId_idx" ON "subcontract_orders"("dispatchInventoryDocId");

CREATE TABLE IF NOT EXISTS "subcontract_return_receipts" (
    "id" TEXT NOT NULL,
    "subcontractOrderId" TEXT NOT NULL,
    "receiptNumber" TEXT NOT NULL,
    "receivedDate" TEXT NOT NULL,
    "goodQty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "reworkQty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "scrapQty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "receivedWeightKg" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "receiptInventoryDocId" TEXT,
    "receiptDocNumber" TEXT,
    "scrapInventoryDocId" TEXT,
    "scrapDocNumber" TEXT,
    "qcInspector" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "subcontract_return_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "subcontract_return_receipts_receiptNumber_key" ON "subcontract_return_receipts"("receiptNumber");
CREATE INDEX IF NOT EXISTS "subcontract_return_receipts_subcontractOrderId_idx" ON "subcontract_return_receipts"("subcontractOrderId");
CREATE INDEX IF NOT EXISTS "subcontract_return_receipts_receiptInventoryDocId_idx" ON "subcontract_return_receipts"("receiptInventoryDocId");

CREATE TABLE IF NOT EXISTS "usable_offcuts" (
    "id" TEXT NOT NULL,
    "offcutCode" TEXT NOT NULL,
    "sourceCoilPackNumber" TEXT,
    "sourceCuttingProgramNumber" TEXT,
    "materialGrade" TEXT NOT NULL,
    "thicknessMm" DECIMAL(10,3) NOT NULL,
    "widthMm" DECIMAL(10,2) NOT NULL,
    "lengthMm" DECIMAL(10,2) NOT NULL,
    "sheetCount" INTEGER NOT NULL DEFAULT 1,
    "weightKg" DECIMAL(18,4) NOT NULL,
    "warehouseCode" TEXT NOT NULL DEFAULT 'WH-OFFCUT',
    "rackLocation" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "suggestedPartNumbersJson" JSONB NOT NULL DEFAULT '[]',
    "reservedForMoNumber" TEXT,
    "consumedByMoNumber" TEXT,
    "consumedAt" TIMESTAMP(3),
    "inventoryDocId" TEXT,
    "inventoryDocNumber" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "usable_offcuts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "usable_offcuts_offcutCode_key" ON "usable_offcuts"("offcutCode");
CREATE INDEX IF NOT EXISTS "usable_offcuts_status_materialGrade_idx" ON "usable_offcuts"("status", "materialGrade");
CREATE INDEX IF NOT EXISTS "usable_offcuts_thicknessMm_widthMm_idx" ON "usable_offcuts"("thicknessMm", "widthMm");

CREATE TABLE IF NOT EXISTS "shift_handover_logs" (
    "id" TEXT NOT NULL,
    "logNumber" TEXT NOT NULL,
    "shiftDate" TEXT NOT NULL,
    "shiftCode" TEXT NOT NULL DEFAULT 'MORNING',
    "supervisorName" TEXT NOT NULL,
    "incomingSupervisorName" TEXT,
    "hallName" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "pendingIssuesJson" JSONB NOT NULL DEFAULT '[]',
    "machineNotes" TEXT,
    "dieNotes" TEXT,
    "safetyNotes" TEXT,
    "acknowledgedBy" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "shift_handover_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "shift_handover_logs_logNumber_key" ON "shift_handover_logs"("logNumber");
CREATE INDEX IF NOT EXISTS "shift_handover_logs_shiftDate_shiftCode_idx" ON "shift_handover_logs"("shiftDate", "shiftCode");

CREATE TABLE IF NOT EXISTS "cutting_programs" (
    "id" TEXT NOT NULL,
    "programNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "planDateJalali" TEXT NOT NULL,
    "shiftName" TEXT NOT NULL DEFAULT 'صبح',
    "operatorName" TEXT,
    "machineName" TEXT,
    "warehouseCode" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "cutting_programs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "cutting_programs_programNumber_key" ON "cutting_programs"("programNumber");
CREATE INDEX IF NOT EXISTS "cutting_programs_status_planDateJalali_idx" ON "cutting_programs"("status", "planDateJalali");

CREATE TABLE IF NOT EXISTS "cutting_program_rows" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "rowOrder" INTEGER NOT NULL DEFAULT 0,
    "carModel" TEXT,
    "partId" TEXT,
    "partNumber" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "plannedQty" DECIMAL(18,4) NOT NULL,
    "actualCutQty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "materialGrade" TEXT,
    "sheetThicknessMm" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "stripWidthMm" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "stripLengthMm" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "piecesPerStrip" INTEGER NOT NULL DEFAULT 1,
    "stripWeightKg" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "unitGrossWeightKg" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "requiredStrips" INTEGER NOT NULL DEFAULT 0,
    "requiredWeightKg" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "allocatedCoilPackNumber" TEXT,
    "allocatedCoilPartNumber" TEXT,
    "allocatedCoilWeightKg" DECIMAL(18,4),
    "allocatedLocationCode" TEXT,
    "moNumber" TEXT,
    "dueDateJalali" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "notes" TEXT,
    CONSTRAINT "cutting_program_rows_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "cutting_program_rows_programId_rowOrder_idx" ON "cutting_program_rows"("programId", "rowOrder");
CREATE INDEX IF NOT EXISTS "cutting_program_rows_partId_idx" ON "cutting_program_rows"("partId");

CREATE TABLE IF NOT EXISTS "part_cutting_specs" (
    "id" TEXT NOT NULL,
    "partId" TEXT,
    "partNumber" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "carModel" TEXT,
    "materialGrade" TEXT,
    "sheetThicknessMm" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "stripWidthMm" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "stripLengthMm" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "piecesPerStrip" INTEGER NOT NULL DEFAULT 1,
    "stripWeightKg" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "unitGrossWeightKg" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "scrapFactorPercent" DECIMAL(6,2) NOT NULL DEFAULT 5,
    "defaultCoilPartNumber" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "part_cutting_specs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "part_cutting_specs_partId_key" ON "part_cutting_specs"("partId");
CREATE UNIQUE INDEX IF NOT EXISTS "part_cutting_specs_partNumber_key" ON "part_cutting_specs"("partNumber");
CREATE INDEX IF NOT EXISTS "part_cutting_specs_partNumber_idx" ON "part_cutting_specs"("partNumber");

CREATE TABLE IF NOT EXISTS "maintenance_requests" (
    "id" TEXT NOT NULL,
    "requestNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "assetType" TEXT NOT NULL DEFAULT 'MACHINE',
    "machineId" TEXT,
    "dieId" TEXT,
    "assetCode" TEXT NOT NULL,
    "assetName" TEXT NOT NULL,
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reportedBy" TEXT NOT NULL,
    "assignedTechnician" TEXT,
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "downtimeMinutes" INTEGER NOT NULL DEFAULT 0,
    "failureCategory" TEXT NOT NULL,
    "rootCause" TEXT,
    "actionTaken" TEXT,
    "sparePartsUsedJson" JSONB NOT NULL DEFAULT '[]',
    "costToman" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "maintenance_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "maintenance_requests_requestNumber_key" ON "maintenance_requests"("requestNumber");
CREATE INDEX IF NOT EXISTS "maintenance_requests_status_priority_idx" ON "maintenance_requests"("status", "priority");
CREATE INDEX IF NOT EXISTS "maintenance_requests_assetCode_idx" ON "maintenance_requests"("assetCode");
CREATE INDEX IF NOT EXISTS "maintenance_requests_machineId_idx" ON "maintenance_requests"("machineId");
CREATE INDEX IF NOT EXISTS "maintenance_requests_dieId_idx" ON "maintenance_requests"("dieId");

CREATE TABLE IF NOT EXISTS "preventive_maintenance_plans" (
    "id" TEXT NOT NULL,
    "planCode" TEXT NOT NULL,
    "machineId" TEXT,
    "dieId" TEXT,
    "assetCode" TEXT NOT NULL,
    "assetName" TEXT NOT NULL,
    "assetType" TEXT NOT NULL DEFAULT 'MACHINE',
    "taskTitle" TEXT NOT NULL,
    "frequencyType" TEXT NOT NULL DEFAULT 'MONTHLY',
    "intervalValue" INTEGER NOT NULL DEFAULT 30,
    "lastPerformedAt" TIMESTAMP(3),
    "nextDueAt" TIMESTAMP(3),
    "nextDueJalali" TEXT,
    "responsibleTeam" TEXT NOT NULL,
    "checklistItemsJson" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'ON_TRACK',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "preventive_maintenance_plans_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "preventive_maintenance_plans_planCode_key" ON "preventive_maintenance_plans"("planCode");
CREATE INDEX IF NOT EXISTS "preventive_maintenance_plans_status_assetCode_idx" ON "preventive_maintenance_plans"("status", "assetCode");
CREATE INDEX IF NOT EXISTS "preventive_maintenance_plans_machineId_idx" ON "preventive_maintenance_plans"("machineId");
CREATE INDEX IF NOT EXISTS "preventive_maintenance_plans_dieId_idx" ON "preventive_maintenance_plans"("dieId");

CREATE TABLE IF NOT EXISTS "maintenance_spare_parts" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "currentStock" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "minStock" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "unit" TEXT NOT NULL DEFAULT 'عدد',
    "unitPriceToman" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "location" TEXT NOT NULL,
    "compatibleAssetsJson" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "maintenance_spare_parts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "maintenance_spare_parts_sku_key" ON "maintenance_spare_parts"("sku");
CREATE INDEX IF NOT EXISTS "maintenance_spare_parts_category_idx" ON "maintenance_spare_parts"("category");

CREATE TABLE IF NOT EXISTS "entity_revision_logs" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "revisionDate" TEXT NOT NULL,
    "changedBy" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "changesJson" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "entity_revision_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "entity_revision_logs_entityType_entityId_version_idx" ON "entity_revision_logs"("entityType", "entityId", "version");

CREATE TABLE IF NOT EXISTS "operation_schedule_overrides" (
    "id" TEXT NOT NULL,
    "moNumber" TEXT NOT NULL,
    "operationKey" TEXT NOT NULL,
    "overrideDay" TEXT NOT NULL,
    "overrideShift" TEXT NOT NULL,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "operation_schedule_overrides_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "operation_schedule_overrides_moNumber_operationKey_key" ON "operation_schedule_overrides"("moNumber", "operationKey");
CREATE INDEX IF NOT EXISTS "operation_schedule_overrides_moNumber_idx" ON "operation_schedule_overrides"("moNumber");

CREATE TABLE IF NOT EXISTS "product_structure_records" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "partId" TEXT,
    "partNumber" TEXT NOT NULL,
    "payloadJson" JSONB NOT NULL,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "product_structure_records_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "product_structure_records_code_key" ON "product_structure_records"("code");
CREATE INDEX IF NOT EXISTS "product_structure_records_partNumber_idx" ON "product_structure_records"("partNumber");
CREATE INDEX IF NOT EXISTS "product_structure_records_partId_idx" ON "product_structure_records"("partId");

-- Foreign Key Constraints (idempotent DO blocks)
DO $$ BEGIN
  ALTER TABLE "first_article_inspections" ADD CONSTRAINT "first_article_inspections_manufacturingOrderId_fkey" FOREIGN KEY ("manufacturingOrderId") REFERENCES "manufacturing_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "first_article_inspections" ADD CONSTRAINT "first_article_inspections_productionOperationId_fkey" FOREIGN KEY ("productionOperationId") REFERENCES "production_operations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "first_article_inspections" ADD CONSTRAINT "first_article_inspections_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "first_article_inspections" ADD CONSTRAINT "first_article_inspections_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "machines"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "first_article_inspections" ADD CONSTRAINT "first_article_inspections_dieId_fkey" FOREIGN KEY ("dieId") REFERENCES "dies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "machine_downtime_events" ADD CONSTRAINT "machine_downtime_events_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "machines"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "machine_downtime_events" ADD CONSTRAINT "machine_downtime_events_manufacturingOrderId_fkey" FOREIGN KEY ("manufacturingOrderId") REFERENCES "manufacturing_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "die_pm_service_logs" ADD CONSTRAINT "die_pm_service_logs_dieId_fkey" FOREIGN KEY ("dieId") REFERENCES "dies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "subcontract_orders" ADD CONSTRAINT "subcontract_orders_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "subcontract_orders" ADD CONSTRAINT "subcontract_orders_manufacturingOrderId_fkey" FOREIGN KEY ("manufacturingOrderId") REFERENCES "manufacturing_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "subcontract_orders" ADD CONSTRAINT "subcontract_orders_dispatchInventoryDocId_fkey" FOREIGN KEY ("dispatchInventoryDocId") REFERENCES "inventory_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "subcontract_return_receipts" ADD CONSTRAINT "subcontract_return_receipts_subcontractOrderId_fkey" FOREIGN KEY ("subcontractOrderId") REFERENCES "subcontract_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "subcontract_return_receipts" ADD CONSTRAINT "subcontract_return_receipts_receiptInventoryDocId_fkey" FOREIGN KEY ("receiptInventoryDocId") REFERENCES "inventory_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "subcontract_return_receipts" ADD CONSTRAINT "subcontract_return_receipts_scrapInventoryDocId_fkey" FOREIGN KEY ("scrapInventoryDocId") REFERENCES "inventory_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "usable_offcuts" ADD CONSTRAINT "usable_offcuts_inventoryDocId_fkey" FOREIGN KEY ("inventoryDocId") REFERENCES "inventory_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "cutting_program_rows" ADD CONSTRAINT "cutting_program_rows_programId_fkey" FOREIGN KEY ("programId") REFERENCES "cutting_programs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "cutting_program_rows" ADD CONSTRAINT "cutting_program_rows_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "part_cutting_specs" ADD CONSTRAINT "part_cutting_specs_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "machines"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_dieId_fkey" FOREIGN KEY ("dieId") REFERENCES "dies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "preventive_maintenance_plans" ADD CONSTRAINT "preventive_maintenance_plans_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "machines"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "preventive_maintenance_plans" ADD CONSTRAINT "preventive_maintenance_plans_dieId_fkey" FOREIGN KEY ("dieId") REFERENCES "dies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "product_structure_records" ADD CONSTRAINT "product_structure_records_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
