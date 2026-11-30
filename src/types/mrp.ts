/**
 * KPIMS - Phase 8 & 9: Material Requirements Planning (MRP) and Forecasting Types
 * تعاریف تایپ‌های موتور پیش‌بینی نیازمندی مواد، موازنه کلاف و بررسی پیش از حواله
 */

export interface MrpMaterialDemandSource {
  partId: string;
  partCode: string;
  partName: string;
  requiredQuantity: number;
  weightKg: number;
}

export interface MrpContractCoverage {
  contractNumber: string;
  supplierName: string;
  allocatedQuotaKg: number;
  remainingKg: number;
  expectedDeliveryDate: string;
}

export interface MrpMatchingCoilInfo {
  coilId: string;
  coilNumber: string;
  materialCode: string;
  materialGrade: string;
  thicknessMm: number;
  remainingWeightKg: number;
  ownership: 'SAPCO_CONSIGNMENT' | 'FACTORY_OWNED';
  warehouseLocation: string;
  status: 'FULL' | 'PARTIAL' | 'CONSUMED' | 'BLOCKED';
}

export type MrpPrHorizonBucket = 'OVERDUE' | 'IN_HORIZON' | 'BEYOND_HORIZON' | 'UNDATED';

export type PrEffectiveQualityStatus =
  | 'NONE'
  | 'AVAILABLE'
  | 'QUARANTINE'
  | 'QUALITY_BLOCKED'
  | 'REJECTED'
  | 'SCRAP'
  | 'RETURNED'
  | 'REVERSED'
  | 'MIXED';

export interface PrReceiptLinkEffectiveBreakdown {
  creditedQty: string;
  creditedQtyNumber: number;
  acceptedQty: string;
  acceptedQtyNumber: number;
  quarantinedQty: string;
  quarantinedQtyNumber: number;
  rejectedQty: string;
  rejectedQtyNumber: number;
  scrapQty: string;
  scrapQtyNumber: number;
  returnedQty: string;
  returnedQtyNumber: number;
  reversedQty: string;
  reversedQtyNumber: number;
  effectiveQualityStatus: PrEffectiveQualityStatus;
}

export interface PrLineReceiptBreakdown {
  requestedQty: string;
  requestedQtyNumber: number;
  activeReceivedQty: string;
  activeReceivedQtyNumber: number;
  acceptedQty: string;
  acceptedQtyNumber: number;
  quarantinedQty: string;
  quarantinedQtyNumber: number;
  rejectedQty: string;
  rejectedQtyNumber: number;
  scrapQty: string;
  scrapQtyNumber: number;
  reversedOrReturnedQty: string;
  reversedOrReturnedQtyNumber: number;
  effectiveFulfilledQty: string;
  effectiveFulfilledQtyNumber: number;
  remainingSupplyNeedQty: string;
  remainingSupplyNeedQtyNumber: number;
  effectiveQualityStatus: PrEffectiveQualityStatus;
}

export interface MrpPrCoverage {
  prNumber: string;
  requisitionId: string;
  lineId: string;
  lineNumber: number;
  requisitionStatus: PurchaseRequisitionStatus;
  lineStatus: PurchaseRequisitionLineStatus;
  supplySource: PrSupplySource;
  materialContractId: string | null;
  materialContractNumber?: string | null;
  unitCode: string;
  requestedQty: number;
  activeReceivedQty?: number;
  acceptedQty?: number;
  receivedQty: number;
  quarantinedQty: number;
  rejectedQty?: number;
  scrapQty?: number;
  reversedOrReturnedQty?: number;
  remainingSupplyNeedQty?: number;
  effectiveQualityStatus?: PrEffectiveQualityStatus;
  eligibleQty: number;
  requiredDate: string | null;
  horizonBucket: MrpPrHorizonBucket;
  isIncludedInPlannedSupply: boolean;
  contractMatchStatus?: 'MATCHED' | 'PARTIALLY_MATCHED' | 'UNMATCHED' | 'NOT_APPLICABLE';
  matchedContractNumbers?: string[];
  matchedSapcoQty?: number;
  unmatchedSapcoQty?: number;
  contractMatchReason?: string;
}

export interface MrpPurchaseRequisitionReceiptLinkSnapshot {
  id: string;
  inventoryDocumentId: string;
  inventoryDocumentNumber?: string;
  documentStatus?: string;
  postingStatus?: string;
  documentIsReversed?: boolean;
  inventoryDocumentLineId: string;
  lineQuantity?: string;
  lineWeightKg?: string | null;
  lineQualityStatus?: string;
  physicalCoilId?: string | null;
  materialLotId?: string | null;
  creditedQty: string;
  creditedWeightKg: string | null;
  isReversed: boolean;
  effectiveAcceptedQty?: string;
  effectiveQuarantinedQty?: string;
  effectiveRejectedQty?: string;
  effectiveScrapQty?: string;
  effectiveReturnedQty?: string;
  effectiveQualityStatus?: PrEffectiveQualityStatus;
}

export interface MrpPurchaseRequisitionLineSnapshot {
  id: string;
  requisitionId: string;
  prNumber: string;
  requisitionStatus: PurchaseRequisitionStatus;
  lineNumber: number;
  lineStatus: PurchaseRequisitionLineStatus;
  partId: string;
  partCode: string;
  partName: string;
  materialGrade?: string | null;
  thicknessMm?: number | null;
  widthMm?: number | null;
  unitId: string;
  unitCode: string;
  requestedQty: string;
  requestedWeightKg: string | null;
  receivedQty: string;
  receivedWeightKg: string | null;
  effectiveBreakdown?: PrLineReceiptBreakdown;
  requiredDate: string | null;
  supplySource: PrSupplySource;
  materialContractId: string | null;
  materialContractNumber?: string | null;
  materialContractStatus?: string | null;
  receiptLinks: MrpPurchaseRequisitionReceiptLinkSnapshot[];
}

export type MrpMaterialSeverity = 'OK' | 'SHORTAGE_COVERED_BY_CONTRACT' | 'HARD_SHORTAGE';

export interface MrpMaterialRow {
  materialId: string;
  materialCode: string;
  materialName: string;
  materialGrade: string;
  thicknessMm: number;
  widthMm: number;
  unitCode: string;
  
  // Demand breakdown
  requiredQuantity: number;
  requiredWeightKg: number;

  // On-hand stock breakdown (transparent accounting — strictly independent from PRs)
  onHandOwned: number;
  onHandConsignment: number;
  onHandQuarantined: number; // Excluded from supply
  reservedActive: number;
  netAvailable: number; // (owned + consignment) - reserved

  // Supply pipeline: Planned Purchase Requisitions & SAPCO Contracts
  openContractQuantity: number;
  shortageBeforePr?: number;
  openPrQuantity?: number;
  plannedPrQuantity?: number;
  plannedMarketPrQuantity?: number;
  plannedSapcoPrQuantity?: number;
  matchedSapcoPrQuantity?: number;
  unmatchedSapcoPrQuantity?: number;
  overduePrQuantity?: number;
  inHorizonFuturePrQuantity?: number;
  beyondHorizonPrQuantity?: number;
  undatedPrQuantity?: number;
  quarantinedPrQuantity?: number;
  rejectedPrQuantity?: number;
  scrapPrQuantity?: number;
  returnedPrQuantity?: number;
  coveredByPr?: number;
  shortageQuantity: number;
  coveredByContract: number;
  hardShortageQuantity: number;

  severity: MrpMaterialSeverity;
  demandedByParts: MrpMaterialDemandSource[];
  contractInfo: MrpContractCoverage[];
  prInfo?: MrpPrCoverage[];
  matchingCoils: MrpMatchingCoilInfo[];
}

export interface MrpPartRow {
  partId: string;
  partCode: string;
  partName: string;
  carModel?: string;
  isVIP?: boolean;
  grossDemand: number;
  overdueDemand?: number;
  futureDemand?: number;
  beyondHorizonDemand?: number;
  undatedDemand?: number;
  totalOpenDemand?: number;
  coveredByFgStock: number;
  coveredByFgReservations: number;
  coveredByWip: number;
  completedAwaitingReceipt?: number;
  reconciledFgReceiptsQty?: number;
  quarantinedFgReceiptsQty?: number;
  unlinkedFgReceiptsQty?: number;
  reversedFgReceiptsBlockedQty?: number;
  coveredByActiveMos: number;
  netRequirement: number;
  hasBom: boolean;
  hasRouting: boolean;
  missingInfo: string[];
}

export interface MrpRunSummary {
  materialsConsidered: number;
  ok: number;
  contractCovered: number;
  hardShortages: number;
  totalGrossWeightKg: number;
  totalShortageWeightKg: number;
  totalFinishedGoodsDemandPieces: number;
  totalUndatedDemandPieces?: number;
  totalOpenDemandPieces?: number;
  totalNetProductionPieces: number;
  totalPlannedPrMaterialsCount?: number;
  totalOverduePrLinesCount?: number;
  totalOpenPrLinesCount?: number;
  totalBeyondHorizonPrLinesCount?: number;
  totalQuarantinedPrLinesCount?: number;
  totalUnmatchedSapcoPrLinesCount?: number;
  totalUnmatchedSapcoPrQuantity?: number;
}

export interface MrpRunResult {
  ranAt: string;
  ranAtFa: string;
  scope: {
    orderLinesCount: number;
    partsCount: number;
    withNetRequirementCount: number;
    overdueOrderLinesCount?: number;
    futureOrderLinesCount?: number;
    beyondHorizonOrderLinesCount?: number;
    undatedOrderLinesCount?: number;
    horizonDays?: number;
    todayDate?: string;
    horizonCutoffDate?: string;
    businessTimezone?: string;
    dataSource?: 'POSTGRESQL' | 'IN_MEMORY_FALLBACK';
  };
  parts: MrpPartRow[];
  materials: MrpMaterialRow[];
  summary: MrpRunSummary;
  notes: string[];
}

// Pre-Issue Check Types (بررسی پیش از حواله دستور کار به پای پرس)
export interface MoMaterialCheckLine {
  materialId: string;
  materialCode: string;
  materialName: string;
  materialGrade?: string;
  thicknessMm?: number;
  unitCode: string;
  requiredQuantity: number;
  requiredWeightKg?: number;
  alreadyIssuedQuantity: number;
  remainingRequired: number;
  onHandApproved: number;
  reservedForThisMo: number;
  reservedForOthers: number;
  availableForThisMo: number;
  shortageQuantity: number;
  status: 'NOT_REQUIRED' | 'READY' | 'SHORTAGE';
  notes: string[];
}

export interface MoMaterialCheckResult {
  moId: string;
  moNumber: string;
  moStatus: string;
  partId: string;
  partCode: string;
  partName: string;
  targetQuantity: number;
  lines: MoMaterialCheckLine[];
  readyToIssue: boolean;
  notes: string[];
}

// Demand Horizon & What-If Simulation
export interface MrpSimulationParams {
  demandGrowthPercent: number; // e.g. 0, 15, 30, 50%
  horizonDays: number;         // 7, 14, 30, 60, 90
  includeWip: boolean;
  includeConsignmentStock: boolean;
}

// =========================================================================
// WP-MRP-2B: PostgreSQL-Persisted MRP Purchase Requisition (PR) Types
// =========================================================================

export type PurchaseRequisitionStatus =
  | 'OPEN'
  | 'APPROVED'
  | 'ORDERED'
  | 'PARTIALLY_RECEIVED'
  | 'CLOSED'
  | 'CANCELLED';

export type PurchaseRequisitionLineStatus =
  | 'OPEN'
  | 'APPROVED'
  | 'ORDERED'
  | 'PARTIALLY_RECEIVED'
  | 'CLOSED'
  | 'CANCELLED';

export type PrSupplySource = 'MARKET_PURCHASE' | 'SAPCO_CONTRACT';

export type PrAllowedRole =
  | 'ADMIN'
  | 'PRODUCTION_MANAGER'
  | 'WAREHOUSE_KEEPER'
  | 'QC_INSPECTOR'
  | 'LINE_SUPERVISOR';

export type PrAuditAction =
  | 'PR_CREATE'
  | 'PR_UPDATE'
  | 'PR_APPROVE'
  | 'PR_MARK_ORDERED'
  | 'PR_CANCEL'
  | 'PR_RETURN'
  | 'PR_RECEIPT_SYNC';

export interface PrActorContext {
  /** Validated system role — missing or invalid role is always rejected (fail-closed 403). */
  role?: string | null;
  /** Authenticated User.id if available; MUST remain null/undefined when unknown (never fabricated). */
  userId?: string | null;
  /** Human-readable display name if available; null when unknown. */
  userName?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface PurchaseRequisitionReceiptLinkDto {
  id: string;
  requisitionLineId: string;
  inventoryDocumentId: string;
  inventoryDocumentNumber?: string;
  inventoryDocumentLineId: string;
  creditedQty: string;
  creditedQtyNumber?: number;
  creditedWeightKg: string | null;
  creditedWeightKgNumber?: number | null;
  physicalCoilId?: string | null;
  materialLotId?: string | null;
  initialQualityStatus?: string | null;
  effectiveQualityStatus?: PrEffectiveQualityStatus;
  acceptedQty?: string;
  acceptedQtyNumber?: number;
  quarantinedQty?: string;
  quarantinedQtyNumber?: number;
  rejectedQty?: string;
  rejectedQtyNumber?: number;
  scrapQty?: string;
  scrapQtyNumber?: number;
  returnedQty?: string;
  returnedQtyNumber?: number;
  isReversed: boolean;
  reversedAt: string | null;
  createdAt: string;
}

export interface PurchaseRequisitionLineDto {
  id: string;
  requisitionId: string;
  lineNumber: number;
  partId: string;
  partCode: string;
  partName: string;
  materialGrade?: string | null;
  unitId: string;
  unitCode: string;
  unitName: string;
  /** Exact decimal string (scale 6) preserving full database Decimal(18,6) precision. */
  requestedQty: string;
  /** Numeric projection for convenience; prefer requestedQty for exact accounting. */
  requestedQtyNumber: number;
  /** Exact decimal string when weight is known; null when unknown (never coerced to 0). */
  requestedWeightKg: string | null;
  requestedWeightKgNumber: number | null;
  receivedQty: string;
  receivedQtyNumber: number;
  receivedWeightKg: string | null;
  receivedWeightKgNumber: number | null;
  remainingQty: string;
  remainingQtyNumber: number;
  /** Live WP-MRP-2D breakdown computed from active links + StockBalance/QM/Scrap/Return state. */
  activeReceivedQty?: string;
  activeReceivedQtyNumber?: number;
  acceptedQty?: string;
  acceptedQtyNumber?: number;
  quarantinedQty?: string;
  quarantinedQtyNumber?: number;
  rejectedQty?: string;
  rejectedQtyNumber?: number;
  scrapQty?: string;
  scrapQtyNumber?: number;
  reversedOrReturnedQty?: string;
  reversedOrReturnedQtyNumber?: number;
  remainingSupplyNeedQty?: string;
  remainingSupplyNeedQtyNumber?: number;
  effectiveQualityStatus?: PrEffectiveQualityStatus;
  mrpShortageAtCreation: string | null;
  requiredDate: string;
  requiredDateFa: string;
  supplySource: PrSupplySource;
  materialContractId: string | null;
  materialContractNumber?: string | null;
  status: PurchaseRequisitionLineStatus;
  /** Whether this line is eligible to count as planned MRP supply (APPROVED/ORDERED/PARTIALLY_RECEIVED). */
  isEligibleForMrpSupply: boolean;
  demandTraceSnapshot?: unknown;
  notes: string | null;
  version: number;
  receiptLinks?: PurchaseRequisitionReceiptLinkDto[];
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseRequisitionDto {
  id: string;
  prNumber: string;
  status: PurchaseRequisitionStatus;
  mrpRunRef: string | null;
  mrpHorizonDays: number | null;
  mrpReferenceDate: string | null;
  mrpInputSnapshot?: unknown;
  requestedByUserId: string | null;
  requestedByName: string | null;
  approvedByUserId: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  orderedByUserId: string | null;
  orderedByName: string | null;
  orderedAt: string | null;
  externalOrderRef: string | null;
  cancelledByUserId: string | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  notes: string | null;
  idempotencyKey: string | null;
  version: number;
  createdAt: string;
  createdAtFa: string;
  updatedAt: string;
  lines: PurchaseRequisitionLineDto[];

  // Backward-compatible flat summary projections derived from primary line (for API continuity in WP-MRP-2D)
  materialCode?: string;
  materialName?: string;
  materialGrade?: string;
  quantity?: number;
  unit?: string;
  requestedBy?: string | null;
}

export interface CreatePurchaseRequisitionLineInput {
  partId: string;
  unitId: string;
  requestedQty: number | string;
  /** Optional known weight in kg. Omit or pass null if weight is unknown (never stored as 0). */
  requestedWeightKg?: number | string | null;
  mrpShortageAtCreation?: number | string | null;
  requiredDate: string | Date;
  supplySource?: PrSupplySource;
  materialContractId?: string | null;
  demandTraceSnapshot?: unknown;
  notes?: string | null;
}

export interface CreatePurchaseRequisitionInput {
  lines: CreatePurchaseRequisitionLineInput[];
  mrpRunRef?: string | null;
  mrpHorizonDays?: number | null;
  mrpReferenceDate?: string | Date | null;
  mrpInputSnapshot?: unknown;
  notes?: string | null;
  idempotencyKey?: string | null;
  /** Optional explicit reference date used to compute Jalali year for sequence numbering (defaults to now). */
  sequenceReferenceDate?: Date;
}

export interface UpdatePurchaseRequisitionInput {
  expectedVersion?: number;
  notes?: string | null;
  lines?: CreatePurchaseRequisitionLineInput[];
}

export interface ApprovePurchaseRequisitionInput {
  expectedVersion?: number;
  notes?: string | null;
}

export interface MarkOrderedPurchaseRequisitionInput {
  expectedVersion?: number;
  externalOrderRef?: string | null;
  notes?: string | null;
}

export interface CancelPurchaseRequisitionInput {
  expectedVersion?: number;
  reason?: string | null;
  /** Required explicit flag (along with ADMIN role and mandatory reason) to cancel an ORDERED PR with zero receipts. */
  forceCancelOrdered?: boolean;
}

export interface ReturnPurchaseRequisitionReceiptInput {
  quantity: number | string;
  quantityKg?: number | string | null;
  reason: string;
  notes?: string | null;
  warehouseId?: string | null;
  idempotencyKey?: string | null;
  expectedVersion?: number;
}

export interface PurchaseRequisitionOperationResult {
  requisition: PurchaseRequisitionDto;
  idempotentReplay: boolean;
  returnDocumentId?: string | null;
  returnDocumentNumber?: string | null;
}

