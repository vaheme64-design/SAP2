-- SAP MM Purchasing Module (Additive Migration Only — Zero Table Drops)
-- Preserves all existing constraints including stock_balances NULLS NOT DISTINCT.

ALTER TYPE "DocReferenceType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER';

DO $$ BEGIN
  CREATE TYPE "SupplierCategory" AS ENUM ('STEEL_MILL_SAPCO', 'FASTENERS', 'SUBCONTRACT_SERVICE', 'GENERAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "SupplierStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'BLACKLISTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "RfqStatus" AS ENUM ('DRAFT', 'SENT', 'EVALUATING', 'AWARDED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "PurchaseOrderStatus" AS ENUM ('DRAFT', 'ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "PurchaseOrderLineStatus" AS ENUM ('OPEN', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "VendorInvoiceStatus" AS ENUM ('DRAFT', 'MATCHED', 'DISCREPANCY', 'APPROVED_FOR_PAYMENT', 'PAID', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ThreeWayMatchStatus" AS ENUM ('PENDING', 'MATCHED', 'QTY_VARIANCE', 'PRICE_VARIANCE', 'BOTH_VARIANCE', 'OVERRIDDEN');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 1. Suppliers
CREATE TABLE IF NOT EXISTS "suppliers" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "nationalOrEconomicId" TEXT,
  "category" "SupplierCategory" NOT NULL DEFAULT 'GENERAL',
  "allowedGrades" JSONB NOT NULL DEFAULT '[]',
  "qualityScore" DECIMAL(6,2) NOT NULL DEFAULT 100,
  "otifScore" DECIMAL(6,2),
  "avgActualLeadTimeDays" DECIMAL(8,2),
  "paymentTermsDays" INTEGER NOT NULL DEFAULT 30,
  "contactPerson" TEXT,
  "phone" TEXT,
  "email" TEXT,
  "address" TEXT,
  "status" "SupplierStatus" NOT NULL DEFAULT 'ACTIVE',
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "suppliers_code_key" ON "suppliers"("code");
CREATE INDEX IF NOT EXISTS "suppliers_category_status_idx" ON "suppliers"("category", "status");
CREATE INDEX IF NOT EXISTS "suppliers_status_name_idx" ON "suppliers"("status", "name");

-- 2. Supplier Part Catalog (AVL)
CREATE TABLE IF NOT EXISTS "supplier_part_catalogs" (
  "id" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "partId" TEXT NOT NULL,
  "vendorPartCode" TEXT,
  "moq" DECIMAL(18,6) NOT NULL DEFAULT 1,
  "contractLeadTimeDays" INTEGER NOT NULL DEFAULT 7,
  "baseUnitPriceToman" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'TOMAN',
  "isPreferred" BOOLEAN NOT NULL DEFAULT false,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_part_catalogs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "supplier_part_catalogs_supplierId_partId_key" ON "supplier_part_catalogs"("supplierId", "partId");
CREATE INDEX IF NOT EXISTS "supplier_part_catalogs_partId_active_idx" ON "supplier_part_catalogs"("partId", "active");
CREATE INDEX IF NOT EXISTS "supplier_part_catalogs_supplierId_active_idx" ON "supplier_part_catalogs"("supplierId", "active");

-- 3. Request For Quotations (RFQ)
CREATE TABLE IF NOT EXISTS "request_for_quotations" (
  "id" TEXT NOT NULL,
  "rfqNumber" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "status" "RfqStatus" NOT NULL DEFAULT 'DRAFT',
  "requisitionId" TEXT,
  "issueDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closingDate" TIMESTAMP(3) NOT NULL,
  "awardedSupplierId" TEXT,
  "awardedAt" TIMESTAMP(3),
  "awardedByName" TEXT,
  "awardNotes" TEXT,
  "createdByName" TEXT,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "request_for_quotations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "request_for_quotations_rfqNumber_key" ON "request_for_quotations"("rfqNumber");
CREATE INDEX IF NOT EXISTS "request_for_quotations_status_closingDate_idx" ON "request_for_quotations"("status", "closingDate");
CREATE INDEX IF NOT EXISTS "request_for_quotations_requisitionId_idx" ON "request_for_quotations"("requisitionId");
CREATE INDEX IF NOT EXISTS "request_for_quotations_awardedSupplierId_idx" ON "request_for_quotations"("awardedSupplierId");

-- 4. RFQ Lines
CREATE TABLE IF NOT EXISTS "rfq_lines" (
  "id" TEXT NOT NULL,
  "rfqId" TEXT NOT NULL,
  "lineNumber" INTEGER NOT NULL,
  "requisitionLineId" TEXT,
  "partId" TEXT NOT NULL,
  "unitId" TEXT NOT NULL,
  "requestedQty" DECIMAL(18,6) NOT NULL,
  "requiredDate" TIMESTAMP(3) NOT NULL,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rfq_lines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rfq_lines_rfqId_lineNumber_key" ON "rfq_lines"("rfqId", "lineNumber");
CREATE INDEX IF NOT EXISTS "rfq_lines_partId_idx" ON "rfq_lines"("partId");
CREATE INDEX IF NOT EXISTS "rfq_lines_requisitionLineId_idx" ON "rfq_lines"("requisitionLineId");

-- 5. RFQ Vendor Quotes
CREATE TABLE IF NOT EXISTS "rfq_vendor_quotes" (
  "id" TEXT NOT NULL,
  "rfqId" TEXT NOT NULL,
  "rfqLineId" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "quotedUnitPriceToman" DECIMAL(18,2) NOT NULL,
  "quotedLeadTimeDays" INTEGER NOT NULL DEFAULT 7,
  "minOrderQty" DECIMAL(18,6),
  "paymentTermsDays" INTEGER,
  "validUntil" TIMESTAMP(3),
  "isWinner" BOOLEAN NOT NULL DEFAULT false,
  "notes" TEXT,
  "quotedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rfq_vendor_quotes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rfq_vendor_quotes_rfqLineId_supplierId_key" ON "rfq_vendor_quotes"("rfqLineId", "supplierId");
CREATE INDEX IF NOT EXISTS "rfq_vendor_quotes_rfqId_supplierId_idx" ON "rfq_vendor_quotes"("rfqId", "supplierId");
CREATE INDEX IF NOT EXISTS "rfq_vendor_quotes_supplierId_idx" ON "rfq_vendor_quotes"("supplierId");

-- 6. Purchase Orders
CREATE TABLE IF NOT EXISTS "purchase_orders" (
  "id" TEXT NOT NULL,
  "poNumber" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "requisitionId" TEXT,
  "rfqId" TEXT,
  "materialContractId" TEXT,
  "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'ISSUED',
  "orderDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expectedDeliveryDate" TIMESTAMP(3) NOT NULL,
  "paymentTermsDays" INTEGER NOT NULL DEFAULT 30,
  "currency" TEXT NOT NULL DEFAULT 'TOMAN',
  "subtotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "discountTotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "taxTotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "grandTotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "deliveryAddress" TEXT,
  "createdByUserId" TEXT,
  "createdByName" TEXT,
  "approvedByName" TEXT,
  "approvedAt" TIMESTAMP(3),
  "notes" TEXT,
  "idempotencyKey" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_poNumber_key" ON "purchase_orders"("poNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_idempotencyKey_key" ON "purchase_orders"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "purchase_orders_supplierId_status_idx" ON "purchase_orders"("supplierId", "status");
CREATE INDEX IF NOT EXISTS "purchase_orders_requisitionId_idx" ON "purchase_orders"("requisitionId");
CREATE INDEX IF NOT EXISTS "purchase_orders_rfqId_idx" ON "purchase_orders"("rfqId");
CREATE INDEX IF NOT EXISTS "purchase_orders_materialContractId_idx" ON "purchase_orders"("materialContractId");
CREATE INDEX IF NOT EXISTS "purchase_orders_status_expectedDeliveryDate_idx" ON "purchase_orders"("status", "expectedDeliveryDate");

-- 7. Purchase Order Lines
CREATE TABLE IF NOT EXISTS "purchase_order_lines" (
  "id" TEXT NOT NULL,
  "purchaseOrderId" TEXT NOT NULL,
  "lineNumber" INTEGER NOT NULL,
  "requisitionLineId" TEXT,
  "partId" TEXT NOT NULL,
  "unitId" TEXT NOT NULL,
  "materialContractId" TEXT,
  "orderedQty" DECIMAL(18,6) NOT NULL,
  "receivedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "invoicedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "unitPriceToman" DECIMAL(18,2) NOT NULL,
  "discountPercent" DECIMAL(6,2) NOT NULL DEFAULT 0,
  "taxPercent" DECIMAL(6,2) NOT NULL DEFAULT 10,
  "lineTotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "expectedDeliveryDate" TIMESTAMP(3) NOT NULL,
  "actualLastReceiptAt" TIMESTAMP(3),
  "status" "PurchaseOrderLineStatus" NOT NULL DEFAULT 'OPEN',
  "notes" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_lines_purchaseOrderId_lineNumber_key" ON "purchase_order_lines"("purchaseOrderId", "lineNumber");
CREATE INDEX IF NOT EXISTS "purchase_order_lines_partId_status_idx" ON "purchase_order_lines"("partId", "status");
CREATE INDEX IF NOT EXISTS "purchase_order_lines_requisitionLineId_idx" ON "purchase_order_lines"("requisitionLineId");
CREATE INDEX IF NOT EXISTS "purchase_order_lines_materialContractId_idx" ON "purchase_order_lines"("materialContractId");
CREATE INDEX IF NOT EXISTS "purchase_order_lines_expectedDeliveryDate_idx" ON "purchase_order_lines"("expectedDeliveryDate");

-- 8. Purchase Order Receipt Links (atomic bridge to InventoryDocument RECEIPT)
CREATE TABLE IF NOT EXISTS "purchase_order_receipt_links" (
  "id" TEXT NOT NULL,
  "purchaseOrderId" TEXT NOT NULL,
  "purchaseOrderLineId" TEXT NOT NULL,
  "inventoryDocumentId" TEXT NOT NULL,
  "inventoryDocumentLineId" TEXT NOT NULL,
  "creditedQty" DECIMAL(18,6) NOT NULL,
  "creditedWeightKg" DECIMAL(18,6),
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "receivedOnTime" BOOLEAN NOT NULL DEFAULT true,
  "actualLeadTimeDays" DECIMAL(10,2) NOT NULL DEFAULT 1,
  "isReversed" BOOLEAN NOT NULL DEFAULT false,
  "reversedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "purchase_order_receipt_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_receipt_links_inventoryDocumentLineId_key" ON "purchase_order_receipt_links"("inventoryDocumentLineId");
CREATE INDEX IF NOT EXISTS "purchase_order_receipt_links_purchaseOrderId_isReversed_idx" ON "purchase_order_receipt_links"("purchaseOrderId", "isReversed");
CREATE INDEX IF NOT EXISTS "purchase_order_receipt_links_purchaseOrderLineId_isReversed_idx" ON "purchase_order_receipt_links"("purchaseOrderLineId", "isReversed");
CREATE INDEX IF NOT EXISTS "purchase_order_receipt_links_inventoryDocumentId_idx" ON "purchase_order_receipt_links"("inventoryDocumentId");

-- 9. Vendor Invoices
CREATE TABLE IF NOT EXISTS "vendor_invoices" (
  "id" TEXT NOT NULL,
  "internalVoucherNumber" TEXT NOT NULL,
  "invoiceNumber" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "purchaseOrderId" TEXT,
  "invoiceDate" TIMESTAMP(3) NOT NULL,
  "dueDate" TIMESTAMP(3) NOT NULL,
  "status" "VendorInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  "subtotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "taxTotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "grandTotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "paidAt" TIMESTAMP(3),
  "paymentRef" TEXT,
  "createdByName" TEXT,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "vendor_invoices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "vendor_invoices_internalVoucherNumber_key" ON "vendor_invoices"("internalVoucherNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "vendor_invoices_supplierId_invoiceNumber_key" ON "vendor_invoices"("supplierId", "invoiceNumber");
CREATE INDEX IF NOT EXISTS "vendor_invoices_purchaseOrderId_status_idx" ON "vendor_invoices"("purchaseOrderId", "status");
CREATE INDEX IF NOT EXISTS "vendor_invoices_status_dueDate_idx" ON "vendor_invoices"("status", "dueDate");

-- 10. Vendor Invoice Lines
CREATE TABLE IF NOT EXISTS "vendor_invoice_lines" (
  "id" TEXT NOT NULL,
  "vendorInvoiceId" TEXT NOT NULL,
  "lineNumber" INTEGER NOT NULL,
  "purchaseOrderLineId" TEXT NOT NULL,
  "partId" TEXT NOT NULL,
  "invoicedQty" DECIMAL(18,6) NOT NULL,
  "invoicedUnitPriceToman" DECIMAL(18,2) NOT NULL,
  "discountPercent" DECIMAL(6,2) NOT NULL DEFAULT 0,
  "taxPercent" DECIMAL(6,2) NOT NULL DEFAULT 10,
  "lineTotalToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "vendor_invoice_lines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "vendor_invoice_lines_vendorInvoiceId_lineNumber_key" ON "vendor_invoice_lines"("vendorInvoiceId", "lineNumber");
CREATE INDEX IF NOT EXISTS "vendor_invoice_lines_purchaseOrderLineId_idx" ON "vendor_invoice_lines"("purchaseOrderLineId");
CREATE INDEX IF NOT EXISTS "vendor_invoice_lines_partId_idx" ON "vendor_invoice_lines"("partId");

-- 11. Three-Way Match Records
CREATE TABLE IF NOT EXISTS "three_way_match_records" (
  "id" TEXT NOT NULL,
  "purchaseOrderLineId" TEXT NOT NULL,
  "inventoryDocumentId" TEXT,
  "vendorInvoiceId" TEXT NOT NULL,
  "vendorInvoiceLineId" TEXT NOT NULL,
  "poOrderedQty" DECIMAL(18,6) NOT NULL,
  "grnReceivedQty" DECIMAL(18,6) NOT NULL,
  "invoicedQty" DECIMAL(18,6) NOT NULL,
  "poUnitPriceToman" DECIMAL(18,2) NOT NULL,
  "invoicedUnitPriceToman" DECIMAL(18,2) NOT NULL,
  "qtyVariance" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "priceVariancePct" DECIMAL(8,4) NOT NULL DEFAULT 0,
  "amountVarianceToman" DECIMAL(20,2) NOT NULL DEFAULT 0,
  "status" "ThreeWayMatchStatus" NOT NULL DEFAULT 'PENDING',
  "note" TEXT,
  "matchedByName" TEXT,
  "matchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "three_way_match_records_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "three_way_match_records_purchaseOrderLineId_idx" ON "three_way_match_records"("purchaseOrderLineId");
CREATE INDEX IF NOT EXISTS "three_way_match_records_inventoryDocumentId_idx" ON "three_way_match_records"("inventoryDocumentId");
CREATE INDEX IF NOT EXISTS "three_way_match_records_vendorInvoiceId_status_idx" ON "three_way_match_records"("vendorInvoiceId", "status");
CREATE INDEX IF NOT EXISTS "three_way_match_records_vendorInvoiceLineId_idx" ON "three_way_match_records"("vendorInvoiceLineId");

-- Foreign Key Constraints (idempotent guards)
DO $$ BEGIN ALTER TABLE "supplier_part_catalogs" ADD CONSTRAINT "supplier_part_catalogs_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "supplier_part_catalogs" ADD CONSTRAINT "supplier_part_catalogs_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "request_for_quotations" ADD CONSTRAINT "request_for_quotations_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "purchase_requisitions"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "request_for_quotations" ADD CONSTRAINT "request_for_quotations_awardedSupplierId_fkey" FOREIGN KEY ("awardedSupplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "rfq_lines" ADD CONSTRAINT "rfq_lines_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "request_for_quotations"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "rfq_lines" ADD CONSTRAINT "rfq_lines_requisitionLineId_fkey" FOREIGN KEY ("requisitionLineId") REFERENCES "purchase_requisition_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "rfq_lines" ADD CONSTRAINT "rfq_lines_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "rfq_lines" ADD CONSTRAINT "rfq_lines_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units_of_measure"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "rfq_vendor_quotes" ADD CONSTRAINT "rfq_vendor_quotes_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "request_for_quotations"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "rfq_vendor_quotes" ADD CONSTRAINT "rfq_vendor_quotes_rfqLineId_fkey" FOREIGN KEY ("rfqLineId") REFERENCES "rfq_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "rfq_vendor_quotes" ADD CONSTRAINT "rfq_vendor_quotes_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "purchase_requisitions"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "request_for_quotations"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_materialContractId_fkey" FOREIGN KEY ("materialContractId") REFERENCES "material_contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_requisitionLineId_fkey" FOREIGN KEY ("requisitionLineId") REFERENCES "purchase_requisition_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units_of_measure"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_materialContractId_fkey" FOREIGN KEY ("materialContractId") REFERENCES "material_contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "purchase_order_receipt_links" ADD CONSTRAINT "purchase_order_receipt_links_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_order_receipt_links" ADD CONSTRAINT "purchase_order_receipt_links_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "purchase_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_order_receipt_links" ADD CONSTRAINT "purchase_order_receipt_links_inventoryDocumentId_fkey" FOREIGN KEY ("inventoryDocumentId") REFERENCES "inventory_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "purchase_order_receipt_links" ADD CONSTRAINT "purchase_order_receipt_links_inventoryDocumentLineId_fkey" FOREIGN KEY ("inventoryDocumentLineId") REFERENCES "inventory_document_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "vendor_invoices" ADD CONSTRAINT "vendor_invoices_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "vendor_invoices" ADD CONSTRAINT "vendor_invoices_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "vendor_invoice_lines" ADD CONSTRAINT "vendor_invoice_lines_vendorInvoiceId_fkey" FOREIGN KEY ("vendorInvoiceId") REFERENCES "vendor_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "vendor_invoice_lines" ADD CONSTRAINT "vendor_invoice_lines_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "purchase_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "vendor_invoice_lines" ADD CONSTRAINT "vendor_invoice_lines_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "three_way_match_records" ADD CONSTRAINT "three_way_match_records_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "purchase_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "three_way_match_records" ADD CONSTRAINT "three_way_match_records_inventoryDocumentId_fkey" FOREIGN KEY ("inventoryDocumentId") REFERENCES "inventory_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "three_way_match_records" ADD CONSTRAINT "three_way_match_records_vendorInvoiceId_fkey" FOREIGN KEY ("vendorInvoiceId") REFERENCES "vendor_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "three_way_match_records" ADD CONSTRAINT "three_way_match_records_vendorInvoiceLineId_fkey" FOREIGN KEY ("vendorInvoiceLineId") REFERENCES "vendor_invoice_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
