export type SupplierCategory =
  | 'STEEL_MILL_SAPCO'
  | 'FASTENERS'
  | 'SUBCONTRACT_SERVICE'
  | 'GENERAL';

export type SupplierStatus = 'ACTIVE' | 'SUSPENDED' | 'BLACKLISTED';

export type RfqStatus = 'DRAFT' | 'SENT' | 'EVALUATING' | 'AWARDED' | 'CANCELLED';

export type PurchaseOrderStatus =
  | 'DRAFT'
  | 'ISSUED'
  | 'PARTIALLY_RECEIVED'
  | 'RECEIVED'
  | 'CLOSED'
  | 'CANCELLED';

export type PurchaseOrderLineStatus =
  | 'OPEN'
  | 'PARTIALLY_RECEIVED'
  | 'RECEIVED'
  | 'CLOSED'
  | 'CANCELLED';

export type VendorInvoiceStatus =
  | 'DRAFT'
  | 'MATCHED'
  | 'DISCREPANCY'
  | 'APPROVED_FOR_PAYMENT'
  | 'PAID'
  | 'CANCELLED';

export type ThreeWayMatchStatus =
  | 'PENDING'
  | 'MATCHED'
  | 'QTY_VARIANCE'
  | 'PRICE_VARIANCE'
  | 'BOTH_VARIANCE'
  | 'OVERRIDDEN';

export interface SupplierDto {
  id: string;
  code: string;
  name: string;
  nationalOrEconomicId?: string | null;
  category: SupplierCategory;
  allowedGrades: string[];
  qualityScore: number;
  otifScore: number | null;
  avgActualLeadTimeDays: number | null;
  paymentTermsDays: number;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  status: SupplierStatus;
  notes?: string | null;
  catalogCount?: number;
  activePoCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierPartCatalogDto {
  id: string;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  partId: string;
  partNumber: string;
  partName: string;
  unitCode: string;
  vendorPartCode?: string | null;
  moq: string;
  moqNumber: number;
  contractLeadTimeDays: number;
  baseUnitPriceToman: number;
  currency: string;
  isPreferred: boolean;
  active: boolean;
  notes?: string | null;
  updatedAt: string;
}

export interface RfqVendorQuoteDto {
  id: string;
  rfqId: string;
  rfqLineId: string;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  quotedUnitPriceToman: number;
  quotedLeadTimeDays: number;
  minOrderQty?: number | null;
  paymentTermsDays?: number | null;
  validUntil?: string | null;
  validUntilJalali?: string | null;
  isWinner: boolean;
  notes?: string | null;
  quotedAt: string;
}

export interface RfqLineDto {
  id: string;
  lineNumber: number;
  requisitionLineId?: string | null;
  partId: string;
  partNumber: string;
  partName: string;
  unitId: string;
  unitCode: string;
  requestedQty: string;
  requestedQtyNumber: number;
  requiredDate: string;
  requiredDateJalali: string;
  notes?: string | null;
  quotes: RfqVendorQuoteDto[];
}

export interface RequestForQuotationDto {
  id: string;
  rfqNumber: string;
  title: string;
  status: RfqStatus;
  requisitionId?: string | null;
  prNumber?: string | null;
  issueDate: string;
  issueDateJalali: string;
  closingDate: string;
  closingDateJalali: string;
  awardedSupplierId?: string | null;
  awardedSupplierName?: string | null;
  awardedAt?: string | null;
  awardedByName?: string | null;
  awardNotes?: string | null;
  createdByName?: string | null;
  notes?: string | null;
  lines: RfqLineDto[];
  quotesCount: number;
  linkedPoNumbers: string[];
  createdAt: string;
}

export interface PurchaseOrderReceiptLinkDto {
  id: string;
  inventoryDocumentId: string;
  documentNumber: string;
  documentDate: string;
  documentDateJalali: string;
  creditedQty: string;
  creditedQtyNumber: number;
  creditedWeightKg?: string | null;
  receivedAt: string;
  receivedAtJalali: string;
  receivedOnTime: boolean;
  actualLeadTimeDays: number;
  isReversed: boolean;
}

export interface PurchaseOrderLineDto {
  id: string;
  lineNumber: number;
  requisitionLineId?: string | null;
  partId: string;
  partNumber: string;
  partName: string;
  unitId: string;
  unitCode: string;
  materialContractId?: string | null;
  contractNumber?: string | null;
  orderedQty: string;
  orderedQtyNumber: number;
  receivedQty: string;
  receivedQtyNumber: number;
  remainingQty: string;
  remainingQtyNumber: number;
  invoicedQty: string;
  invoicedQtyNumber: number;
  unitPriceToman: number;
  discountPercent: number;
  taxPercent: number;
  lineTotalToman: number;
  expectedDeliveryDate: string;
  expectedDeliveryDateJalali: string;
  actualLastReceiptAt?: string | null;
  actualLastReceiptJalali?: string | null;
  status: PurchaseOrderLineStatus;
  notes?: string | null;
  receiptLinks: PurchaseOrderReceiptLinkDto[];
  latestMatchStatus: ThreeWayMatchStatus;
}

export interface PurchaseOrderDto {
  id: string;
  poNumber: string;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  supplierNationalId?: string | null;
  supplierPhone?: string | null;
  supplierAddress?: string | null;
  requisitionId?: string | null;
  prNumber?: string | null;
  rfqId?: string | null;
  rfqNumber?: string | null;
  materialContractId?: string | null;
  contractNumber?: string | null;
  status: PurchaseOrderStatus;
  orderDate: string;
  orderDateJalali: string;
  expectedDeliveryDate: string;
  expectedDeliveryDateJalali: string;
  paymentTermsDays: number;
  currency: string;
  subtotalToman: number;
  discountTotalToman: number;
  taxTotalToman: number;
  grandTotalToman: number;
  deliveryAddress?: string | null;
  createdByName?: string | null;
  approvedByName?: string | null;
  notes?: string | null;
  lines: PurchaseOrderLineDto[];
  threeWaySummaryStatus: ThreeWayMatchStatus;
  paymentStatus: 'UNPAID' | 'SCHEDULED' | 'PAID';
  totalOrderedQty: number;
  totalReceivedQty: number;
  totalInvoicedQty: number;
  createdAt: string;
}

export interface ThreeWayMatchRecordDto {
  id: string;
  purchaseOrderLineId: string;
  poNumber: string;
  poLineNumber: number;
  partNumber: string;
  partName: string;
  inventoryDocumentId?: string | null;
  receiptDocNumber?: string | null;
  vendorInvoiceId: string;
  vendorInvoiceLineId: string;
  poOrderedQty: number;
  grnReceivedQty: number;
  invoicedQty: number;
  poUnitPriceToman: number;
  invoicedUnitPriceToman: number;
  qtyVariance: number;
  priceVariancePct: number;
  amountVarianceToman: number;
  status: ThreeWayMatchStatus;
  note?: string | null;
  matchedByName?: string | null;
  matchedAt: string;
  matchedAtJalali: string;
}

export interface VendorInvoiceLineDto {
  id: string;
  lineNumber: number;
  purchaseOrderLineId: string;
  poLineNumber?: number;
  partId: string;
  partNumber: string;
  partName: string;
  invoicedQty: string;
  invoicedQtyNumber: number;
  invoicedUnitPriceToman: number;
  discountPercent: number;
  taxPercent: number;
  lineTotalToman: number;
  notes?: string | null;
}

export interface VendorInvoiceDto {
  id: string;
  internalVoucherNumber: string;
  invoiceNumber: string;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  purchaseOrderId?: string | null;
  poNumber?: string | null;
  invoiceDate: string;
  invoiceDateJalali: string;
  dueDate: string;
  dueDateJalali: string;
  status: VendorInvoiceStatus;
  subtotalToman: number;
  taxTotalToman: number;
  grandTotalToman: number;
  paidAt?: string | null;
  paidAtJalali?: string | null;
  paymentRef?: string | null;
  createdByName?: string | null;
  notes?: string | null;
  lines: VendorInvoiceLineDto[];
  matches: ThreeWayMatchRecordDto[];
  createdAt: string;
}

export interface SupplierScorecardDto {
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  category: SupplierCategory;
  status: SupplierStatus;
  qualityScore: number;
  totalPos: number;
  deliveredPoLines: number;
  onTimePct: number | null;
  inFullPct: number | null;
  otifPct: number | null;
  promisedLeadTimeDays: number;
  actualLeadTimeDays: number | null;
  leadTimeDriftDays: number | null;
  linkedPartIds: string[];
  unpaidCommitmentsToman: number;
}

export interface ProcurementOverviewDto {
  kpis: {
    activeSuppliersCount: number;
    openPrsCount: number;
    openRfqsCount: number;
    openPosCount: number;
    pendingInvoicesCount: number;
    discrepancyMatchesCount: number;
    unpaidCommitmentsToman: number;
    avgSupplierOtifPct: number | null;
  };
  suppliers: SupplierDto[];
  catalogs: SupplierPartCatalogDto[];
  rfqs: RequestForQuotationDto[];
  purchaseOrders: PurchaseOrderDto[];
  vendorInvoices: VendorInvoiceDto[];
  scorecards: SupplierScorecardDto[];
  eligiblePrs: Array<{
    id: string;
    prNumber: string;
    status: string;
    createdAtJalali: string;
    lines: Array<{
      id: string;
      lineNumber: number;
      partId: string;
      partNumber: string;
      partName: string;
      unitId: string;
      unitCode: string;
      requestedQty: string;
      requestedQtyNumber: number;
      orderedQtyNumber: number;
      remainingToOrderNumber: number;
      receivedQtyNumber: number;
      requiredDate: string;
      requiredDateJalali: string;
      materialContractId?: string | null;
      contractNumber?: string | null;
      status: string;
    }>;
  }>;
}
