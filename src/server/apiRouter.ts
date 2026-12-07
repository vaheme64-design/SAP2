import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router, Request, Response } from 'express';
import {
  calculateInventoryLedger,
  validateAndPrepareTransaction,
  generateVoucherNumber,
} from './stockEngine';
import { executeAiCommand } from './aiEngine';
import {
  INITIAL_PARTS,
  INITIAL_MACHINES,
  INITIAL_ROUTINGS,
  INITIAL_TRANSACTIONS,
  INITIAL_DIES_MOLDS,
  INITIAL_OPERATORS,
  INITIAL_PRODUCTION_PLANS,
  INITIAL_SAPCO_COILS,
} from './sampleData';
import {
  InventoryTransaction,
  Part,
  Machine,
  Routing,
  DieMold,
  Operator,
  FactoryHall,
  ProductionPlan,
  SapcoCoilReceipt,
  PROCESS_DEFINITIONS,
  FACTORY_HALLS,
} from '../types/inventory';
import {
  getFactoryLineStandard,
  inferFactoryLineFromMachine,
  PRESS_PROCESS_TYPES,
} from '../utils/factoryLineStandards';
import { getUomFullLabelFa } from '../utils/uomConversion';
import {
  checkDatabaseConnection,
  getPrismaClient,
  isDatabaseUrlConfigured,
  getDualDbPublicStatus,
  saveDualDbConfig,
  testSingleDatabaseUrl,
  readDualDbStoredConfig,
  recordDualDbSyncResult,
  ensurePostgresSchemaReady,
  isMissingRelationError,
  DbTargetMode,
  CLOUD_SYNC_MANIFEST_ID,
  CloudSyncManifest,
  CloudSyncCheckResult,
  SyncEntityCounts,
  GitSyncStatusCode,
  clearCloudManifestCache,
  setCloudManifestCache,
  recordLocalStateFingerprint,
  recordCloudSyncCompleted,
  withNodePgClient,
  ensureTargetSnapshotTables,
  ensureTargetFullSchemaBestEffort,
  fetchCloudSyncManifestLightweight,
  isValidPostgresUrlSyntax,
  getDefaultDeviceLabel,
  resolveCandidateDbUrl,
  enrichPoolerParameters,
  syncPartToEmbeddedSapPpStore,
  reconcileEmbeddedSapPpItems,
} from './db/prisma';
import { CreateProductionPlanSchema, CreateSapcoReceiptSchema } from './validation/index';
import { formatToJalali } from '../utils/jalali';
import { linkWipManufacturingOrderToRelational } from './wipIdentityBridge';
import { findWipProductionReportByKey, postWipProductionAtomically } from './wipProductionLedger';
import { getRelationalPlanningReadModel } from './relationalPlanningReadModel';
import {
  approveRelationalPlanProposal,
  createRelationalPlanProposal,
  getRelationalPlanProposal,
  listRelationalPlanProposals,
  releaseRelationalPlanProposal,
  reviseRelationalPlanProposal,
} from './relationalPlanProposalService';
import {
  getMachineCapabilityDiagnostics,
  resolveMachineCapabilityDiscrepancy,
  validateMoSchedulingCompatibility,
} from './services/machineCapabilityValidationService';
import { apiReadCacheMiddleware, invalidateAllApiReadCache } from './services/apiReadCache';
import {
  runDataIntegrityAudit,
  executeSelectivePurge,
  type SelectivePurgeRequest,
} from './services/dataIntegrityService';
import {
  updateOperationScheduleDb,
  getUnifiedMpsScheduleDb,
  createMpsPlanDb,
  issueMoFromMpsLineDb,
  getUnifiedPlanVsActualReportDb,
  type MpsHorizon,
} from './services/mpsPlanningService';
import {
  evaluateRelationalMachineEligibility,
  getRelationalMachineCapacity,
  createRelationalMachineAssignment,
  updateRelationalMachineAssignment,
  cancelRelationalMachineAssignment,
} from './relationalMachineSchedulingService';
import {
  getRelationalShopFloorBoard,
  startShopFloorOperation,
  pauseShopFloorOperation,
  resumeShopFloorOperation,
  completeShopFloorOperation,
  recordShopFloorProductionReport,
  recordShopFloorDowntime,
} from './relationalShopFloorService';
import {
  getRelationalOeeAnalytics,
  getFallbackOeeAnalytics,
  buildOeeAnalyticsCsv,
  projectOeeAnalyticsToLegacyDashboard,
  projectOeeAnalyticsToLegacyUtilization,
  type OeeAnalyticsFilters,
} from './relationalOeeAnalyticsService';
import {
  classifyMaterialFamily,
  isSheetMetalCoilLine,
} from '../utils/materialClassification';
import {
  getFallbackInventoryReconciliation as getFallbackFourWayInventoryReconciliation,
  getRelationalInventoryReconciliation,
  buildCycleCountAdjustmentPlan,
} from './inventoryReconciliationService';
import {
  QUALITY_DEFECT_CATALOG,
  NCR_CATEGORY_LABELS_FA,
  INSPECTION_TYPE_LABELS_FA,
  getDefaultChecklistTemplate,
  exportQualityStateSnapshot,
  hydrateQualityStateSnapshot,
  listQualityInspectionsAsync,
  listNonconformancesAsync,
  listReworkOrdersAsync,
  createQualityInspection,
  decideQualityInspection,
  createNonconformanceRecord,
  containNonconformance,
  dispositionNonconformance,
  completeReworkOrder,
  getQualityEntityHistoryAsync,
  computeQualityDashboardAnalyticsAsync,
  buildQualityReportCsv,
  type QualityInventoryBridge,
} from './qualityManagementService';

import {
  calculateDetailedStockBalances,
  atomicPostDocument,
  createReversalDocument,
  calculateSapcoContractLedger,
  issuePhysicalCoilPartial,
  returnPhysicalCoilPartial,
  buildCustomInventoryReport,
  validateImportBatchRows,
  extractPartRowFields,
  extractMachineRowFields,
  normalizePartCategory,
  normalizePartUnit,
  parseExcelNumber,
  normalizeExcelDigits,
  sanitizeCsvValue,
  postDocumentInDbTransaction,
  saveDraftDocumentInDbTransaction,
  AuditRecord,
} from './inventoryEngine';
import {
  inferDbDocumentSemantics,
  prepareQmTransferRetryInDb,
  resolveDbDocumentPostIdempotency,
  buildQmStatusTransferDocumentFromDb,
  createReservationInDbTransaction,
  releaseReservationInDbTransaction,
  queryReservationsFromDb,
  queryDetailedStockBalancesFromDb,
  queryStageInventorySummaryFromDb,
  queryInventoryTransactionsFromDb,
  queryInventoryDocumentsFromDb,
  querySingleInventoryDocumentFromDb,
  queryContractsAndSapcoAccountFromDb,
  returnPhysicalCoilRemnantInDbTransaction,
  reallocatePhysicalCoilContractsInDbTransaction,
  autoReserveMoMaterialsInDbTransaction,
  issuePhysicalCoilInDbTransaction,
} from './services/inventoryLedgerService';
import { PrismaClient } from '@prisma/client';
import {
  syncSnapshotBundleToRelationalPostgres,
  type RelationalSyncSummary,
} from './services/relationalSyncService';
import {
  INITIAL_INVENTORY_DOCUMENTS,
  INITIAL_SAPCO_CONTRACTS,
  INITIAL_INVENTORY_RESERVATIONS,
  INITIAL_AUDIT_LOGS,
} from './inventorySampleData';
import {
  InventoryDocument,
  InventoryDocumentLine,
  InventoryReservation,
  SapcoContract,
  ContractCommercialLine,
  WAREHOUSES_LIST,
  StockOwnership,
  StockQualityStatus,
  ReversalPhysicalDisposition,
  PhysicalCoil,
  ContractCoilAllocation,
  CoilIssueReturnRecord,
  SavedReportConfig,
  ImportBatchSummary,
  InventoryDocType,
  WarehouseDefinition,
  CustomerDefinition,
  UnitDefinition,
  ShiftDefinition,
  CarModel,
  OperationDefinition,
  SapMovementType,
  SAP_MOVEMENT_CATALOG,
  resolveSapMovementType,
} from '../types/inventory';
import {
  getManufacturingOrdersList,
  getManufacturingOrderById,
  createManufacturingOrder,
  registerOperationInput,
  registerOperationProduction,
  createOperationTransfer,
  approveOperationTransfer,
  rejectOperationTransfer,
  calculateMoReconciliation,
  getWipDashboardMetrics,
  manufacturingOrdersStore,
  wipTransfersStore,
  productionLogsStore,
  clearProductionWipData,
  reseedProductionWipData,
  persistProductionWipState,
  loadProductionWipState,
  getProductionWipSnapshotVersion,
  advanceProductionWipSnapshotVersion,
  registerWipRuntimeProvider,
  loadMaterialIntoManufacturingOrder,
  exportProductionWipSnapshotPayload,
  replaceProductionWipStateFromSync,
  cascadePartUpdateInWipEngine,
  reconcileWipEngineWithParts,
  collectDependentMoTree,
  deleteManufacturingOrdersFromWipEngine,
  getLocationForProcess,
} from './productionWipEngine';
import {
  WipServiceError,
  resolvePostingUser,
  resolveLocationByCodeOrId,
  listManufacturingOrdersDb,
  getManufacturingOrderByIdDb,
  listWipTransfersDb,
  listProductionActivityLogsDb,
  calculateMoReconciliationDb,
  getWipDashboardMetricsDb,
  listAvailableMaterialSourcesDb,
  getDatabaseWipReportRowsDb,
  getWipPostingContextDb,
  syncWipReadCacheFromPostgres,
  createManufacturingOrderDb,
  createSubManufacturingOrdersBatchDb,
  loadMaterialIntoMoDb,
  registerOperationInputDb,
  postWipProductionDb,
  createOperationTransferDb,
  approveOperationTransferDb,
  rejectOperationTransferDb,
  analyzeMoRollbackImpactDb,
  deleteManufacturingOrderWithRollbackDb,
  repairMisplacedAssemblyWipBalancesDb,
  getWipStageBalanceDiagnosticsDb,
  reconcileZeroStageBalanceFromIssuedMaterialsDb,
  getRecentWipStageDiagnosticLogs,
} from './services/productionWipService';
import {
  calculateNetRequirements,
  evaluateMachineEligibility,
  generateProductionPlanSuggestions,
  approvePlanSuggestion,
  releasePlanToManufacturingOrder,
  revisePlanVersion,
  getPlanningDashboardMetrics,
  customerOrdersStore,
  planSuggestionsStore,
  machineWorkloadHoursMap,
  clearCustomerOrdersAndPlans,
  reseedCustomerOrdersAndPlans,
  registerPlanningRuntimeProvider,
  cascadePartUpdateInPlanningEngine,
  reconcilePlanningEngineWithParts,
} from './productionPlanningEngine';
import { CustomerOrder } from '../types/productionPlanning';
import {
  getPlanVsActualReport,
  getCustomerOrderFulfillmentReport,
  getProductionBacklogReport,
  getWipByPartAndOperationReport,
  getWipAgingReport,
  getMaterialConsumptionVsStandardReport,
  getSapcoMaterialAccountReport,
  getInventoryValuationQuantitiesReport,
  getScrapByPartAndOperationReport,
  getMachineWorkloadCapacityReport,
  getProductionDelaysReport,
  getProductionDelayAnalytics,
  getInventoryMovementsReport,
  getInventoryReconciliationReport,
  getManagementDashboardSummary,
  getCoilInventoryReport,
  getLotConsumptionReport,
  getSupplierMatrixReport,
  registerReportsRuntimeProvider,
} from './managementReportsEngine';
import { executeGlobalSearch, registerSearchRuntimeProvider } from './searchEngine';
import {
  runFullMrp,
  checkMoMaterialAvailability,
  autoReserveMoMaterials,
  serverQcHoldStore,
  serverVipPartsStore,
  registerMrpRuntimeProvider,
  mrpPurchaseRequisitionsStore,
  MrpPurchaseRequisition,
  cascadePartUpdateInMrpEngine,
  reconcileMrpEngineWithParts,
  MrpValidationError,
  parseStrictHorizonDays,
  parseStrictDemandGrowthPercent,
  parseStrictReferenceDate,
} from './mrpEngine';
import { loadMrpRuntimeSnapshotFromDb } from './relationalMrpReadModel';
import {
  PurchaseRequisitionError,
  approvePurchaseRequisition,
  cancelPurchaseRequisition,
  createPurchaseRequisition,
  deletePurchaseRequisition,
  getPurchaseRequisitionByIdOrNumber,
  listPurchaseRequisitions,
  markPurchaseRequisitionOrdered,
  returnPurchaseRequisitionReceipt,
  updatePurchaseRequisition,
} from './services/purchaseRequisitionService';
import type { PrActorContext, PurchaseRequisitionStatus } from '../types/mrp';
import { ReportFilterParams } from '../types/managementReports';
import {
  getAllBoms,
  getBomByPartId,
  saveAdvancedBom,
  deleteAdvancedBom,
  getAllParallelFlows,
  saveParallelFlow,
  deleteParallelFlow,
  issueTraceabilityTag,
  getAllTraceabilityTags,
  setAllBoms,
  setAllParallelFlows,
  setAllTraceabilityTags,
  cascadePartUpdateInBomEngine,
  reconcileBomEngineWithParts,
  removePartReferencesFromBomEngine,
} from './bomAndParallelEngine';
import {
  EngineeringMasterDataError,
  isEngineeringPostgresActive,
  listMasterOperationsFromDb,
  upsertMasterOperationInDb,
  deleteMasterOperationInDb,
  listRoutingsFromDb,
  getRoutingByIdFromDb,
  upsertRoutingInDb,
  deleteRoutingInDb,
  listBomsFromDb,
  getBomForPartFromDb,
  upsertBomInDb,
  deleteBomInDb,
  evaluatePreMoPreflightFromDb,
  type PreMoPreflightResponse,
  type PreflightComponentEvaluation,
  type PreflightWipStageBuffer,
} from './services/engineeringMasterDataService';
import {
  getMachineUtilizationReport,
  logMachineDowntimeOrRuntime,
  getOeeDashboardSummary,
  getConsumablesForecastReport,
  createConsumablesPurchaseRequisition,
  updateConsumableStockOrRate,
  registerOeeRuntimeProvider,
  exportOeeConsumablesSnapshot,
  hydrateOeeConsumablesSnapshot,
} from './oeeAndConsumablesEngine';
import { ShiftFilterKey } from '../types/oeeAndConsumables';
import { MrpService } from './services/MrpService';
import { WipService } from './services/WipService';
import { CapacityPlanningService } from './services/CapacityPlanningService';
import { runErpIntegrationTest } from './runErpIntegrationTest';
import {
  getFallbackPlanningReadModel,
  listFallbackProposals,
  getFallbackProposal,
  createFallbackProposal,
  reviseFallbackProposal,
  approveFallbackProposal,
  releaseFallbackProposal,
  getFallbackMaterialIssueOptions,
  postFallbackMaterialIssue,
  getFallbackCoilIssueOptions,
  postFallbackCoilIssue,
  postFallbackCoilReturn,
  postFallbackCoilAllocate,
  getFallbackCoilGenealogy,
  resolveFallbackDocumentIdempotency,
  recordFallbackDocumentIdempotency,
  getFallbackWipPostingContext,
  postFallbackWipOperationProduction,
  getFallbackSavedReportConfigs,
  saveFallbackReportConfig,
  deleteFallbackReportConfig,
  getFallbackDashboardSummary,
  getFallbackPlanVsActual,
  getFallbackProductionBacklog,
  getFallbackMaterialConsumptionActual,
  getFallbackSapcoMaterialAccount,
  getFallbackInventoryValuationQuantities,
  getFallbackMachineWorkloadCapacity,
  getFallbackInventoryMovements,
  getFallbackInventoryReconciliation,
  getFallbackCoilInventory,
  getFallbackLotConsumption,
  getFallbackSupplierMatrix,
  exportFallbackProposalsSnapshot,
  hydrateFallbackProposalsSnapshot,
  clearFallbackProposalsStore,
  cascadePartUpdateInFallbackProposals,
  reconcileFallbackProposalsWithParts,
  clearFallbackWipIdempotencyByMoIds,
  getFallbackMachineCapacity,
  createFallbackMachineAssignment,
  updateFallbackMachineAssignment,
  cancelFallbackMachineAssignment,
  getFallbackShopFloorBoard,
  startFallbackOperation,
  pauseFallbackOperation,
  resumeFallbackOperation,
  completeFallbackOperation,
  recordFallbackDowntime,
} from './inMemoryRelationalFallback';
import {
  getScenarioSelectors,
  evaluateIndustrialScenario,
  executeIndustrialScenario,
  getIndustrialKpiSnapshot,
  simulateMrpFeasibility,
  ScenarioId,
  SCENARIO_CATALOG,
} from './industrialScenariosEngine';

// Server-side State Store (in production can be wired to PostgreSQL / Prisma / SQL Server / ERP)
function uniqueParts(parts: Part[]): Part[] {
  const byId = new Map<string, Part>();
  const idByCode = new Map<string, string>();
  for (const p of parts) {
    if (!p || typeof p !== 'object') continue;
    const codeKey = (p.code || '').trim().toUpperCase();
    const idKey = (p.id || '').trim();
    const matchedId =
      (idKey && byId.has(idKey) ? idKey : undefined) ||
      (codeKey ? idByCode.get(codeKey) : undefined) ||
      idKey ||
      codeKey;
    if (!matchedId) continue;

    const existing = byId.get(matchedId);
    if (existing) {
      const oldCodeKey = (existing.code || '').trim().toUpperCase();
      if (oldCodeKey && codeKey && oldCodeKey !== codeKey) {
        idByCode.delete(oldCodeKey);
      }
      byId.set(matchedId, { ...existing, ...p });
    } else {
      byId.set(matchedId, p);
    }
    if (codeKey) {
      idByCode.set(codeKey, matchedId);
    }
  }
  return Array.from(byId.values());
}

function uniqueById<T extends { id?: string; code?: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const idKey = (item.id || '').trim();
    const codeKey = (item.code || '').trim().toUpperCase();
    const key = idKey || codeKey;
    if (!key) continue;
    if (!map.has(key)) {
      map.set(key, item);
    } else {
      map.set(key, { ...map.get(key)!, ...item });
    }
  }
  return Array.from(map.values());
}

let partsStore: Part[] = uniqueParts([...INITIAL_PARTS]);
let machinesStore: Machine[] = uniqueById([...INITIAL_MACHINES]);
let routingsStore: Routing[] = uniqueById([...INITIAL_ROUTINGS]);
let transactionsStore: InventoryTransaction[] = uniqueById([...INITIAL_TRANSACTIONS]);
let diesStore: DieMold[] = uniqueById([...INITIAL_DIES_MOLDS]);
let operatorsStore: Operator[] = uniqueById([...INITIAL_OPERATORS]);
let hallsStore: FactoryHall[] = uniqueById([...FACTORY_HALLS]);
let processesStore = [...PROCESS_DEFINITIONS];
let plansStore: ProductionPlan[] = uniqueById([...INITIAL_PRODUCTION_PLANS]);
let coilsStore: SapcoCoilReceipt[] = uniqueById([...INITIAL_SAPCO_COILS]);

// Advanced Inventory Module Stores
let inventoryDocsStore: InventoryDocument[] = [...INITIAL_INVENTORY_DOCUMENTS];
let contractsStore: SapcoContract[] = [...INITIAL_SAPCO_CONTRACTS];
let reservationsStore: InventoryReservation[] = [...INITIAL_INVENTORY_RESERVATIONS];
let auditLogsStore: AuditRecord[] = [...INITIAL_AUDIT_LOGS];
let productStructuresStore: any[] = [];

// Enhanced Physical Coils & Multi-Contract Allocation Store (Exclusively Anti-Theft ECU Bracket Coils)
export const INITIAL_PHYSICAL_COILS: PhysicalCoil[] = [
  {
    id: 'COIL-PHYS-ECU-01',
    coilId: 'COIL-ECU-001',
    coilPackNumber: 'MOB-DC01A-2.0-1140-A',
    partId: 'PRT-RAW-ECU-COIL',
    partCode: 'RM-COIL-DC01A-2.0-1140',
    partName: 'رول ورق روغنی DC01A ضخامت 2mm با عرض 1140mm (ابعاد ۲×۱۱۴۰)',
    materialGrade: 'DC01A',
    heatNumber: 'HT-DC01A-9921',
    thicknessMm: 2.0,
    widthMm: 1140,
    originalWeightKg: 10500,
    remainingWeightKg: 8500,
    warehouseId: 'WH-RAW',
    warehouseName: 'انبار مرکزی رول و ورق مواد اولیه',
    warehouseLocationCode: 'LOC-RAW-A1',
    ownership: 'SAPCO_SUPPLIER_OWNED',
    qualityStatus: 'AVAILABLE',
    physicalStatus: 'PARTIALLY_ISSUED',
    supplierName: 'ساپکو (ایران‌خودرو)',
    receiptDate: new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString(),
    allocations: [
      {
        contractId: 'CNT-SAPCO-ECU-BRK',
        contractNumber: 'CNT-SAPCO-ECU-BRK',
        coilId: 'COIL-PHYS-ECU-01',
        allocatedWeightKg: 8500,
        ownership: 'SAPCO_SUPPLIER_OWNED',
      },
    ],
  },
  {
    id: 'COIL-PHYS-ECU-02',
    coilId: 'COIL-ECU-002',
    coilPackNumber: 'MOB-DC01A-2.0-1000-ALT',
    partId: 'PRT-RAW-ECU-ALT',
    partCode: 'RM-SHT-DC01A-2.0-1000',
    partName: 'ورق شیت روغنی DC01A ضخامت 2mm ابعاد ۲×۱۰۰۰ (ورق آلترناتیو)',
    materialGrade: 'DC01A',
    heatNumber: 'HT-DC01A-9945',
    thicknessMm: 2.0,
    widthMm: 1000,
    originalWeightKg: 3200,
    remainingWeightKg: 3200,
    warehouseId: 'WH-RAW',
    warehouseName: 'انبار مرکزی رول و ورق مواد اولیه',
    warehouseLocationCode: 'LOC-RAW-A2',
    ownership: 'COMPANY_OWNED',
    qualityStatus: 'AVAILABLE',
    physicalStatus: 'AVAILABLE',
    supplierName: 'فولاد مبارکه (ورق آلترناتیو مجاز)',
    receiptDate: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
    allocations: [
      {
        contractId: 'CNT-SAPCO-ECU-BRK',
        contractNumber: 'CNT-SAPCO-ECU-BRK',
        coilId: 'COIL-PHYS-ECU-02',
        allocatedWeightKg: 3200,
        ownership: 'COMPANY_OWNED',
      },
    ],
  },
];

let physicalCoilsStore: PhysicalCoil[] = [...INITIAL_PHYSICAL_COILS];
let coilIssueRecordsStore: CoilIssueReturnRecord[] = [];

// Register live runtime stores for MRP and Production Planning engines (prevents stale INITIAL_* snapshots)
registerMrpRuntimeProvider(() => ({
  parts: partsStore,
  routings: routingsStore,
  coils: coilsStore,
  physicalCoils: physicalCoilsStore,
  contracts: contractsStore,
  inventoryDocs: inventoryDocsStore,
  reservations: reservationsStore,
  coilIssueRecords: coilIssueRecordsStore,
}));

registerPlanningRuntimeProvider(() => ({
  parts: partsStore,
  machines: machinesStore,
  dies: diesStore,
  routings: routingsStore,
  inventoryDocs: inventoryDocsStore,
  reservations: reservationsStore,
  qcHolds: serverQcHoldStore,
}));

registerWipRuntimeProvider(() => ({
  parts: partsStore,
  routings: routingsStore,
  dies: diesStore,
}));

registerReportsRuntimeProvider(() => ({
  parts: partsStore,
  machines: machinesStore,
  routings: routingsStore,
  coils: coilsStore,
  physicalCoils: physicalCoilsStore,
  contracts: contractsStore,
  inventoryDocs: inventoryDocsStore,
  reservations: reservationsStore,
  qcHolds: serverQcHoldStore,
}));

registerSearchRuntimeProvider(() => ({
  parts: partsStore,
  machines: machinesStore,
  routings: routingsStore,
  dies: diesStore,
  coils: coilsStore,
  physicalCoils: physicalCoilsStore,
  contracts: contractsStore,
  inventoryDocs: inventoryDocsStore,
  warehouses: warehousesStore,
}));

registerOeeRuntimeProvider(() => ({
  machines: machinesStore,
  dies: diesStore,
  parts: partsStore,
}));

// Dynamic Master Data Stores (CRUD Supported)
let warehousesStore: WarehouseDefinition[] = [...WAREHOUSES_LIST];

const CANONICAL_DEFAULT_UNITS: UnitDefinition[] = [
  { id: 'UNIT-KG', symbol: 'KG', title: 'کیلوگرم (وزن ورق و کویل)', description: 'واحد پایه رول ورق، کویل‌پک و پرت ضایعات', conversionFactorToKg: 1, isBaseUnit: true },
  { id: 'UNIT-G', symbol: 'G', title: 'گرم (G)', description: 'مواد مصرفی کم‌وزن، چسب و پودر رنگ', conversionFactorToKg: 0.001 },
  { id: 'UNIT-PCS', symbol: 'PCS', title: 'عدد (قطعه شمارشی)', description: 'واحد پایه قطعات پرسی، پرچ، پیچ، مهره و لاستیک', isBaseUnit: true },
  { id: 'UNIT-M', symbol: 'M', title: 'متر (M)', description: 'واحد طول نوار لاستیکی، پروفیل، شلنگ و سیم متری', isBaseUnit: true },
  { id: 'UNIT-CM', symbol: 'CM', title: 'سانتی‌متر (CM)', description: 'واحد طول برش لاستیک، نوار آب‌بندی و لبه در BOM' },
  { id: 'UNIT-MM', symbol: 'MM', title: 'میلی‌متر (MM)', description: 'واحد طول برش دقیق میلی‌متری' },
  { id: 'UNIT-ROLL', symbol: 'ROLL', title: 'حلقه / رول (ROLL)', description: 'حلقه یا رول لاستیک و نوار (مثلاً حلقه‌های ۳۰ یا ۵۰ متری)' },
  { id: 'UNIT-SET', symbol: 'SET', title: 'ست / دست (SET)', description: 'مجموعه یا ست قطعات جفتی و مونتاژی' },
  { id: 'UNIT-LITER', symbol: 'LITER', title: 'لیتر (LITER)', description: 'رنگ مایع، تینر، روغن و مواد شیمیایی' },
  { id: 'UNIT-SHEET', symbol: 'SHEET', title: 'برگ ورق (Sheet)', description: 'ورق شیت برش‌خورده قابل تبدیل به کیلوگرم' },
  { id: 'UNIT-COIL', symbol: 'COIL', title: 'رول / کلاف (Coil Pack)', description: 'رهگیری فیزیکی کلاف با شماره کویل‌پک یکتا' },
  { id: 'UNIT-PALLET', symbol: 'PALLET', title: 'باکس پالت ساپکو', description: 'واحد بسته‌بندی و ارسال محصول نهایی' },
];

let unitsStore: UnitDefinition[] = [...CANONICAL_DEFAULT_UNITS];

let customersStore: CustomerDefinition[] = [
  { id: 'CUST-SAPCO', code: 'CUST-SAPCO', name: 'شرکت طراحی مهندسی و تامین قطعات ایران‌خودرو (ساپکو)', contractType: 'قراردادهای ورق امانی و خرید قطعه', phone: '۰۲۱-۴۸۹۰۱۰۰۰', isDefault: true },
  { id: 'CUST-SAZEH', code: 'CUST-SAZEH', name: 'شرکت سازه‌گستر سایپا', contractType: 'تامین قطعات پرسی بدنه و شاسی', phone: '۰۲۱-۴۴۱۹۶۰۰۰', isDefault: false },
  { id: 'CUST-BAHMAN', code: 'CUST-BAHMAN', name: 'گروه بهمن (بهمن موتور)', contractType: 'تامین براکت‌ها و رام زیر موتور', phone: '۰۲۱-۴۸۰۲۷۰۰۰', isDefault: false },
];

let carModelsStore: CarModel[] = [
  { id: 'CAR-206', code: 'IKCO-206', name: 'پژو ۲۰۶', oem: 'ایران‌خودرو (ساپکو)', description: 'هاچ‌بک و اس‌دی ۲۰۶ تیپ ۲ و ۵', active: true },
  { id: 'CAR-207', code: 'IKCO-207', name: 'پژو ۲۰۷', oem: 'ایران‌خودرو (ساپکو)', description: '۲۰۷ دستی و اتوماتیک با سقف شیشه‌ای', active: true },
  { id: 'CAR-TARA', code: 'IKCO-TARA', name: 'تارا', oem: 'ایران‌خودرو (ساپکو)', description: 'سدان پلتفرم IKP1', active: true },
  { id: 'CAR-DENA', code: 'IKCO-DENA', name: 'دنا پلاس', oem: 'ایران‌خودرو (ساپکو)', description: 'دنا پلاس توربو و اتوماتیک', active: true },
  { id: 'CAR-SHAHIN', code: 'SAIPA-SHAHIN', name: 'شاهین', oem: 'سایپا (سازه‌گستر / مگاموتور)', description: 'سدان پلتفرم SP100 سایپا', active: true },
  { id: 'CAR-QUICK', code: 'SAIPA-QUICK', name: 'کوییک', oem: 'سایپا (سازه‌گستر)', description: 'کوییک R، S و GX', active: true },
  { id: 'CAR-SAINA', code: 'SAIPA-SAINA', name: 'ساینا', oem: 'سایپا (سازه‌گستر)', description: 'ساینا S و دوگانه‌سوز', active: true },
  { id: 'CAR-RIRA', code: 'IKCO-RIRA', name: 'ری‌را', oem: 'ایران‌خودرو (ساپکو)', description: 'کراس‌اوور ملی جدید ایران‌خودرو', active: true },
  { id: 'CAR-SAMAND', code: 'IKCO-SAMAND', name: 'سمند / سورن پلاس', oem: 'ایران‌خودرو (ساپکو)', description: 'پلتفرم کلاسیک ایران‌خودرو', active: true },
  { id: 'CAR-L90', code: 'RENAULT-L90', name: 'تندر ۹۰ (L90)', oem: 'رنو پارس / پارس خودرو', description: 'تندر و ساندرو', active: true },
];

let operationsStore: OperationDefinition[] = [
  { id: 'OP-10', code: 'OP-10', name: 'برش رول و نواربری (Slitting & Cut-to-Length)', stationType: 'خط برش کویل و رول‌بازکن', cycleTimeSec: 4.5, setupTimeMin: 35, category: 'SHEARING', description: 'برش شیت اولیه از رول با ابعاد و تلرانس مهندسی', active: true },
  { id: 'OP-15', code: 'OP-15', name: 'برش سایز کوچکتر با گیوتین (Guillotine Shearing)', stationType: 'قیچی گیوتین هیدرولیک', cycleTimeSec: 3.5, setupTimeMin: 15, category: 'SHEARING', description: 'برش ثانویه شیت به ابعاد کوچکتر جهت ورود به خط پرس', active: true },
  { id: 'OP-20', code: 'OP-20', name: 'خالی‌بری و بلنکینگ (Blanking)', stationType: 'پرس ضربه‌ای ۲۵۰ تن', cycleTimeSec: 3.2, setupTimeMin: 25, category: 'STAMPING', description: 'تولید بلنک با قالب سنبه و ماتریس همراه با پلیسه‌گیری', active: true },
  { id: 'OP-25', code: 'OP-25', name: 'کشش عمیق و فرم‌دهی اولیه (Deep Drawing)', stationType: 'پرس هیدرولیک ۸۰۰ تن', cycleTimeSec: 8.0, setupTimeMin: 45, category: 'STAMPING', description: 'کشش فرم اصلی با بالشتک هیدرولیک و قالب کشش سنگین', active: true },
  { id: 'OP-30', code: 'OP-30', name: 'خم لبه و فلنجینگ (Edge Bending & Flanging)', stationType: 'پرس خم ۱۶۰ تن', cycleTimeSec: 4.2, setupTimeMin: 20, category: 'BENDING', description: 'خم‌کاری لبه‌های تقویتی و فلنج‌های مونتاژی', active: true },
  { id: 'OP-35', code: 'OP-35', name: 'خم اول (Bending Step 1)', stationType: 'پرس برک یا پرس فرم ۱۲۰ تن', cycleTimeSec: 4.0, setupTimeMin: 15, category: 'BENDING', description: 'مرحله اول خم‌کاری زاویه ۹۰ درجه اولیه', active: true },
  { id: 'OP-36', code: 'OP-36', name: 'خم دوم (Bending Step 2)', stationType: 'پرس برک یا پرس فرم ۱۲۰ تن', cycleTimeSec: 4.0, setupTimeMin: 15, category: 'BENDING', description: 'مرحله دوم خم‌کاری زاویه ثانویه بدنه قطعه', active: true },
  { id: 'OP-37', code: 'OP-37', name: 'خم سوم (Bending Step 3)', stationType: 'پرس برک یا پرس فرم ۱۲۰ تن', cycleTimeSec: 4.5, setupTimeMin: 15, category: 'BENDING', description: 'مرحله سوم خم‌کاری نهایی و تثبیت زوایای مونتاژی', active: true },
  { id: 'OP-40', code: 'OP-40', name: 'پانچ و سوراخ‌کاری مرحله اول (Piercing Step 1)', stationType: 'پرس ضربه‌ای ۱۶۰ تن', cycleTimeSec: 3.8, setupTimeMin: 20, category: 'STAMPING', description: 'ایجاد سوراخ‌های عبور و جای مهره و راهنما', active: true },
  { id: 'OP-45', code: 'OP-45', name: 'پانچ و سوراخ‌کاری مرحله دوم (Piercing Step 2)', stationType: 'پرس ضربه‌ای ۱۶۰ تن', cycleTimeSec: 3.8, setupTimeMin: 20, category: 'STAMPING', description: 'پانچ تکمیلی و دوربری لبه‌ها', active: true },
  { id: 'OP-50', code: 'OP-50', name: 'پرس‌جوش مقاومتی مهره (Projection Nut Welding M6)', stationType: 'دستگاه پرس‌جوش ۷۵kVA', cycleTimeSec: 12.0, setupTimeMin: 15, category: 'WELDING', description: 'جوش مقاومتی مهره‌های M6 با تست گشتاور پیچش', active: true },
  { id: 'OP-55', code: 'OP-55', name: 'پرس‌جوش مقاومتی پیچ ۶×۲۰ (Projection Stud Welding)', stationType: 'دستگاه استود ولدر / پرس‌جوش پیچ', cycleTimeSec: 10.0, setupTimeMin: 15, category: 'WELDING', description: 'جوش مقاومتی پیچ‌های پایه ۶×۲۰', active: true },
  { id: 'OP-60', code: 'OP-60', name: 'جوشکاری اتصال با ایستگاه CO2 (MIG/MAG CO2 Welding)', stationType: 'سالن جوش CO2 دستی و رباتیک', cycleTimeSec: 25.0, setupTimeMin: 20, category: 'WELDING', description: 'اتصال اجزای براکت اصلی و مکمل با جوش CO2 پیوسته', active: true },
  { id: 'OP-65', code: 'OP-65', name: 'پرس‌جوش تکمیلی قبل از رنگ (اختیاری)', stationType: 'دستگاه پرس‌جوش تکمیلی', cycleTimeSec: 8.0, setupTimeMin: 10, category: 'WELDING', description: 'مرحله تکمیلی جوش مقاومتی قبل از ارسال به سالن رنگ', active: true },
  { id: 'OP-70', code: 'OP-70', name: 'شستشو، فسفاته و رنگ کاتافورز ED (ED Coating)', stationType: 'خط غوطه‌وری رنگ کاتافورز ED', cycleTimeSec: 60.0, setupTimeMin: 30, category: 'SURFACE_FINISH', description: 'پوشش ضدخوردگی استاندارد ساپکو تست سالت اسپری ۱۰۰۰ ساعت', active: true },
  { id: 'OP-80', code: 'OP-80', name: 'کنترل کیفیت نهایی و بسته‌بندی در پالت ساپکو', stationType: 'ایستگاه قرنطینه و QC نهایی', cycleTimeSec: 15.0, setupTimeMin: 10, category: 'QC_PACK', description: 'چک چشمی، تست ابعادی CMM/فیکسچر کنترلی و چینش در پالت فلزی', active: true },
];

let shiftsStore: ShiftDefinition[] = [
  {
    id: 'SHIFT-MAIN',
    code: 'SHIFT-MAIN',
    name: 'شیفت روزانه خطوط پرس و جوش',
    startTime: '07:00',
    endTime: '14:30',
    netWorkMinutes: 450, // ۷.۵ ساعت کار عادی
    hasOvertime: true,
    overtimeStartTime: '15:00',
    overtimeEndTime: '17:00',
    overtimeMinutes: 120, // ۲ ساعت اضافه‌کاری
    overtimeDaysDescription: 'شنبه تا چهارشنبه (ساعت ۱۵:۰۰ الی ۱۷:۰۰)',
    thursdayStatus: 'OVERTIME_15_17', // پنجشنبه‌ها: بعضی اوقات ۳ تا ۵ اضافه‌کاری هست
    status: 'ACTIVE',
  },
  {
    id: 'SHIFT-EVENING',
    code: 'SHIFT-EVENING',
    name: 'شیفت عصر (پشتیبان)',
    startTime: '14:30',
    endTime: '22:30',
    netWorkMinutes: 450,
    hasOvertime: false,
    status: 'ACTIVE',
  },
];
// Saved report configurations are persisted in PostgreSQL, not in process memory.
let importBatchesStore: ImportBatchSummary[] = [];

// Legacy snapshot for non-relational inventory UI state; physical coil and issue/return records are rehydrated from normalized PostgreSQL tables.
const INVENTORY_APP_SNAPSHOT_ID = 'inventory-app-state';
let inventoryStateQueue: Promise<unknown> = Promise.resolve();
let skipDbPartsMergeAfterPull = false;
let lastLocalPartMutationMs = 0;

export interface PostgresSyncResult {
  attempted: boolean;
  syncedCount: number;
  deactivatedCount?: number;
  skippedMissingSchema?: boolean;
  error?: string;
}

export async function syncUnitsToPostgres(unitsToSync: UnitDefinition[]): Promise<PostgresSyncResult> {
  if (!isDatabaseUrlConfigured() || !unitsToSync.length) return { attempted: false, syncedCount: 0 };
  let syncedCount = 0;
  try {
    const schema = await ensurePostgresSchemaReady();
    if (!schema.ready) {
      return { attempted: true, syncedCount: 0, skippedMissingSchema: true, error: schema.error };
    }
    const prisma = getPrismaClient();
    for (const u of unitsToSync) {
      const code = String(u.symbol || 'PCS').trim().toUpperCase();
      if (!code) continue;
      await prisma.unitOfMeasure.upsert({
        where: { code },
        create: {
          id: u.id && u.id.startsWith('UNIT-') ? u.id : `UNIT-${code}`,
          code,
          name: u.title || `واحد ${code}`,
          symbol: code,
          isBase: Boolean(u.isBaseUnit ?? (code === 'KG' || code === 'PCS')),
          active: true,
        },
        update: {
          name: u.title || `واحد ${code}`,
          symbol: code,
          active: true,
        },
      });
      syncedCount++;
    }
    return { attempted: true, syncedCount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[KPIMS Sync] syncUnitsToPostgres warning:', msg);
    return {
      attempted: true,
      syncedCount,
      skippedMissingSchema: isMissingRelationError(err),
      error: msg,
    };
  }
}

export async function syncWarehousesToPostgres(warehousesToSync: WarehouseDefinition[]): Promise<PostgresSyncResult> {
  if (!isDatabaseUrlConfigured() || !warehousesToSync.length) return { attempted: false, syncedCount: 0 };
  let syncedCount = 0;
  try {
    const schema = await ensurePostgresSchemaReady();
    if (!schema.ready) {
      return { attempted: true, syncedCount: 0, skippedMissingSchema: true, error: schema.error };
    }
    const prisma = getPrismaClient();
    for (const w of warehousesToSync) {
      const code = String(w.code || w.id || '').trim().toUpperCase();
      if (!code) continue;
      const validTypes = ['RAW_MATERIALS', 'WIP', 'FINISHED_GOODS', 'SCRAP', 'TOOLING_DIES'];
      const whType = validTypes.includes(String(w.type)) ? (w.type as any) : 'RAW_MATERIALS';
      const upsertedWh = await prisma.warehouse.upsert({
        where: { code },
        create: {
          id: w.id || `WH-${code}`,
          code,
          name: w.name || code,
          type: whType,
          managerName: w.managerName || null,
          active: true,
        },
        update: {
          name: w.name || code,
          type: whType,
          managerName: w.managerName || null,
          active: true,
        },
      });
      const locs = Array.isArray(w.locations) && w.locations.length > 0 ? w.locations : [`LOC-${code}-01`];
      for (const locCode of locs) {
        const cleanLoc = String(locCode || '').trim();
        if (!cleanLoc) continue;
        await prisma.warehouseLocation.upsert({
          where: { warehouseId_code: { warehouseId: upsertedWh.id, code: cleanLoc } },
          create: {
            warehouseId: upsertedWh.id,
            code: cleanLoc,
            active: true,
          },
          update: { active: true },
        });
      }
      syncedCount++;
    }
    return { attempted: true, syncedCount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[KPIMS Sync] syncWarehousesToPostgres warning:', msg);
    return {
      attempted: true,
      syncedCount,
      skippedMissingSchema: isMissingRelationError(err),
      error: msg,
    };
  }
}

export async function syncCustomersToPostgres(customersToSync: CustomerDefinition[]): Promise<PostgresSyncResult> {
  if (!isDatabaseUrlConfigured() || !customersToSync.length) return { attempted: false, syncedCount: 0 };
  let syncedCount = 0;
  try {
    const schema = await ensurePostgresSchemaReady();
    if (!schema.ready) {
      return { attempted: true, syncedCount: 0, skippedMissingSchema: true, error: schema.error };
    }
    const prisma = getPrismaClient();
    for (const c of customersToSync) {
      const code = String(c.code || c.id || '').trim().toUpperCase();
      if (!code || !c.name) continue;
      await prisma.customer.upsert({
        where: { code },
        create: {
          id: c.id || `CUST-${code}`,
          code,
          name: c.name.trim(),
          contactPerson: c.contractType || null,
          phone: c.phone || null,
          address: c.address || null,
          active: true,
        },
        update: {
          name: c.name.trim(),
          contactPerson: c.contractType || null,
          phone: c.phone || null,
          address: c.address || null,
          active: true,
        },
      });
      syncedCount++;
    }
    return { attempted: true, syncedCount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[KPIMS Sync] syncCustomersToPostgres warning:', msg);
    return {
      attempted: true,
      syncedCount,
      skippedMissingSchema: isMissingRelationError(err),
      error: msg,
    };
  }
}

export async function syncPartsToPostgres(
  partsToSync: Part[],
  codeRenameMap?: Map<string, string>,
  options?: { deactivateMissing?: boolean }
): Promise<PostgresSyncResult> {
  if (!isDatabaseUrlConfigured()) return { attempted: false, syncedCount: 0 };
  if (!partsToSync.length && !options?.deactivateMissing) return { attempted: false, syncedCount: 0 };
  let syncedCount = 0;
  let deactivatedCount = 0;
  try {
    const schema = await ensurePostgresSchemaReady();
    if (!schema.ready) {
      return { attempted: true, syncedCount: 0, skippedMissingSchema: true, error: schema.error };
    }
    const prisma = getPrismaClient();
    await syncUnitsToPostgres(unitsStore);

    // Pre-cache unique UOMs & Materials to avoid N+1 per-row DB roundtrips on 1,461+ parts
    const uomIdMap = new Map<string, string>();
    const materialIdMap = new Map<string, string>();

    const existingUoms = await prisma.unitOfMeasure.findMany({ select: { id: true, code: true } });
    for (const u of existingUoms) {
      uomIdMap.set(String(u.code).toUpperCase(), u.id);
    }
    const existingMaterials = await prisma.material.findMany({ select: { id: true, code: true } });
    for (const m of existingMaterials) {
      materialIdMap.set(String(m.code).toUpperCase(), m.id);
    }

    const existingDbParts = await prisma.part.findMany({
      select: { id: true, partNumber: true, active: true },
    });
    const dbPartById = new Map(existingDbParts.map(row => [row.id, row]));
    const dbPartByExactCode = new Map(existingDbParts.map(row => [row.partNumber, row]));
    const dbPartByCode = new Map(existingDbParts.map(row => [row.partNumber.toUpperCase(), row]));

    const preparedRows: Array<{
      partNumber: string;
      oldPartNumber?: string;
      idCandidate?: string;
      supplierPartNumber: string | null;
      name: string;
      category: any;
      carModel: string | null;
      unitId: string;
      materialId: string | null;
      thicknessMm: number | null;
      weightNetKg: number;
      weightGrossKg: number;
      minSafetyStock: number;
      maxStock: number | null;
      leadTimeDays: number;
    }> = [];

    for (const p of partsToSync) {
      const partNumber = normalizeExcelDigits(p.code);
      if (!partNumber || !p.name) continue;
      const normCat = normalizePartCategory(p.category, partNumber);
      const normUom = normalizePartUnit(p.unit, normCat);

      let uomId = uomIdMap.get(normUom);
      if (!uomId) {
        const uomRecord = await prisma.unitOfMeasure.upsert({
          where: { code: normUom },
          create: {
            id: `UNIT-${normUom}`,
            code: normUom,
            name: getUomFullLabelFa(normUom),
            symbol: normUom,
            isBase: normUom === 'KG' || normUom === 'PCS' || normUom === 'M',
            active: true,
          },
          update: {},
        });
        uomId = uomRecord.id;
        uomIdMap.set(normUom, uomId);
      }

      let materialId: string | null = null;
      const gradeStr = String(p.materialGrade || '').trim().toUpperCase();
      if (gradeStr) {
        const cleanedGrade = gradeStr.replace(/[^A-Z0-9_-]/g, '');
        const matCode = cleanedGrade
          ? `MAT-${cleanedGrade}`
          : `MAT-${Buffer.from(gradeStr).toString('hex').slice(0, 12).toUpperCase()}`;
        let cachedMatId = materialIdMap.get(matCode);
        if (!cachedMatId) {
          const matRecord = await prisma.material.upsert({
            where: { code: matCode },
            create: {
              code: matCode,
              name: `ورق فولادی گرید ${gradeStr}`,
              grade: gradeStr,
              active: true,
            },
            update: {
              grade: gradeStr,
              active: true,
            },
          });
          cachedMatId = matRecord.id;
          materialIdMap.set(matCode, cachedMatId);
        }
        materialId = cachedMatId;
      }

      const weightVal = Math.max(0, parseExcelNumber(p.weightPerUnitKg, normUom === 'KG' ? 1 : 0));
      const minSafetyStock = Math.max(0, parseExcelNumber(p.minStock, 0));
      const maxStockVal = p.maxStock != null && Number(p.maxStock) > 0 ? parseExcelNumber(p.maxStock, 0) : null;
      const thicknessVal = p.thicknessMm != null && Number(p.thicknessMm) > 0 ? parseExcelNumber(p.thicknessMm, 0) : null;
      const leadTimeVal = Math.max(1, Math.round(Number(p.leadTimeDays) || 1));

      preparedRows.push({
        partNumber,
        oldPartNumber: p.id ? codeRenameMap?.get(p.id) : undefined,
        idCandidate: p.id || undefined,
        supplierPartNumber: p.sapcoCode ? String(p.sapcoCode).trim() : null,
        name: String(p.name).trim(),
        category: normCat as any,
        carModel: p.carModel ? String(p.carModel).trim() : null,
        unitId: uomId,
        materialId,
        thicknessMm: thicknessVal,
        weightNetKg: weightVal,
        weightGrossKg: weightVal,
        minSafetyStock,
        maxStock: maxStockVal,
        leadTimeDays: leadTimeVal,
      });
    }

    // Validate no target partNumber collides with a different DB row
    for (const row of preparedRows) {
      const existingById = row.idCandidate ? dbPartById.get(row.idCandidate) : undefined;
      const existingByOld = row.oldPartNumber
        ? dbPartByExactCode.get(row.oldPartNumber) || dbPartByCode.get(row.oldPartNumber.toUpperCase())
        : undefined;
      const targetMatch = existingById || existingByOld;
      const collisionByNewCode = dbPartByExactCode.get(row.partNumber) || dbPartByCode.get(row.partNumber.toUpperCase());
      if (targetMatch && collisionByNewCode && collisionByNewCode.id !== targetMatch.id && collisionByNewCode.active) {
        return {
          attempted: true,
          syncedCount,
          error: `کد قطعه «${row.partNumber}» قبلاً در پایگاه داده به قطعه دیگری (${collisionByNewCode.id}) اختصاص داده شده است.`,
        };
      }
    }

    const activeTargetIds = new Set<string>();
    const activeTargetUpperCodes = new Set<string>(preparedRows.map(r => r.partNumber.toUpperCase()));

    // Batch update / upsert parts in chunks of 50 inside transactions for fast 1,461+ row sync
    const CHUNK_SIZE = 50;
    for (let i = 0; i < preparedRows.length; i += CHUNK_SIZE) {
      const chunk = preparedRows.slice(i, i + CHUNK_SIZE);
      const txResults = await prisma.$transaction(
        chunk.map(row => {
          const existingById = row.idCandidate ? dbPartById.get(row.idCandidate) : undefined;
          const existingByOld = row.oldPartNumber
            ? dbPartByExactCode.get(row.oldPartNumber) || dbPartByCode.get(row.oldPartNumber.toUpperCase())
            : undefined;
          const existingByCurrentCode =
            dbPartByExactCode.get(row.partNumber) || dbPartByCode.get(row.partNumber.toUpperCase());
          const existingRow = existingById || existingByOld || existingByCurrentCode;

          const updatePayload = {
            partNumber: row.partNumber,
            supplierPartNumber: row.supplierPartNumber,
            name: row.name,
            category: row.category,
            carModel: row.carModel,
            unitId: row.unitId,
            materialId: row.materialId,
            thicknessMm: row.thicknessMm,
            weightNetKg: row.weightNetKg,
            weightGrossKg: row.weightGrossKg,
            minSafetyStock: row.minSafetyStock,
            maxStock: row.maxStock,
            leadTimeDays: row.leadTimeDays,
            active: true,
          };

          if (existingRow) {
            return prisma.part.update({
              where: { id: existingRow.id },
              data: updatePayload,
              select: { id: true },
            });
          }

          return prisma.part.upsert({
            where: { partNumber: row.partNumber },
            create: {
              id: row.idCandidate && !dbPartById.has(row.idCandidate) ? row.idCandidate : undefined,
              partNumber: row.partNumber,
              supplierPartNumber: row.supplierPartNumber,
              name: row.name,
              category: row.category,
              carModel: row.carModel,
              unitId: row.unitId,
              materialId: row.materialId,
              thicknessMm: row.thicknessMm,
              weightNetKg: row.weightNetKg,
              weightGrossKg: row.weightGrossKg,
              scrapNormPercent: 0,
              minSafetyStock: row.minSafetyStock,
              maxStock: row.maxStock,
              leadTimeDays: row.leadTimeDays,
              active: true,
            },
            update: updatePayload,
            select: { id: true },
          });
        }),
      );
      for (const r of txResults) activeTargetIds.add(r.id);
      syncedCount += chunk.length;
    }

    if (options?.deactivateMissing) {
      const toDeactivateIds = existingDbParts
        .filter(
          row =>
            row.active &&
            !activeTargetIds.has(row.id) &&
            !activeTargetUpperCodes.has(row.partNumber.toUpperCase()),
        )
        .map(row => row.id);
      if (toDeactivateIds.length > 0) {
        const res = await prisma.part.updateMany({
          where: { id: { in: toDeactivateIds } },
          data: { active: false },
        });
        deactivatedCount = res.count;
      }
    }

    return { attempted: true, syncedCount, deactivatedCount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[KPIMS Sync] syncPartsToPostgres warning:', msg);
    return {
      attempted: true,
      syncedCount,
      deactivatedCount,
      skippedMissingSchema: isMissingRelationError(err),
      error: msg,
    };
  }
}

export async function syncContractsToPostgres(contractsToSync: SapcoContract[]): Promise<PostgresSyncResult> {
  if (!isDatabaseUrlConfigured() || !contractsToSync.length) return { attempted: false, syncedCount: 0 };
  let syncedCount = 0;
  try {
    const schema = await ensurePostgresSchemaReady();
    if (!schema.ready) {
      return { attempted: true, syncedCount: 0, skippedMissingSchema: true, error: schema.error };
    }
    const prisma = getPrismaClient();
    await syncCustomersToPostgres(customersStore);
    for (const c of contractsToSync) {
      const contractNumber = String(c.contractNumber || '').trim();
      if (!contractNumber) continue;
      const gradeStr = String(c.materialGrade || 'DC01A').trim().toUpperCase();
      const matCode = `MAT-${gradeStr.replace(/[^A-Z0-9_-]/g, '') || 'DC01A'}`;
      const matRecord = await prisma.material.upsert({
        where: { code: matCode },
        create: { code: matCode, name: `ورق فولادی ${gradeStr}`, grade: gradeStr, active: true },
        update: {},
      });
      const custRecord =
        (await prisma.customer.findFirst({
          where: { OR: [{ code: 'CUST-SAPCO' }, { name: { contains: c.customerName || 'ساپکو' } }] },
        })) ||
        (await prisma.customer.upsert({
          where: { code: 'CUST-SAPCO' },
          create: { id: 'CUST-SAPCO', code: 'CUST-SAPCO', name: c.customerName || 'ساپکو', active: true },
          update: {},
        }));

      await prisma.materialContract.upsert({
        where: { contractNumber },
        create: {
          id: c.id || `CNT-${contractNumber}`,
          contractNumber,
          title: c.title || `قرارداد ${contractNumber}`,
          supplierCustomerId: custRecord.id,
          materialId: matRecord.id,
          totalAllocatedWeightKg: Math.max(0, Number(c.allocatedWeightKg) || 0),
          receivedWeightKg: Math.max(0, Number(c.totalReceivedKg) || 0),
          startDate: c.startDate ? new Date(c.startDate) : new Date(),
          endDate: c.endDate ? new Date(c.endDate) : new Date(Date.now() + 180 * 86400000),
          status: (c.status as any) || 'ACTIVE',
        },
        update: {
          title: c.title || `قرارداد ${contractNumber}`,
          totalAllocatedWeightKg: Math.max(0, Number(c.allocatedWeightKg) || 0),
          receivedWeightKg: Math.max(0, Number(c.totalReceivedKg) || 0),
          status: (c.status as any) || 'ACTIVE',
        },
      });
      syncedCount++;
    }
    return { attempted: true, syncedCount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[KPIMS Sync] syncContractsToPostgres warning:', msg);
    return {
      attempted: true,
      syncedCount,
      skippedMissingSchema: isMissingRelationError(err),
      error: msg,
    };
  }
}

export async function syncCoilsToPostgres(coilsToSync: PhysicalCoil[]): Promise<PostgresSyncResult> {
  if (!isDatabaseUrlConfigured() || !coilsToSync.length) return { attempted: false, syncedCount: 0 };
  let syncedCount = 0;
  try {
    const schema = await ensurePostgresSchemaReady();
    if (!schema.ready) {
      return { attempted: true, syncedCount: 0, skippedMissingSchema: true, error: schema.error };
    }
    const prisma = getPrismaClient();
    await syncWarehousesToPostgres(warehousesStore);
    for (const c of coilsToSync) {
      const coilId = String(c.coilId || '').trim();
      const coilPackNumber = String(c.coilPackNumber || coilId).trim();
      if (!coilId || !coilPackNumber) continue;
      const gradeStr = String(c.materialGrade || 'DC01A').trim().toUpperCase();
      const matCode = `MAT-${gradeStr.replace(/[^A-Z0-9_-]/g, '') || 'DC01A'}`;
      const matRecord = await prisma.material.upsert({
        where: { code: matCode },
        create: { code: matCode, name: `ورق فولادی ${gradeStr}`, grade: gradeStr, active: true },
        update: {},
      });
      const whCode = String(c.warehouseId || 'WH-RAW').trim();
      const whRecord =
        (await prisma.warehouse.findFirst({ where: { OR: [{ id: whCode }, { code: whCode }] } })) ||
        (await prisma.warehouse.upsert({
          where: { code: 'WH-RAW' },
          create: { id: 'WH-RAW', code: 'WH-RAW', name: c.warehouseName || 'انبار مرکزی رول و ورق مواد اولیه', type: 'RAW_MATERIALS', active: true },
          update: {},
        }));
      const partRecord = c.partCode
        ? await prisma.part.findFirst({ where: { OR: [{ partNumber: c.partCode }, { id: c.partId }] } })
        : null;

      await prisma.physicalCoil.upsert({
        where: { coilId },
        create: {
          id: c.id || `COIL-${coilId}`,
          coilId,
          coilPackNumber,
          partId: partRecord?.id || null,
          materialId: matRecord.id,
          heatNumber: c.heatNumber || null,
          thicknessMm: Math.max(0.1, Number(c.thicknessMm) || 1.5),
          widthMm: Math.max(10, Number(c.widthMm) || 1000),
          originalWeightKg: Math.max(0.1, Number(c.originalWeightKg) || 1000),
          remainingWeightKg: Math.max(0, Number(c.remainingWeightKg) || 0),
          warehouseId: whRecord.id,
          ownership: (c.ownership as any) || 'SAPCO_SUPPLIER_OWNED',
          qualityStatus: (c.qualityStatus as any) || 'AVAILABLE',
          physicalStatus: (c.physicalStatus as any) || 'AVAILABLE',
          supplierName: c.supplierName || 'ساپکو',
          receiptDate: c.receiptDate ? new Date(c.receiptDate) : new Date(),
        },
        update: {
          partId: partRecord?.id || null,
          remainingWeightKg: Math.max(0, Number(c.remainingWeightKg) || 0),
          qualityStatus: (c.qualityStatus as any) || 'AVAILABLE',
          physicalStatus: (c.physicalStatus as any) || 'AVAILABLE',
        },
      });
      syncedCount++;
    }
    return { attempted: true, syncedCount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[KPIMS Sync] syncCoilsToPostgres warning:', msg);
    return {
      attempted: true,
      syncedCount,
      skippedMissingSchema: isMissingRelationError(err),
      error: msg,
    };
  }
}

const INVENTORY_DISK_PATH = path.resolve(process.cwd(), 'data', 'kpims-enterprise-db.json');

function writeInventoryDiskSnapshot(payload: any): void {
  try {
    const dir = path.dirname(INVENTORY_DISK_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(
      INVENTORY_DISK_PATH,
      JSON.stringify({ id: INVENTORY_APP_SNAPSHOT_ID, updatedAt: new Date().toISOString(), payload }),
      'utf-8'
    );
  } catch {
    // ignore disk write issues
  }
}

function readInventoryDiskSnapshot(): any | null {
  try {
    if (!fs.existsSync(INVENTORY_DISK_PATH)) return null;
    const raw = fs.readFileSync(INVENTORY_DISK_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed?.payload || null;
  } catch {
    return null;
  }
}

function applyHydratedInventoryPayload(payload: any): void {
  if (!payload || typeof payload !== 'object') return;
  if (Array.isArray(payload.parts)) {
    partsStore = uniqueParts(payload.parts);
  }
  if (Array.isArray(payload.units)) {
    unitsStore = payload.units;
  }
  if (Array.isArray(payload.warehouses)) {
    warehousesStore = payload.warehouses;
    WAREHOUSES_LIST.splice(0, WAREHOUSES_LIST.length, ...warehousesStore);
  }
  if (Array.isArray(payload.customers)) {
    customersStore = payload.customers;
  }
  if (Array.isArray(payload.machines)) {
    machinesStore = uniqueById(payload.machines);
  }
  if (Array.isArray(payload.routings)) {
    routingsStore = uniqueById(payload.routings);
  }
  if (Array.isArray(payload.dies)) {
    diesStore = uniqueById(payload.dies);
  }
  if (Array.isArray(payload.operators)) {
    operatorsStore = uniqueById(payload.operators);
  }
  if (Array.isArray(payload.halls)) {
    hallsStore = uniqueById(payload.halls);
  }
  if (Array.isArray(payload.processes)) {
    processesStore = payload.processes;
  }
  if (Array.isArray(payload.materialGrades)) {
    materialGradesStore = payload.materialGrades;
  }
  if (Array.isArray(payload.shifts)) {
    shiftsStore = payload.shifts;
  }
  if (Array.isArray(payload.carModels)) {
    carModelsStore = payload.carModels;
  }
  if (Array.isArray(payload.operations)) {
    operationsStore = payload.operations;
  }
  if (Array.isArray(payload.plans)) {
    plansStore = uniqueById(payload.plans);
  }
  if (Array.isArray(payload.coils)) {
    coilsStore = uniqueById(payload.coils);
  }
  if (Array.isArray(payload.advancedBoms)) {
    setAllBoms(payload.advancedBoms);
  }
  if (Array.isArray(payload.parallelFlows)) {
    setAllParallelFlows(payload.parallelFlows);
  }
  if (Array.isArray(payload.traceabilityTags)) {
    setAllTraceabilityTags(payload.traceabilityTags);
  }
  if (payload.vipParts && typeof payload.vipParts === 'object') {
    for (const key of Object.keys(serverVipPartsStore)) delete serverVipPartsStore[key];
    Object.assign(serverVipPartsStore, payload.vipParts);
  }
  if (Array.isArray(payload.physicalCoils)) {
    physicalCoilsStore.splice(0, physicalCoilsStore.length, ...payload.physicalCoils);
  }
  if (Array.isArray(payload.coilIssueRecords)) {
    coilIssueRecordsStore.splice(0, coilIssueRecordsStore.length, ...payload.coilIssueRecords);
  }
  if (Array.isArray(payload.contracts)) {
    contractsStore.splice(0, contractsStore.length, ...payload.contracts);
  }
  if (Array.isArray(payload.reservations)) {
    reservationsStore.splice(0, reservationsStore.length, ...payload.reservations);
  }
  if (Array.isArray(payload.inventoryDocuments)) {
    inventoryDocsStore.splice(0, inventoryDocsStore.length, ...payload.inventoryDocuments);
  }
  if (Array.isArray(payload.auditLogs)) {
    auditLogsStore.splice(0, auditLogsStore.length, ...payload.auditLogs);
  }
  if (payload.qcHolds && typeof payload.qcHolds === 'object') {
    for (const key of Object.keys(serverQcHoldStore)) delete serverQcHoldStore[key];
    Object.assign(serverQcHoldStore, payload.qcHolds);
  }
  if (Array.isArray(payload.purchaseRequisitions)) {
    mrpPurchaseRequisitionsStore.splice(0, mrpPurchaseRequisitionsStore.length, ...payload.purchaseRequisitions);
  }
  if (Array.isArray(payload.customerOrders)) {
    customerOrdersStore.splice(0, customerOrdersStore.length, ...payload.customerOrders);
  }
  if (Array.isArray(payload.planSuggestions)) {
    planSuggestionsStore.splice(0, planSuggestionsStore.length, ...payload.planSuggestions);
  } else if (planSuggestionsStore.length === 0) {
    planSuggestionsStore.push(...generateProductionPlanSuggestions());
  }
  if (payload.machineWorkloadHours && typeof payload.machineWorkloadHours === 'object') {
    for (const key of Object.keys(machineWorkloadHoursMap)) delete machineWorkloadHoursMap[key];
    Object.assign(machineWorkloadHoursMap, payload.machineWorkloadHours);
  }
  if (Array.isArray(payload.transactions)) {
    transactionsStore.splice(0, transactionsStore.length, ...payload.transactions);
  }
  if (Array.isArray(payload.maintenanceRequests)) {
    maintenanceRequestsStore = payload.maintenanceRequests;
  }
  if (Array.isArray(payload.pmPlans)) {
    pmPlansStore = payload.pmPlans;
  }
  if (Array.isArray(payload.spareParts)) {
    sparePartsStore = payload.spareParts;
  }
  if (payload.oeeConsumablesState) {
    hydrateOeeConsumablesSnapshot(payload.oeeConsumablesState);
  }
  if (Array.isArray(payload.productStructures)) {
    productStructuresStore = payload.productStructures;
  }
  if (Array.isArray(payload.fallbackPlanProposals)) {
    hydrateFallbackProposalsSnapshot(payload.fallbackPlanProposals);
  }
  if (payload.qualityManagementState) {
    hydrateQualityStateSnapshot(payload.qualityManagementState);
  }
}

export function buildInventoryAppStatePayload(): any {
  return JSON.parse(
    JSON.stringify({
      parts: partsStore,
      units: unitsStore,
      warehouses: warehousesStore,
      customers: customersStore,
      machines: machinesStore,
      routings: routingsStore,
      dies: diesStore,
      operators: operatorsStore,
      halls: hallsStore,
      processes: processesStore,
      materialGrades: materialGradesStore,
      shifts: shiftsStore,
      carModels: carModelsStore,
      operations: operationsStore,
      plans: plansStore,
      coils: coilsStore,
      advancedBoms: getAllBoms(),
      parallelFlows: getAllParallelFlows(),
      traceabilityTags: getAllTraceabilityTags(),
      vipParts: serverVipPartsStore,
      contracts: contractsStore,
      physicalCoils: physicalCoilsStore,
      coilIssueRecords: coilIssueRecordsStore,
      reservations: reservationsStore,
      inventoryDocuments: inventoryDocsStore,
      auditLogs: auditLogsStore,
      qcHolds: serverQcHoldStore,
      purchaseRequisitions: mrpPurchaseRequisitionsStore,
      customerOrders: customerOrdersStore,
      planSuggestions: planSuggestionsStore,
      machineWorkloadHours: machineWorkloadHoursMap,
      transactions: transactionsStore,
      maintenanceRequests: maintenanceRequestsStore,
      pmPlans: pmPlansStore,
      spareParts: sparePartsStore,
      oeeConsumablesState: exportOeeConsumablesSnapshot(),
      productStructures: productStructuresStore,
      fallbackPlanProposals: exportFallbackProposalsSnapshot(),
      qualityManagementState: exportQualityStateSnapshot(),
    })
  );
}

export function computeLocalSyncSnapshotInfo(): {
  inventoryPayload: any;
  wipPayload: ReturnType<typeof exportProductionWipSnapshotPayload>;
  counts: SyncEntityCounts;
  hash: string;
} {
  const inventoryPayload = buildInventoryAppStatePayload();
  const wipPayload = exportProductionWipSnapshotPayload();
  const counts: SyncEntityCounts = {
    parts: partsStore.length,
    contracts: contractsStore.length,
    coils: physicalCoilsStore.length,
    orders: customerOrdersStore.length,
    manufacturingOrders: manufacturingOrdersStore.length,
    inventoryDocs: inventoryDocsStore.length,
    transactions: transactionsStore.length,
    boms: getAllBoms().length,
    routings: routingsStore.length,
  };
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ inventory: inventoryPayload, wip: wipPayload }))
    .digest('hex')
    .slice(0, 24);
  return { inventoryPayload, wipPayload, counts, hash };
}

export async function persistInventoryAppState(): Promise<void> {
  const payload = buildInventoryAppStatePayload();

  // Always persist to durable local disk first so zero data is ever lost across restarts
  writeInventoryDiskSnapshot(payload);

  if (!isDatabaseUrlConfigured()) {
    return;
  }

  const prisma = getPrismaClient();
  const task = inventoryStateQueue.catch(() => undefined).then(async () => {
    try {
      await prisma.inventoryAppStateSnapshot.upsert({
        where: { id: INVENTORY_APP_SNAPSHOT_ID },
        create: { id: INVENTORY_APP_SNAPSHOT_ID, payload },
        update: { payload },
      });
    } catch {
      // Handled by durable disk snapshot
    }
  });
  inventoryStateQueue = task.then(() => undefined, () => undefined);
  await task;
}

export interface PartCascadeSummary {
  productStructuresUpdated: number;
  bomsUpdated: number;
  bomComponentsUpdated: number;
  parallelFlowsUpdated: number;
  traceabilityTagsUpdated: number;
  routingsUpdated: number;
  diesUpdated: number;
  plansUpdated: number;
  planningOrdersUpdated: number;
  planningSuggestionsUpdated: number;
  wipMosUpdated: number;
  wipTransfersUpdated: number;
  wipLogsUpdated: number;
  coilsUpdated: number;
  physicalCoilsUpdated: number;
  contractsUpdated: number;
  inventoryDocsUpdated: number;
  reservationsUpdated: number;
  transactionsUpdated: number;
  mrpRecordsUpdated: number;
  fallbackProposalsUpdated: number;
  embeddedSapPpUpdated: number;
  totalAffectedRecords: number;
}

function unitToFaLabel(unit?: string): string {
  if (unit === 'KG') return 'کیلوگرم';
  if (unit === 'PCS') return 'عدد';
  return unit || 'عدد';
}

function updateProductStructureSubNodesForPart(
  nodes: any[] | undefined,
  part: Part,
  oldCodeUpper: string,
  newCodeUpper: string
): number {
  if (!Array.isArray(nodes)) return 0;
  let count = 0;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const nodeCodeUpper = String(node.partCode || '').trim().toUpperCase();
    const matches =
      node.partId === part.id ||
      (oldCodeUpper !== '' && nodeCodeUpper === oldCodeUpper) ||
      nodeCodeUpper === newCodeUpper;
    if (matches) {
      if (node.partId !== part.id || node.partCode !== part.code || node.partName !== part.name) {
        node.partId = part.id;
        node.partCode = part.code;
        node.partName = part.name;
        if (part.unit) node.unit = unitToFaLabel(part.unit);
        count++;
      }
    }
    if (Array.isArray(node.subComponents) && node.subComponents.length > 0) {
      count += updateProductStructureSubNodesForPart(node.subComponents, part, oldCodeUpper, newCodeUpper);
    }
  }
  return count;
}

function reconcileProductStructureSubNodesWithCatalog(
  nodes: any[] | undefined,
  byId: Map<string, Part>,
  byCode: Map<string, Part>
): number {
  if (!Array.isArray(nodes)) return 0;
  let count = 0;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const matched =
      (node.partId ? byId.get(node.partId) : undefined) ||
      (node.partCode ? byCode.get(String(node.partCode).trim().toUpperCase()) : undefined);
    if (matched) {
      if (node.partId !== matched.id || node.partCode !== matched.code || node.partName !== matched.name) {
        node.partId = matched.id;
        node.partCode = matched.code;
        node.partName = matched.name;
        count++;
      }
    }
    if (Array.isArray(node.subComponents) && node.subComponents.length > 0) {
      count += reconcileProductStructureSubNodesWithCatalog(node.subComponents, byId, byCode);
    }
  }
  return count;
}

function replacePartTextReferences(
  text: string | undefined,
  oldCode?: string,
  newCode?: string,
  oldName?: string,
  newName?: string,
): string | undefined {
  if (!text) return text;
  let next = text;
  if (oldCode && newCode && oldCode !== newCode && next.includes(oldCode)) {
    next = next.split(oldCode).join(newCode);
  }
  if (oldName && newName && oldName !== newName && next.includes(oldName)) {
    next = next.split(oldName).join(newName);
  }
  return next;
}

export async function cascadePartUpdateAcrossSystem(params: {
  part: Part;
  oldCode?: string;
  oldName?: string;
  recordAuditLog?: boolean;
}): Promise<PartCascadeSummary> {
  const { part, oldCode, oldName, recordAuditLog = true } = params;
  const oldUpper = oldCode ? oldCode.trim().toUpperCase() : '';
  const newUpper = part.code.trim().toUpperCase();
  const now = new Date().toISOString();

  let productStructuresUpdated = 0;
  for (const ps of productStructuresStore) {
    if (!ps || typeof ps !== 'object') continue;
    let psTouched = false;
    const rootCodeUpper = String(ps.rootPartCode || '').trim().toUpperCase();
    const rootMatches =
      ps.rootPartId === part.id ||
      (oldUpper !== '' && rootCodeUpper === oldUpper) ||
      rootCodeUpper === newUpper;
    if (rootMatches) {
      if (
        ps.rootPartId !== part.id ||
        ps.rootPartCode !== part.code ||
        ps.rootPartName !== part.name ||
        (part.carModel && ps.carModel !== part.carModel)
      ) {
        ps.rootPartId = part.id;
        ps.rootPartCode = part.code;
        ps.rootPartName = part.name;
        if (part.carModel) ps.carModel = part.carModel;
        psTouched = true;
      }
    }
    if (ps.notes) {
      const nextPsNotes = replacePartTextReferences(ps.notes, oldCode, part.code, oldName, part.name);
      if (nextPsNotes !== ps.notes) {
        ps.notes = nextPsNotes;
        psTouched = true;
      }
    }
    const subChanges = updateProductStructureSubNodesForPart(ps.subComponents, part, oldUpper, newUpper);
    if (psTouched || subChanges > 0) {
      productStructuresUpdated += (psTouched ? 1 : 0) + subChanges;
    }
  }

  let routingsUpdated = 0;
  for (const rtg of routingsStore) {
    let touched = false;
    const rtgCodeUpper = String(rtg.partCode || '').trim().toUpperCase();
    const matches =
      rtg.partId === part.id ||
      (oldUpper !== '' && rtgCodeUpper === oldUpper) ||
      rtgCodeUpper === newUpper;
    if (matches && (rtg.partId !== part.id || rtg.partCode !== part.code || rtg.partName !== part.name)) {
      rtg.partId = part.id;
      rtg.partCode = part.code;
      rtg.partName = part.name;
      rtg.updatedAt = now;
      touched = true;
    }
    if (rtg.notes) {
      const nextRtgNotes = replacePartTextReferences(rtg.notes, oldCode, part.code, oldName, part.name);
      if (nextRtgNotes !== rtg.notes) {
        rtg.notes = nextRtgNotes;
        rtg.updatedAt = now;
        touched = true;
      }
    }
    for (const op of rtg.operations || []) {
      const sharedUpper = String(op.sharedPartCode || '').trim().toUpperCase();
      if (
        op.sharedPartId === part.id ||
        (oldUpper !== '' && sharedUpper === oldUpper) ||
        (sharedUpper !== '' && sharedUpper === newUpper)
      ) {
        if (op.sharedPartId !== part.id || op.sharedPartCode !== part.code || op.sharedPartName !== part.name) {
          op.sharedPartId = part.id;
          op.sharedPartCode = part.code;
          op.sharedPartName = part.name;
          touched = true;
        }
      }
      if (op.description) {
        const nextDesc = replacePartTextReferences(op.description, oldCode, part.code, oldName, part.name);
        if (nextDesc !== op.description) {
          op.description = nextDesc;
          touched = true;
        }
      }
      if (op.sharedOperationNotes) {
        const nextSharedNotes = replacePartTextReferences(
          op.sharedOperationNotes,
          oldCode,
          part.code,
          oldName,
          part.name,
        );
        if (nextSharedNotes !== op.sharedOperationNotes) {
          op.sharedOperationNotes = nextSharedNotes;
          touched = true;
        }
      }
    }
    if (touched) routingsUpdated++;
  }

  let diesUpdated = 0;
  for (const die of diesStore) {
    const dieCodeUpper = String(die.partCode || '').trim().toUpperCase();
    const matches =
      die.partId === part.id ||
      (oldUpper !== '' && dieCodeUpper === oldUpper) ||
      dieCodeUpper === newUpper;
    if (matches && (die.partId !== part.id || die.partCode !== part.code || die.partName !== part.name)) {
      die.partId = part.id;
      die.partCode = part.code;
      die.partName = part.name;
      diesUpdated++;
    }
  }

  let plansUpdated = 0;
  for (const plan of plansStore) {
    const planCodeUpper = String(plan.partCode || '').trim().toUpperCase();
    const matches =
      plan.partId === part.id ||
      (oldUpper !== '' && planCodeUpper === oldUpper) ||
      planCodeUpper === newUpper;
    if (matches && (plan.partId !== part.id || plan.partCode !== part.code || plan.partName !== part.name)) {
      plan.partId = part.id;
      plan.partCode = part.code;
      plan.partName = part.name;
      plansUpdated++;
    }
  }

  let coilsUpdated = 0;
  for (const coil of coilsStore) {
    let touched = false;
    const cCodeUpper = String(coil.partCode || '').trim().toUpperCase();
    const matches =
      coil.partId === part.id ||
      (oldUpper !== '' && cCodeUpper === oldUpper) ||
      cCodeUpper === newUpper;
    if (matches && (coil.partId !== part.id || coil.partCode !== part.code || coil.partName !== part.name)) {
      coil.partId = part.id;
      coil.partCode = part.code;
      coil.partName = part.name;
      if (part.materialGrade) coil.materialGrade = part.materialGrade;
      touched = true;
    }
    for (const batch of coil.linkedProductionBatches || []) {
      const bUpper = String(batch.partCode || '').trim().toUpperCase();
      if (
        batch.partId === part.id ||
        (oldUpper !== '' && bUpper === oldUpper) ||
        bUpper === newUpper
      ) {
        if (batch.partId !== part.id || batch.partCode !== part.code || batch.partName !== part.name) {
          batch.partId = part.id;
          batch.partCode = part.code;
          batch.partName = part.name;
          touched = true;
        }
      }
    }
    if (touched) coilsUpdated++;
  }

  let physicalCoilsUpdated = 0;
  for (const pCoil of physicalCoilsStore) {
    const pcUpper = String(pCoil.partCode || '').trim().toUpperCase();
    const matches =
      pCoil.partId === part.id ||
      (oldUpper !== '' && pcUpper === oldUpper) ||
      pcUpper === newUpper;
    if (matches && (pCoil.partId !== part.id || pCoil.partCode !== part.code || pCoil.partName !== part.name)) {
      pCoil.partId = part.id;
      pCoil.partCode = part.code;
      pCoil.partName = part.name;
      if (part.materialGrade) pCoil.materialGrade = part.materialGrade;
      pCoil.updatedAt = now;
      physicalCoilsUpdated++;
    }
  }

  let contractsUpdated = 0;
  for (const contract of contractsStore) {
    let cTouched = false;
    if (oldUpper && Array.isArray(contract.associatedPartCodes)) {
      const nextCodes = contract.associatedPartCodes.map(c =>
        String(c || '').trim().toUpperCase() === oldUpper ? part.code : c
      );
      if (nextCodes.some((c, i) => c !== contract.associatedPartCodes[i])) {
        contract.associatedPartCodes = nextCodes;
        cTouched = true;
      }
    }
    const anyContract = contract as any;
    if (oldUpper && Array.isArray(anyContract.applicablePartCodes)) {
      const nextApplicable = anyContract.applicablePartCodes.map((c: string) =>
        String(c || '').trim().toUpperCase() === oldUpper ? part.code : c
      );
      if (nextApplicable.some((c: string, i: number) => c !== anyContract.applicablePartCodes[i])) {
        anyContract.applicablePartCodes = nextApplicable;
        cTouched = true;
      }
    }
    for (const line of contract.commercialLines || []) {
      const lUpper = String(line.partCode || '').trim().toUpperCase();
      if (line.partId === part.id || (oldUpper !== '' && lUpper === oldUpper) || lUpper === newUpper) {
        if (line.partId !== part.id || line.partCode !== part.code || line.partName !== part.name) {
          line.partId = part.id;
          line.partCode = part.code;
          line.partName = part.name;
          cTouched = true;
        }
      }
    }
    if (cTouched) contractsUpdated++;
  }

  let inventoryDocsUpdated = 0;
  for (const doc of inventoryDocsStore) {
    let docTouched = false;
    for (const line of doc.lines || []) {
      const lUpper = String(line.partCode || '').trim().toUpperCase();
      if (line.partId === part.id || (oldUpper !== '' && lUpper === oldUpper) || lUpper === newUpper) {
        if (line.partId !== part.id || line.partCode !== part.code || line.partName !== part.name) {
          line.partId = part.id;
          line.partCode = part.code;
          line.partName = part.name;
          docTouched = true;
        }
      }
    }
    if (docTouched) {
      doc.updatedAt = now;
      inventoryDocsUpdated++;
    }
  }

  let reservationsUpdated = 0;
  for (const resv of reservationsStore) {
    const rUpper = String(resv.partCode || '').trim().toUpperCase();
    if (resv.partId === part.id || (oldUpper !== '' && rUpper === oldUpper) || rUpper === newUpper) {
      if (resv.partId !== part.id || resv.partCode !== part.code || resv.partName !== part.name) {
        resv.partId = part.id;
        resv.partCode = part.code;
        resv.partName = part.name;
        reservationsUpdated++;
      }
    }
  }

  let transactionsUpdated = 0;
  for (const tx of transactionsStore) {
    const tUpper = String(tx.partCode || '').trim().toUpperCase();
    if (tx.partId === part.id || (oldUpper !== '' && tUpper === oldUpper) || tUpper === newUpper) {
      if (tx.partId !== part.id || tx.partCode !== part.code || tx.partName !== part.name) {
        tx.partId = part.id;
        tx.partCode = part.code;
        tx.partName = part.name;
        transactionsUpdated++;
      }
    }
  }

  const bomRes = cascadePartUpdateInBomEngine({
    partId: part.id,
    newCode: part.code,
    newName: part.name,
    carModel: part.carModel,
    unit: part.unit,
    oldCode,
    oldName,
  });

  const planRes = cascadePartUpdateInPlanningEngine({
    partId: part.id,
    newCode: part.code,
    newName: part.name,
    carModel: part.carModel,
    oldCode,
  });

  const wipRes = cascadePartUpdateInWipEngine({
    partId: part.id,
    newCode: part.code,
    newName: part.name,
    oldCode,
    oldName,
  });

  const mrpRecordsUpdated = cascadePartUpdateInMrpEngine({
    partId: part.id,
    newCode: part.code,
    newName: part.name,
    materialGrade: part.materialGrade,
    oldCode,
  });

  const fallbackProposalsUpdated = cascadePartUpdateInFallbackProposals({
    partId: part.id,
    newCode: part.code,
    newName: part.name,
    oldCode,
  });

  const embeddedUpdated = syncPartToEmbeddedSapPpStore(part, oldCode, oldName) ? 1 : 0;

  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      const whereClause: any = oldCode
        ? { OR: [{ partId: part.id }, { partCode: oldCode }, { partCode: part.code }] }
        : { OR: [{ partId: part.id }, { partCode: part.code }] };
      await prisma.contractCommercialLine
        .updateMany({
          where: whereClause,
          data: { partCode: part.code, partName: part.name },
        })
        .catch(() => {});

      const itemWhereClause: any = oldCode
        ? { OR: [{ id: part.id }, { code: oldCode }, { code: part.code }] }
        : { OR: [{ id: part.id }, { code: part.code }] };
      await prisma.item
        .updateMany({
          where: itemWhereClause,
          data: {
            code: part.code,
            name: part.name,
            carModel: part.carModel || undefined,
            unit: part.unit,
          },
        })
        .catch(() => {});
    } catch {
      // ignore optional relational sync issue
    }
  }

  const totalAffectedRecords =
    productStructuresUpdated +
    bomRes.bomsUpdated +
    bomRes.componentsUpdated +
    bomRes.flowsUpdated +
    bomRes.tagsUpdated +
    routingsUpdated +
    diesUpdated +
    plansUpdated +
    planRes.ordersUpdated +
    planRes.suggestionsUpdated +
    wipRes.mosUpdated +
    wipRes.transfersUpdated +
    wipRes.logsUpdated +
    coilsUpdated +
    physicalCoilsUpdated +
    contractsUpdated +
    inventoryDocsUpdated +
    reservationsUpdated +
    transactionsUpdated +
    mrpRecordsUpdated +
    fallbackProposalsUpdated +
    embeddedUpdated;

  if (recordAuditLog && (oldCode !== part.code || oldName !== part.name || totalAffectedRecords > 0)) {
    auditLogsStore.unshift({
      id: `AUD-CASCADE-${Date.now()}`,
      action: 'MASTER_DATA_CASCADE_UPDATE',
      entityName: 'Part',
      entityId: part.id,
      user: { uid: 'SYSTEM', displayName: 'موتور یکپارچه‌سازی Master Data' },
      details: `تغییر اطلاعات پایه کالا (${oldCode || part.code} -> ${part.code} | ${oldName || part.name} -> ${part.name}) در ${totalAffectedRecords} رکورد وابسته (BOM، ساختار درختی، مسیر تولید، دستورات کار و اسناد انبار) اعمال گردید.`,
      timestamp: now,
    });
  }

  return {
    productStructuresUpdated,
    bomsUpdated: bomRes.bomsUpdated,
    bomComponentsUpdated: bomRes.componentsUpdated,
    parallelFlowsUpdated: bomRes.flowsUpdated,
    traceabilityTagsUpdated: bomRes.tagsUpdated,
    routingsUpdated,
    diesUpdated,
    plansUpdated,
    planningOrdersUpdated: planRes.ordersUpdated,
    planningSuggestionsUpdated: planRes.suggestionsUpdated,
    wipMosUpdated: wipRes.mosUpdated,
    wipTransfersUpdated: wipRes.transfersUpdated,
    wipLogsUpdated: wipRes.logsUpdated,
    coilsUpdated,
    physicalCoilsUpdated,
    contractsUpdated,
    inventoryDocsUpdated,
    reservationsUpdated,
    transactionsUpdated,
    mrpRecordsUpdated,
    fallbackProposalsUpdated,
    embeddedSapPpUpdated: embeddedUpdated,
    totalAffectedRecords,
  };
}

export function reconcileAllPartReferencesFromCatalog(): { totalUpdated: number } {
  if (!partsStore.length) return { totalUpdated: 0 };
  const byId = new Map(partsStore.map(p => [p.id, p]));
  const byCode = new Map(partsStore.map(p => [String(p.code || '').trim().toUpperCase(), p]));
  let totalUpdated = 0;

  for (const ps of productStructuresStore) {
    if (!ps || typeof ps !== 'object') continue;
    const rootPart =
      (ps.rootPartId ? byId.get(ps.rootPartId) : undefined) ||
      (ps.rootPartCode ? byCode.get(String(ps.rootPartCode).trim().toUpperCase()) : undefined);
    if (rootPart) {
      if (ps.rootPartId !== rootPart.id || ps.rootPartCode !== rootPart.code || ps.rootPartName !== rootPart.name) {
        ps.rootPartId = rootPart.id;
        ps.rootPartCode = rootPart.code;
        ps.rootPartName = rootPart.name;
        if (rootPart.carModel) ps.carModel = rootPart.carModel;
        totalUpdated++;
      }
    }
    totalUpdated += reconcileProductStructureSubNodesWithCatalog(ps.subComponents, byId, byCode);
  }

  for (const rtg of routingsStore) {
    const part = byId.get(rtg.partId) || byCode.get(String(rtg.partCode || '').trim().toUpperCase());
    if (part && (rtg.partId !== part.id || rtg.partCode !== part.code || rtg.partName !== part.name)) {
      rtg.partId = part.id;
      rtg.partCode = part.code;
      rtg.partName = part.name;
      totalUpdated++;
    }
    for (const op of rtg.operations || []) {
      const sp =
        (op.sharedPartId ? byId.get(op.sharedPartId) : undefined) ||
        (op.sharedPartCode ? byCode.get(String(op.sharedPartCode).trim().toUpperCase()) : undefined);
      if (sp && (op.sharedPartId !== sp.id || op.sharedPartCode !== sp.code || op.sharedPartName !== sp.name)) {
        op.sharedPartId = sp.id;
        op.sharedPartCode = sp.code;
        op.sharedPartName = sp.name;
        totalUpdated++;
      }
    }
  }

  for (const die of diesStore) {
    const part = byId.get(die.partId) || byCode.get(String(die.partCode || '').trim().toUpperCase());
    if (part && (die.partId !== part.id || die.partCode !== part.code || die.partName !== part.name)) {
      die.partId = part.id;
      die.partCode = part.code;
      die.partName = part.name;
      totalUpdated++;
    }
  }

  for (const plan of plansStore) {
    const part = byId.get(plan.partId) || byCode.get(String(plan.partCode || '').trim().toUpperCase());
    if (part && (plan.partId !== part.id || plan.partCode !== part.code || plan.partName !== part.name)) {
      plan.partId = part.id;
      plan.partCode = part.code;
      plan.partName = part.name;
      totalUpdated++;
    }
  }

  for (const coil of coilsStore) {
    const part = byId.get(coil.partId) || byCode.get(String(coil.partCode || '').trim().toUpperCase());
    if (part && (coil.partId !== part.id || coil.partCode !== part.code || coil.partName !== part.name)) {
      coil.partId = part.id;
      coil.partCode = part.code;
      coil.partName = part.name;
      totalUpdated++;
    }
    for (const batch of coil.linkedProductionBatches || []) {
      const bPart =
        (batch.partId ? byId.get(batch.partId) : undefined) ||
        byCode.get(String(batch.partCode || '').trim().toUpperCase());
      if (bPart && (batch.partId !== bPart.id || batch.partCode !== bPart.code || batch.partName !== bPart.name)) {
        batch.partId = bPart.id;
        batch.partCode = bPart.code;
        batch.partName = bPart.name;
        totalUpdated++;
      }
    }
  }

  for (const pCoil of physicalCoilsStore) {
    const part =
      (pCoil.partId ? byId.get(pCoil.partId) : undefined) ||
      (pCoil.partCode ? byCode.get(String(pCoil.partCode).trim().toUpperCase()) : undefined);
    if (part && (pCoil.partId !== part.id || pCoil.partCode !== part.code || pCoil.partName !== part.name)) {
      pCoil.partId = part.id;
      pCoil.partCode = part.code;
      pCoil.partName = part.name;
      totalUpdated++;
    }
  }

  for (const contract of contractsStore) {
    for (const line of contract.commercialLines || []) {
      const part =
        (line.partId ? byId.get(line.partId) : undefined) ||
        byCode.get(String(line.partCode || '').trim().toUpperCase());
      if (part && (line.partId !== part.id || line.partCode !== part.code || line.partName !== part.name)) {
        line.partId = part.id;
        line.partCode = part.code;
        line.partName = part.name;
        totalUpdated++;
      }
    }
  }

  for (const doc of inventoryDocsStore) {
    for (const line of doc.lines || []) {
      const part = byId.get(line.partId) || byCode.get(String(line.partCode || '').trim().toUpperCase());
      if (part && (line.partId !== part.id || line.partCode !== part.code || line.partName !== part.name)) {
        line.partId = part.id;
        line.partCode = part.code;
        line.partName = part.name;
        totalUpdated++;
      }
    }
  }

  for (const resv of reservationsStore) {
    const part = byId.get(resv.partId) || byCode.get(String(resv.partCode || '').trim().toUpperCase());
    if (part && (resv.partId !== part.id || resv.partCode !== part.code || resv.partName !== part.name)) {
      resv.partId = part.id;
      resv.partCode = part.code;
      resv.partName = part.name;
      totalUpdated++;
    }
  }

  for (const tx of transactionsStore) {
    const part = byId.get(tx.partId) || byCode.get(String(tx.partCode || '').trim().toUpperCase());
    if (part && (tx.partId !== part.id || tx.partCode !== part.code || tx.partName !== part.name)) {
      tx.partId = part.id;
      tx.partCode = part.code;
      tx.partName = part.name;
      totalUpdated++;
    }
  }

  totalUpdated += reconcileBomEngineWithParts(partsStore);
  totalUpdated += reconcilePlanningEngineWithParts(partsStore);
  totalUpdated += reconcileWipEngineWithParts(partsStore);
  totalUpdated += reconcileMrpEngineWithParts(partsStore);
  totalUpdated += reconcileFallbackProposalsWithParts(partsStore);
  totalUpdated += reconcileEmbeddedSapPpItems(partsStore);

  return { totalUpdated };
}

export async function loadInventoryAppState(): Promise<void> {
  // 1. Hydrate from durable disk snapshot immediately
  const diskPayload = readInventoryDiskSnapshot();
  if (diskPayload) {
    applyHydratedInventoryPayload(diskPayload);
  }

  if (!isDatabaseUrlConfigured()) {
    const healed = reconcileAllPartReferencesFromCatalog();
    if (!diskPayload || healed.totalUpdated > 0) {
      await persistInventoryAppState();
      if (healed.totalUpdated > 0) {
        await persistProductionWipState();
      }
    }
    return;
  }

  try {
    const prisma = getPrismaClient();
    const snapshot = await prisma.inventoryAppStateSnapshot.findUnique({
      where: { id: INVENTORY_APP_SNAPSHOT_ID },
    }).catch(() => null);

    if (snapshot && snapshot.payload) {
      applyHydratedInventoryPayload(snapshot.payload);
      writeInventoryDiskSnapshot(snapshot.payload);
    } else {
      await syncUnitsToPostgres(unitsStore);
      await syncWarehousesToPostgres(warehousesStore);
      await syncCustomersToPostgres(customersStore);
      await syncPartsToPostgres(partsStore);
      await syncContractsToPostgres(contractsStore);
      await syncCoilsToPostgres(physicalCoilsStore);
      await persistInventoryAppState();
    }

    const snapshotUpdatedMs = snapshot?.updatedAt ? new Date(snapshot.updatedAt).getTime() : 0;
    const snapshotHasParts = Boolean(snapshot?.payload && Array.isArray((snapshot.payload as any).parts));

    let dbParts = await prisma.part.findMany({
      where: { active: true },
      include: { unit: true, material: true },
      orderBy: { partNumber: 'asc' },
    }).catch(() => [] as any[]);
    if (dbParts.length === 0 && partsStore.length > 0) {
      await syncPartsToPostgres(partsStore, undefined, { deactivateMissing: true });
      dbParts = await prisma.part.findMany({
        where: { active: true },
        include: { unit: true, material: true },
        orderBy: { partNumber: 'asc' },
      }).catch(() => [] as any[]);
    }

    const inactiveDbParts = snapshotHasParts
      ? await prisma.part.findMany({
          where: { active: false },
          select: { id: true, partNumber: true, updatedAt: true },
        }).catch(() => [] as Array<{ id: string; partNumber: string; updatedAt: Date }>)
      : [];

    if (dbParts.length > 0) {
      const existingById = new Map(partsStore.map(p => [p.id, p]));
      const existingByCode = new Map(partsStore.map(p => [p.code.toUpperCase(), p]));
      const mergedById = new Map<string, Part>();
      for (const p of partsStore) mergedById.set(p.id, p);

      // Apply explicit SQL deactivations newer than snapshot
      if (snapshotHasParts && inactiveDbParts.length > 0) {
        const deactivatedKeys = new Set<string>();
        for (const inact of inactiveDbParts) {
          const inactMs = inact.updatedAt ? new Date(inact.updatedAt).getTime() : 0;
          if (inactMs > snapshotUpdatedMs + 1500) {
            deactivatedKeys.add(inact.id);
            deactivatedKeys.add(inact.partNumber.toUpperCase());
          }
        }
        if (deactivatedKeys.size > 0) {
          for (const [k, part] of mergedById.entries()) {
            if (deactivatedKeys.has(part.id) || deactivatedKeys.has(part.code.toUpperCase())) {
              mergedById.delete(k);
            }
          }
        }
      }

      for (const dbPart of dbParts) {
        const codeKey = dbPart.partNumber.toUpperCase();
        const existing = existingById.get(dbPart.id) || existingByCode.get(codeKey);
        const dbPartUpdatedMs = dbPart.updatedAt ? new Date(dbPart.updatedAt).getTime() : 0;

        // If snapshot exists, never let older stale relational rows resurrect deleted parts or overwrite newer snapshot edits
        if (snapshotHasParts) {
          if (!existing && dbPartUpdatedMs <= snapshotUpdatedMs + 1500) {
            continue;
          }
          if (existing && dbPartUpdatedMs <= snapshotUpdatedMs + 1500) {
            continue;
          }
        }

        const template =
          existing ||
          INITIAL_PARTS.find(part => part.id === dbPart.id || part.code.toUpperCase() === codeKey);
        const resolvedId = template?.id || dbPart.id;
        const vip = Boolean(template?.isVIP ?? template?.isPinned ?? serverVipPartsStore[resolvedId] ?? serverVipPartsStore[dbPart.id] ?? serverVipPartsStore[dbPart.partNumber]);
        mergedById.set(resolvedId, {
          ...(template || {}),
          id: resolvedId,
          code: dbPart.partNumber,
          name: dbPart.name,
          category: normalizePartCategory(dbPart.category, dbPart.partNumber),
          unit: normalizePartUnit(dbPart.unit?.code, normalizePartCategory(dbPart.category, dbPart.partNumber)),
          weightPerUnitKg: Number(dbPart.weightNetKg) || template?.weightPerUnitKg || 1,
          sapcoCode: dbPart.supplierPartNumber || template?.sapcoCode,
          carModel: dbPart.carModel || template?.carModel || undefined,
          thicknessMm: dbPart.thicknessMm == null ? template?.thicknessMm : Number(dbPart.thicknessMm),
          materialGrade: dbPart.material?.grade || template?.materialGrade || undefined,
          minStock: Number(dbPart.minSafetyStock) || template?.minStock || 0,
          maxStock: dbPart.maxStock == null ? template?.maxStock : Number(dbPart.maxStock),
          leadTimeDays: dbPart.leadTimeDays ?? template?.leadTimeDays,
          isVIP: vip,
          isPinned: vip,
          isDemo: false,
        } as Part);
      }
      partsStore = uniqueParts(Array.from(mergedById.values()));
    }

    const [dbPhysicalCoils, dbCoilIssueRecords] = await Promise.all([
      prisma.physicalCoil.findMany({
        include: {
          part: { select: { id: true, partNumber: true, name: true } },
          material: { select: { grade: true } },
          warehouse: { select: { id: true, code: true, name: true } },
          warehouseLocation: { select: { code: true } },
          contractAllocations: {
            include: { contract: { select: { id: true, contractNumber: true } } },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { receiptDate: 'asc' },
      }),
      prisma.coilIssueReturnRecord.findMany({
        include: {
          coil: { select: { coilId: true } },
          contract: { select: { id: true, contractNumber: true } },
          part: { select: { partNumber: true, name: true } },
          manufacturingOrder: { select: { moNumber: true } },
          productionOperation: { select: { stepNumber: true } },
        },
        orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
      }),
    ]);

    if (isDatabaseUrlConfigured() && dbPhysicalCoils.length > 0) {
      physicalCoilsStore.splice(0, physicalCoilsStore.length, ...dbPhysicalCoils.map((row: any) => {
        const appPart = partsStore.find(part => part.code === row.part?.partNumber);
        return {
          id: row.id,
          coilId: row.coilId,
          coilPackNumber: row.coilPackNumber,
          partId: appPart?.id || row.partId || '',
          partCode: row.part?.partNumber || '',
          partName: row.part?.name || '',
          materialGrade: row.material?.grade || '',
          heatNumber: row.heatNumber || '',
          thicknessMm: Number(row.thicknessMm),
          widthMm: Number(row.widthMm),
          originalWeightKg: Number(row.originalWeightKg),
          remainingWeightKg: Number(row.remainingWeightKg),
          warehouseId: row.warehouseId,
          warehouseName: row.warehouse?.name || '',
          warehouseLocationCode: row.warehouseLocation?.code || '',
          ownership: row.ownership,
          qualityStatus: row.qualityStatus,
          physicalStatus: row.physicalStatus,
          supplierName: row.supplierName || '',
          receiptDate: row.receiptDate.toISOString(),
          allocations: row.contractAllocations.map((allocation: any) => ({
            contractId: allocation.contractId,
            contractNumber: allocation.contract?.contractNumber || allocation.contractId,
            coilId: row.id,
            allocatedWeightKg: Number(allocation.allocatedWeightKg),
            ownership: allocation.ownership,
            notes: allocation.notes || undefined,
          })),
        } as PhysicalCoil;
      }));
    }

    if (isDatabaseUrlConfigured() && dbCoilIssueRecords.length > 0) {
      coilIssueRecordsStore.splice(0, coilIssueRecordsStore.length, ...dbCoilIssueRecords.map((row: any) => ({
        id: row.id,
        coilId: row.coilId,
        manufacturingOrderId: row.manufacturingOrder?.moNumber || row.manufacturingOrderId || '',
        documentNumber: row.documentNumber,
        issuedWeightKg: Number(row.issuedWeightKg),
        consumedWeightKg: Number(row.consumedWeightKg),
        returnedWeightKg: Number(row.returnedWeightKg),
        outstandingWeightKg: Number(row.outstandingWeightKg),
        varianceWeightKg: Number(row.varianceWeightKg),
        scrappedKg: Number(row.varianceWeightKg),
        status: row.status,
        issuedAt: row.issuedAt.toISOString(),
        returnedAt: row.returnedAt?.toISOString(),
        notes: row.notes || undefined,
        contractId: row.contractId || undefined,
        contractNumber: row.contract?.contractNumber || undefined,
        partCode: row.part?.partNumber || undefined,
        partName: row.part?.name || undefined,
        operationStep: row.productionOperation?.stepNumber,
        operationName: row.productionOperation?.operation?.name,
        plannedMachine: row.productionOperation?.plannedMachine ? `${row.productionOperation.plannedMachine.code} - ${row.productionOperation.plannedMachine.name}` : undefined,
      } as CoilIssueReturnRecord)));
    }

    const dbDocuments = await prisma.inventoryDocument.findMany({
      where: { postingStatus: 'POSTED' },
      include: {
        warehouse: true,
        targetWarehouse: true,
        createdByUser: true,
        lines: {
          include: {
            part: true,
            unit: true,
            materialLot: true,
            location: true,
            targetLocation: true,
          },
          orderBy: { lineNumber: 'asc' },
        },
      },
      orderBy: { documentDate: 'asc' },
    });

    if (dbDocuments.length || process.env.NODE_ENV === 'production') {
      const mappedDatabaseDocuments = dbDocuments.map(dbDoc => {
        const lines: InventoryDocumentLine[] = dbDoc.lines.map(line => {
          const appPart = partsStore.find(part => part.code === line.part.partNumber);
          return {
            id: line.id,
            documentId: dbDoc.id,
            lineNumber: line.lineNumber,
            partId: appPart?.id || line.partId,
            partCode: line.part.partNumber,
            partName: line.part.name,
            materialLotId: line.materialLot?.lotNumber,
            lotNumber: line.materialLot?.lotNumber,
            heatNumber: line.materialLot?.heatNumber || undefined,
            ownership: line.ownership as StockOwnership,
            contractId: line.contractId || undefined,
            contractNumber: line.contractNumber || undefined,
            locationCode: line.location?.code,
            targetLocationCode: line.targetLocation?.code,
            quantity: Number(line.quantity),
            unit: line.unit.code as InventoryDocumentLine['unit'],
            quantityKg: Number(line.weightKg),
            qualityStatus: line.qualityStatus as StockQualityStatus,
            unitCost: line.unitCost == null ? undefined : Number(line.unitCost),
            notes: line.notes || undefined,
          };
        });
        const firstLine = lines[0];
        const dbType = dbDoc.documentType;
        let documentType: InventoryDocType;
        if (dbType === 'RECEIPT') {
          documentType = firstLine?.partCode && partsStore.find(p => p.code === firstLine.partCode)?.category === 'FINISHED_GOOD'
            ? 'RECEIPT_FINISHED_GOODS'
            : 'RECEIPT_RAW_MATERIAL';
        } else if (dbType === 'ISSUE') {
          documentType = dbDoc.referenceNumber?.startsWith('SO-') ? 'DELIVERY_CUSTOMER' : 'ISSUE_RAW_MATERIAL';
        } else if (dbType === 'WIP_TRANSFER') {
          documentType = 'TRANSFER';
        } else if (dbType === 'INITIAL_BALANCE') {
          documentType = 'OPENING_BALANCE';
        } else if (dbType === 'RETURN') {
          documentType = 'REVERSAL';
        } else {
          documentType = 'ADJUSTMENT';
        }

        return {
          id: dbDoc.id,
          documentNumber: dbDoc.documentNumber,
          documentType,
          documentDate: dbDoc.documentDate.toISOString(),
          documentStatus: dbDoc.documentStatus as InventoryDocument['documentStatus'],
          postingStatus: dbDoc.postingStatus as InventoryDocument['postingStatus'],
          warehouseId: dbDoc.warehouse.code,
          warehouseName: dbDoc.warehouse.name,
          targetWarehouseId: dbDoc.targetWarehouse?.code,
          targetWarehouseName: dbDoc.targetWarehouse?.name,
          ownership: firstLine?.ownership || 'COMPANY_OWNED',
          contractId: firstLine?.contractId,
          contractNumber: firstLine?.contractNumber,
          referenceType: dbDoc.referenceType || undefined,
          referenceNumber: dbDoc.referenceNumber || undefined,
          reversalOfDocumentId: dbDoc.reversalOfId || undefined,
          adjustmentReason: dbDoc.notes || undefined,
          auditNote: dbDoc.notes || undefined,
          lines,
          totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
          totalWeightKg: lines.reduce((sum, line) => sum + line.quantityKg, 0),
          createdByUid: dbDoc.createdByUser.username,
          createdByName: dbDoc.createdByUser.fullName,
          postedAt: dbDoc.postedAt?.toISOString(),
          createdAt: dbDoc.createdAt.toISOString(),
          updatedAt: dbDoc.updatedAt.toISOString(),
        };
      });
      const documentsByNumber = new Map(inventoryDocsStore.map(doc => [doc.documentNumber, doc]));
      for (const doc of mappedDatabaseDocuments) documentsByNumber.set(doc.documentNumber, doc);
      inventoryDocsStore.splice(0, inventoryDocsStore.length, ...documentsByNumber.values());
    }

    const dbReservations = await prisma.inventoryReservation.findMany({
      include: { part: { include: { unit: true } }, warehouse: true, materialLot: true, reservedForMO: true, reservedForCO: true },
      orderBy: { createdAt: 'asc' },
    });
    if (dbReservations.length) {
      reservationsStore.splice(0, reservationsStore.length, ...dbReservations.map(row => {
        const appPart = partsStore.find(part => part.code === row.part.partNumber);
        return {
          id: row.id,
          reservationNumber: row.reservationNumber,
          partId: appPart?.id || row.partId,
          partCode: row.part.partNumber,
          partName: row.part.name,
          warehouseId: row.warehouse.code,
          warehouseName: row.warehouse.name,
          materialLotId: row.materialLot?.lotNumber,
          lotNumber: row.materialLot?.lotNumber,
          ownership: 'COMPANY_OWNED' as InventoryReservation['ownership'],
          reservedFor: row.reservedForMO?.moNumber || row.reservedForCO?.orderNumber || 'سفارش نامشخص',
          quantity: Number(row.quantity),
          quantityKg: Number(row.weightKg),
          unit: row.part.unit.code as InventoryReservation['unit'],
          status: row.status as InventoryReservation['status'],
          validUntil: row.validUntil?.toISOString(),
          createdAt: row.createdAt.toISOString(),
        };
      }));
    } else if (process.env.NODE_ENV === 'production' && !snapshot) {
      reservationsStore.splice(0);
    }

    const dbAudit = await prisma.auditLog.findMany({
      include: { user: true },
      orderBy: { timestamp: 'desc' },
      take: 1000,
    });
    if (dbAudit.length || process.env.NODE_ENV === 'production') {
      const databaseAudit = dbAudit.map(row => ({
        id: row.id,
        action: row.action,
        entityName: row.entityName,
        entityId: row.entityId,
        user: { uid: row.user?.username || 'system', displayName: row.user?.fullName || 'سیستم' },
        details: JSON.stringify(row.newValues || row.oldValues || {}),
        timestamp: row.timestamp.toISOString(),
      }));
      const auditById = new Map(auditLogsStore.map(row => [row.id, row]));
      for (const row of databaseAudit) auditById.set(row.id, row);
      auditLogsStore.splice(0, auditLogsStore.length, ...auditById.values());
    }

    const healed = reconcileAllPartReferencesFromCatalog();
    if (healed.totalUpdated > 0) {
      await persistInventoryAppState();
      await persistProductionWipState();
    }
  } catch {
    reconcileAllPartReferencesFromCatalog();
    // Fallback to durable disk snapshot already hydrated
  }
}

let wipMutationQueue: Promise<unknown> = Promise.resolve();

async function executePersistentWipMutation<T extends { success: boolean }>(mutation: () => T, persist?: (result: T) => Promise<void>): Promise<T> {
  const task = wipMutationQueue.catch(() => undefined).then(async () => {
    const clone = <V>(value: V): V => JSON.parse(JSON.stringify(value)) as V;
    const previousOrders = clone(manufacturingOrdersStore);
    const previousTransfers = clone(wipTransfersStore);
    const previousLogs = clone(productionLogsStore);
    const result = mutation();
    if (!result.success) return result;

    try {
      if (persist) await persist(result);
      else await persistProductionWipState();
      return result;
    } catch (error) {
      manufacturingOrdersStore.splice(0, manufacturingOrdersStore.length, ...previousOrders);
      wipTransfersStore.splice(0, wipTransfersStore.length, ...previousTransfers);
      productionLogsStore.splice(0, productionLogsStore.length, ...previousLogs);
      if (error instanceof Error && error.message.includes('WIP_SNAPSHOT_VERSION_CONFLICT')) {
        // Refresh this process from the winning server's committed version before accepting another mutation.
        await loadProductionWipState();
      }
      throw error;
    }
  });

  wipMutationQueue = task.then(() => undefined, () => undefined);
  return task;
}

export const apiRouter = Router();

const VALID_RBAC_ROLES = new Set([
  'ADMIN',
  'PRODUCTION_MANAGER',
  'WAREHOUSE_KEEPER',
  'LINE_SUPERVISOR',
  'QC_INSPECTOR',
]);

function assertAuthorizedRole(
  req: Request,
  res: Response,
  allowedRoles: string[],
  actionLabelFa: string
): boolean {
  const rawRole = String(
    req.header('x-kpims-role') || req.body?.userRole || req.body?.user?.role || ''
  )
    .trim()
    .toUpperCase();
  if (!rawRole || !VALID_RBAC_ROLES.has(rawRole)) {
    return true; // Preserve compatibility for headless/CLI scripts without a browser role header
  }
  if (allowedRoles.includes(rawRole)) {
    return true;
  }
  res.status(403).json({
    success: false,
    error: `عدم مجوز دسترسی (403 Forbidden): نقش «${rawRole}» مجاز به اجرای عملیات «${actionLabelFa}» نیست.`,
  });
  return false;
}

function assertStrictAdminRole(
  req: Request,
  res: Response,
  actionLabelFa: string
): boolean {
  const rawRole = String(
    req.header('x-kpims-role') ||
      req.header('x-erp-role') ||
      req.body?.userRole ||
      req.body?.user?.role ||
      ''
  )
    .trim()
    .toUpperCase();
  if (rawRole === 'ADMIN') {
    return true;
  }
  res.status(403).json({
    success: false,
    error: `عدم مجوز دسترسی (403 Forbidden): عملیات «${actionLabelFa}» فقط برای مدیر سیستم (ADMIN) مجاز است (نقش فعلی: ${rawRole || 'نامشخص'}).`,
  });
  return false;
}

function syncErpRuntimeStores() {
  partsStore = uniqueParts(partsStore);
  machinesStore = uniqueById(machinesStore);
  routingsStore = uniqueById(routingsStore);
  diesStore = uniqueById(diesStore);
  coilsStore = uniqueById(coilsStore);

  if (INITIAL_PARTS !== partsStore) {
    INITIAL_PARTS.splice(0, INITIAL_PARTS.length, ...partsStore);
  }
  if (INITIAL_MACHINES !== machinesStore) {
    INITIAL_MACHINES.splice(0, INITIAL_MACHINES.length, ...machinesStore);
  }
  if (INITIAL_ROUTINGS !== routingsStore) {
    INITIAL_ROUTINGS.splice(0, INITIAL_ROUTINGS.length, ...routingsStore);
  }
  if (INITIAL_DIES_MOLDS !== diesStore) {
    INITIAL_DIES_MOLDS.splice(0, INITIAL_DIES_MOLDS.length, ...diesStore);
  }
  if (INITIAL_SAPCO_COILS !== coilsStore) {
    INITIAL_SAPCO_COILS.splice(0, INITIAL_SAPCO_COILS.length, ...coilsStore);
  }
  if (INITIAL_INVENTORY_DOCUMENTS !== inventoryDocsStore) {
    INITIAL_INVENTORY_DOCUMENTS.splice(0, INITIAL_INVENTORY_DOCUMENTS.length, ...inventoryDocsStore);
  }
  if (INITIAL_SAPCO_CONTRACTS !== contractsStore) {
    INITIAL_SAPCO_CONTRACTS.splice(0, INITIAL_SAPCO_CONTRACTS.length, ...contractsStore);
  }
  if (INITIAL_INVENTORY_RESERVATIONS !== reservationsStore) {
    INITIAL_INVENTORY_RESERVATIONS.splice(0, INITIAL_INVENTORY_RESERVATIONS.length, ...reservationsStore);
  }
}

// Initial sync at startup; subsequent syncs only run on mutating requests (not read-only GETs)
let runtimeStoresInitialized = false;
apiRouter.use((req, res, next) => {
  if (!runtimeStoresInitialized) {
    runtimeStoresInitialized = true;
    syncErpRuntimeStores();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    syncErpRuntimeStores();
    res.on('finish', () => {
      syncErpRuntimeStores();
    });
  }
  next();
});

// Mutation-aware read-through cache + in-flight request coalescing for GET endpoints
apiRouter.use(apiReadCacheMiddleware);

/**
 * Health check & ERP integration interface info
 */
apiRouter.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ONLINE',
    system: 'Automotive Stamping & WIP Production Control Engine',
    erpConnectorReady: true,
    supportedErpEngines: ['SAP', 'SQL Server / Hamkaran', 'System Group', 'Rayvarz', 'Sapco EDI'],
    stats: {
      partsCount: partsStore.length,
      machinesCount: machinesStore.length,
      routingsCount: routingsStore.length,
      transactionsCount: transactionsStore.length,
    },
    serverTime: new Date().toISOString(),
  });
});

/**
 * 1. Inventory Summary & Calculated Balances (Calculated Server-side)
 */
apiRouter.get('/inventory/summary', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const summary = await queryStageInventorySummaryFromDb(prisma, partsStore);
      return res.json({ success: true, data: summary });
    }
    const summary = calculateInventoryLedger(transactionsStore, partsStore);
    res.json({ success: true, data: summary });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطای سرور در محاسبه موجودی انبار',
    });
  }
});

/**
 * 2. Transaction Ledger with Search, Filters & Pagination
 */
apiRouter.get('/inventory/transactions', async (req: Request, res: Response) => {
  try {
    const { voucherType, stageId, partId, search, status, limit, offset } = req.query;

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      let dbTxs = await queryInventoryTransactionsFromDb(prisma, {
        voucherType: typeof voucherType === 'string' ? voucherType : undefined,
        stageId: typeof stageId === 'string' ? stageId : undefined,
        partId: typeof partId === 'string' ? partId : undefined,
        search: typeof search === 'string' ? search : undefined,
      });
      if (status && typeof status === 'string') {
        dbTxs = dbTxs.filter(t => t.status === status);
      }
      const total = dbTxs.length;
      const start = offset ? parseInt(offset as string, 10) : 0;
      const count = limit ? parseInt(limit as string, 10) : 100;
      const paged = dbTxs.slice(start, start + count);
      return res.json({
        success: true,
        total,
        data: paged,
      });
    }

    let filtered = [...transactionsStore];

    if (voucherType && typeof voucherType === 'string') {
      filtered = filtered.filter(t => t.voucherType === voucherType);
    }
    if (stageId && typeof stageId === 'string') {
      filtered = filtered.filter(t => t.stageId === stageId || t.targetStageId === stageId);
    }
    if (partId && typeof partId === 'string') {
      filtered = filtered.filter(t => t.partId === partId);
    }
    if (status && typeof status === 'string') {
      filtered = filtered.filter(t => t.status === status);
    }
    if (search && typeof search === 'string') {
      const q = search.toLowerCase();
      filtered = filtered.filter(t =>
        t.voucherNumber.toLowerCase().includes(q) ||
        t.partName.toLowerCase().includes(q) ||
        t.partCode.toLowerCase().includes(q) ||
        (t.referenceDoc && t.referenceDoc.toLowerCase().includes(q)) ||
        (t.operatorName && t.operatorName.toLowerCase().includes(q)) ||
        (t.notes && t.notes.toLowerCase().includes(q))
      );
    }

    // Sort descending by date
    filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const total = filtered.length;
    const start = offset ? parseInt(offset as string, 10) : 0;
    const count = limit ? parseInt(limit as string, 10) : 100;
    const paged = filtered.slice(start, start + count);

    res.json({
      success: true,
      total,
      data: paged,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست تراکنش‌ها',
    });
  }
});

/**
 * 3. Legacy Validate & Post Transaction (RETIRED in P0-A/P0-B in favor of relational /api/inventory/documents)
 */
apiRouter.post('/inventory/validate-and-post', (_req: Request, res: Response) => {
  return res.status(410).json({
    success: false,
    code: 'LEGACY_ENDPOINT_RETIRED',
    error:
      'مسیر قدیمی /api/inventory/validate-and-post بازنشسته شده است؛ برای ثبت اسناد انبار از مسیر اتمیک /api/inventory/documents استفاده کنید.',
  });
});

/**
 * 4. Legacy Reversal / Adjustment of Existing Voucher (RETIRED in P0-A/P0-B in favor of relational /api/inventory/documents/:id/reverse)
 */
apiRouter.post('/inventory/reverse', (_req: Request, res: Response) => {
  return res.status(410).json({
    success: false,
    code: 'LEGACY_ENDPOINT_RETIRED',
    error:
      'مسیر قدیمی /api/inventory/reverse بازنشسته شده است؛ برای ابطال اسناد انبار از مسیر اتمیک /api/inventory/documents/:id/reverse استفاده کنید.',
  });
});

/**
 * 5. Parts Catalog Endpoints
 */
apiRouter.get('/parts', async (req: Request, res: Response) => {
  try {
    const { category, search, carModel } = req.query;
    if (!skipDbPartsMergeAfterPull && isDatabaseUrlConfigured()) {
      try {
        const prisma = getPrismaClient();
        const [dbParts, inactiveDbParts] = await Promise.all([
          prisma.part.findMany({
            where: { active: true },
            include: { unit: true, material: true },
            orderBy: { partNumber: 'asc' },
          }),
          prisma.part.findMany({
            where: { active: false },
            select: { id: true, partNumber: true, updatedAt: true },
          }).catch(() => [] as Array<{ id: string; partNumber: string; updatedAt: Date }>),
        ]);

        let catalogChangedFromDb = false;
        const existingById = new Map(partsStore.map(p => [p.id, p]));
        const existingByCode = new Map(partsStore.map(p => [p.code.toUpperCase(), p]));
        const mergedById = new Map<string, Part>();
        for (const p of partsStore) mergedById.set(p.id, p);

        if (inactiveDbParts.length > 0) {
          const tombstoneKeys = new Set<string>();
          for (const inact of inactiveDbParts) {
            const inactMs = inact.updatedAt ? new Date(inact.updatedAt).getTime() : 0;
            if (lastLocalPartMutationMs === 0 || inactMs > lastLocalPartMutationMs + 1500) {
              tombstoneKeys.add(inact.id);
              tombstoneKeys.add(inact.partNumber.toUpperCase());
            }
          }
          if (tombstoneKeys.size > 0) {
            for (const [k, p] of mergedById.entries()) {
              if (tombstoneKeys.has(p.id) || tombstoneKeys.has(p.code.toUpperCase())) {
                mergedById.delete(k);
                catalogChangedFromDb = true;
              }
            }
          }
        }

        if (dbParts.length > 0) {
          for (const dbPart of dbParts) {
            const codeKey = dbPart.partNumber.toUpperCase();
            const existing = existingById.get(dbPart.id) || existingByCode.get(codeKey);
            const dbUpdatedMs = dbPart.updatedAt ? new Date(dbPart.updatedAt).getTime() : 0;

            // Do not resurrect old DB rows right after a local delete/pull unless DB row is genuinely newer
            if (!existing && lastLocalPartMutationMs > 0 && dbUpdatedMs <= lastLocalPartMutationMs + 1500) {
              continue;
            }
            if (existing && lastLocalPartMutationMs > 0 && dbUpdatedMs <= lastLocalPartMutationMs + 1500) {
              continue;
            }

            const resolvedId = existing?.id || dbPart.id;
            const vip = Boolean(
              existing?.isVIP ??
              existing?.isPinned ??
              serverVipPartsStore[resolvedId] ??
              serverVipPartsStore[dbPart.id] ??
              serverVipPartsStore[dbPart.partNumber]
            );
            const merged: Part = {
              ...(existing || {}),
              id: resolvedId,
              code: dbPart.partNumber,
              name: dbPart.name,
              category: normalizePartCategory(dbPart.category, dbPart.partNumber),
              unit: normalizePartUnit(dbPart.unit?.code, normalizePartCategory(dbPart.category, dbPart.partNumber)),
              weightPerUnitKg: Number(dbPart.weightNetKg) || existing?.weightPerUnitKg || 1,
              sapcoCode: dbPart.supplierPartNumber || existing?.sapcoCode || '',
              carModel: dbPart.carModel || existing?.carModel || undefined,
              thicknessMm: dbPart.thicknessMm == null ? existing?.thicknessMm : Number(dbPart.thicknessMm),
              materialGrade: dbPart.material?.grade || existing?.materialGrade || undefined,
              minStock: Number(dbPart.minSafetyStock) || existing?.minStock || 0,
              maxStock: dbPart.maxStock == null ? existing?.maxStock : Number(dbPart.maxStock),
              leadTimeDays: dbPart.leadTimeDays ?? existing?.leadTimeDays,
              isVIP: vip,
              isPinned: vip,
              isDemo: false,
            };
            if (!existing || existing.name !== merged.name || existing.code !== merged.code) {
              catalogChangedFromDb = true;
            }
            mergedById.set(resolvedId, merged);
          }
        }

        if (catalogChangedFromDb) {
          partsStore = uniqueParts(Array.from(mergedById.values()));
          const reconciled = reconcileAllPartReferencesFromCatalog();
          await persistInventoryAppState();
          if (reconciled.totalUpdated > 0) {
            await persistProductionWipState();
          }
        }
      } catch (dbErr) {
        console.warn('[KPIMS /api/parts] DB read warning:', dbErr instanceof Error ? dbErr.message : dbErr);
      }
    }

    let result = uniqueParts(partsStore).map(p => {
      const vip = Boolean(p.isVIP ?? p.isPinned ?? serverVipPartsStore[p.id] ?? serverVipPartsStore[p.code]);
      return { ...p, isVIP: vip, isPinned: vip };
    });

    if (category && typeof category === 'string') {
      result = result.filter(p => p.category === category);
    }
    if (carModel && typeof carModel === 'string') {
      result = result.filter(p => p.carModel && p.carModel.includes(carModel));
    }
    if (search && typeof search === 'string') {
      const q = search.toLowerCase();
      result = result.filter(p =>
        p.name.toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q) ||
        (p.sapcoCode && p.sapcoCode.toLowerCase().includes(q))
      );
    }

    res.json({ success: true, count: result.length, data: result });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در واکشی کاتالوگ قطعات' });
  }
});

async function handleUpsertPart(req: Request, res: Response, forcedPartId?: string) {
  try {
    const payload: Partial<Part> = req.body || {};
    const lookupKey = String(forcedPartId || payload.id || '').trim();
    let existingIndex = lookupKey
      ? partsStore.findIndex(p => p.id === lookupKey || p.code.toUpperCase() === lookupKey.toUpperCase())
      : -1;

    const rawCode = payload.code !== undefined ? normalizeExcelDigits(payload.code) : '';
    if (existingIndex < 0 && !forcedPartId && !payload.id && rawCode) {
      existingIndex = partsStore.findIndex(p => p.code.toUpperCase() === rawCode.toUpperCase());
    }

    if (forcedPartId && existingIndex < 0) {
      return res.status(404).json({ success: false, error: 'قطعه مورد نظر در کاتالوگ یافت نشد.' });
    }

    const existingPart = existingIndex >= 0 ? partsStore[existingIndex] : undefined;
    const code = rawCode || existingPart?.code || '';
    const name = payload.name !== undefined ? String(payload.name || '').trim() : existingPart?.name || '';
    if (!code || !name) {
      return res.status(400).json({ success: false, error: 'اطلاعات ضروری قطعه (کد و نام قطعه) تکمیل نشده است.' });
    }

    const normCategory = normalizePartCategory(payload.category || existingPart?.category || 'RAW_MATERIAL', code);
    const normUnit = normalizePartUnit(payload.unit || existingPart?.unit || 'PCS', normCategory);

    const codeCollision = partsStore.findIndex(
      (p, idx) => idx !== existingIndex && p.code.toUpperCase() === code.toUpperCase(),
    );
    if (codeCollision >= 0) {
      return res.status(400).json({
        success: false,
        error: `کد قطعه «${code}» قبلاً برای قطعه دیگری (${partsStore[codeCollision].name}) ثبت شده است. لطفاً کد یکتا وارد کنید.`,
      });
    }

    const now = new Date().toISOString();
    const vipFlag =
      payload.isVIP !== undefined
        ? Boolean(payload.isVIP)
        : payload.isPinned !== undefined
        ? Boolean(payload.isPinned)
        : undefined;

    if (existingIndex >= 0 && existingPart) {
      const prevSnapshot: Part = { ...existingPart };
      const oldCode = prevSnapshot.code;
      const oldName = prevSnapshot.name;
      const effectiveVip = vipFlag !== undefined ? vipFlag : Boolean(prevSnapshot.isVIP ?? prevSnapshot.isPinned);

      if (oldCode && oldCode !== code) {
        delete serverVipPartsStore[oldCode];
      }
      serverVipPartsStore[prevSnapshot.id] = effectiveVip;
      serverVipPartsStore[code] = effectiveVip;

      const updatedPart: Part = {
        ...prevSnapshot,
        ...payload,
        id: prevSnapshot.id,
        code,
        name,
        category: normCategory,
        unit: normUnit,
        isVIP: effectiveVip,
        isPinned: effectiveVip,
        updatedAt: now,
      };
      partsStore[existingIndex] = updatedPart;

      const renameMap = oldCode && oldCode !== code ? new Map([[updatedPart.id, oldCode]]) : undefined;
      const pgSync = await syncPartsToPostgres([updatedPart], renameMap);
      if (pgSync.attempted && pgSync.error) {
        partsStore[existingIndex] = prevSnapshot;
        return res.status(500).json({
          success: false,
          error: `به‌روزرسانی در پایگاه داده اصلی PostgreSQL ناموفق بود: ${pgSync.error}`,
        });
      }

      const cascadeSummary = await cascadePartUpdateAcrossSystem({
        part: updatedPart,
        oldCode,
        oldName,
      });

      skipDbPartsMergeAfterPull = false;
      lastLocalPartMutationMs = Date.now();
      await persistInventoryAppState();
      await persistProductionWipState();

      const persistedTarget = pgSync.attempted && !pgSync.error ? 'POSTGRESQL' : 'HYBRID_DURABLE_DISK';
      const cascadeNote =
        cascadeSummary.totalAffectedRecords > 0
          ? ` و در ${cascadeSummary.totalAffectedRecords} رکورد وابسته (BOM، ساختار درختی، مسیر تولید، دستورات کار و لاگ عملیات) همگام‌سازی شد.`
          : '.';
      return res.json({
        success: true,
        persistedTarget,
        cascadeSummary,
        message:
          persistedTarget === 'POSTGRESQL'
            ? `اطلاعات قطعه در پایگاه داده اصلی (PostgreSQL) به‌روزرسانی شد${cascadeNote}`
            : `اطلاعات قطعه در پایگاه داده پایدار محلی به‌روزرسانی شد${cascadeNote}`,
        data: updatedPart,
      });
    } else {
      const effectiveVip = Boolean(vipFlag);
      const newId = payload.id || `PRT-${Date.now()}`;
      serverVipPartsStore[newId] = effectiveVip;
      serverVipPartsStore[code] = effectiveVip;
      const newPart: Part = {
        id: newId,
        code,
        name,
        category: normCategory,
        unit: normUnit,
        weightPerUnitKg:
          payload.weightPerUnitKg !== undefined && payload.weightPerUnitKg !== null && String(payload.weightPerUnitKg).trim() !== ''
            ? Math.max(0, parseExcelNumber(payload.weightPerUnitKg, 0))
            : normUnit === 'KG'
            ? 1
            : 0,
        sapcoCode: payload.sapcoCode || '',
        carModel: payload.carModel || '',
        thicknessMm: payload.thicknessMm ? parseExcelNumber(payload.thicknessMm, undefined) : undefined,
        materialGrade: payload.materialGrade || '',
        minStock: parseExcelNumber(payload.minStock, 0),
        maxStock: parseExcelNumber(payload.maxStock, 0),
        leadTimeDays: payload.leadTimeDays ? Math.max(1, Math.round(Number(payload.leadTimeDays))) : undefined,
        isVIP: effectiveVip,
        isPinned: effectiveVip,
        isDemo: false,
        createdAt: now,
        updatedAt: now,
      };
      partsStore.unshift(newPart);
      const pgSync = await syncPartsToPostgres([newPart]);
      if (pgSync.attempted && pgSync.error) {
        partsStore = partsStore.filter(p => p.id !== newPart.id);
        return res.status(500).json({
          success: false,
          error: `ثبت قطعه در پایگاه داده اصلی PostgreSQL ناموفق بود: ${pgSync.error}`,
        });
      }
      skipDbPartsMergeAfterPull = false;
      lastLocalPartMutationMs = Date.now();
      await persistInventoryAppState();
      const persistedTarget = pgSync.attempted && !pgSync.error ? 'POSTGRESQL' : 'HYBRID_DURABLE_DISK';
      return res.status(201).json({
        success: true,
        persistedTarget,
        message:
          persistedTarget === 'POSTGRESQL'
            ? 'قطعه جدید در پایگاه داده اصلی (PostgreSQL) و کاتالوگ ثبت گردید.'
            : 'قطعه جدید در پایگاه داده پایدار محلی (Durable Disk Storage) و کاتالوگ ثبت گردید.',
        data: newPart,
      });
    }
  } catch (error) {
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در ثبت قطعه در پایگاه داده' });
  }
}

apiRouter.post('/parts', (req: Request, res: Response) => handleUpsertPart(req, res));
apiRouter.put('/parts/:id', (req: Request, res: Response) => handleUpsertPart(req, res, req.params.id));
apiRouter.patch('/parts/:id', (req: Request, res: Response) => handleUpsertPart(req, res, req.params.id));

function removePartFromProductStructureNodes(nodes: any[], partId: string, codeUpper: string): any[] {
  if (!Array.isArray(nodes)) return [];
  const next: any[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const nodeCodeUpper = String(node.partCode || '').trim().toUpperCase();
    if (node.partId === partId || (codeUpper && nodeCodeUpper === codeUpper)) {
      continue;
    }
    const children = Array.isArray(node.children)
      ? removePartFromProductStructureNodes(node.children, partId, codeUpper)
      : undefined;
    next.push(children ? { ...node, children } : node);
  }
  return next;
}

function getPartDependenciesSummary(part: Part) {
  const codeUpper = String(part.code || '').trim().toUpperCase();
  const boms = getAllBoms().filter(
    b =>
      b.assemblyPartId === part.id ||
      String(b.assemblyPartCode || '').trim().toUpperCase() === codeUpper ||
      (b.components || []).some(
        c => c.componentPartId === part.id || String(c.componentPartCode || '').trim().toUpperCase() === codeUpper,
      ),
  );
  const routings = routingsStore.filter(
    r => r.partId === part.id || String(r.partCode || '').trim().toUpperCase() === codeUpper,
  );
  const structures = (productStructuresStore || []).filter(ps => {
    const matchRoot = ps.rootPartId === part.id || String(ps.rootPartCode || '').trim().toUpperCase() === codeUpper;
    const stack = Array.isArray(ps.nodes) ? [...ps.nodes] : [];
    let matchNode = false;
    while (stack.length > 0 && !matchNode) {
      const n = stack.pop();
      if (n?.partId === part.id || String(n?.partCode || '').trim().toUpperCase() === codeUpper) {
        matchNode = true;
      } else if (Array.isArray(n?.children)) {
        stack.push(...n.children);
      }
    }
    return matchRoot || matchNode;
  });
  const manufacturingOrders = manufacturingOrdersStore.filter(
    m => m.partId === part.id || String(m.partCode || '').trim().toUpperCase() === codeUpper,
  );
  const { balances } = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);
  const totalStock = balances
    .filter(b => b.partId === part.id || String(b.partCode || '').trim().toUpperCase() === codeUpper)
    .reduce((s, b) => s + Number(b.physicalQty || 0), 0);

  return {
    partId: part.id,
    partCode: part.code,
    partName: part.name,
    bomsCount: boms.length,
    routingsCount: routings.length,
    structuresCount: structures.length,
    manufacturingOrdersCount: manufacturingOrders.length,
    manufacturingOrderNumbers: manufacturingOrders.map(m => m.moNumber),
    totalStockOnHand: Number(totalStock.toFixed(3)),
  };
}

apiRouter.get('/parts/:id/dependencies', (req: Request, res: Response) => {
  const { id } = req.params;
  const part = partsStore.find(p => p.id === id || p.code.toUpperCase() === id.toUpperCase());
  if (!part) {
    return res.status(404).json({ success: false, error: 'قطعه مورد نظر در کاتالوگ یافت نشد.' });
  }
  return res.json({ success: true, data: getPartDependenciesSummary(part) });
});

apiRouter.delete('/parts/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const cascadeCleanup = req.query.cascade === 'true' || req.body?.cascade === true;
    const index = partsStore.findIndex(p => p.id === id || p.code.toUpperCase() === id.toUpperCase());
    if (index < 0) {
      return res.status(404).json({ success: false, error: 'قطعه مورد نظر در کاتالوگ یافت نشد.' });
    }
    const targetPart = partsStore[index];
    const deps = getPartDependenciesSummary(targetPart);
    if (deps.manufacturingOrdersCount > 0 && !cascadeCleanup) {
      return res.status(409).json({
        success: false,
        error: `این قطعه در ${deps.manufacturingOrdersCount} دستور تولید فعال/ثبت‌شده (${deps.manufacturingOrderNumbers.slice(0, 3).join('، ')}) استفاده شده است. ابتدا دستورات تولید را با بازگشت موجودی حذف کنید یا حذف آبشاری را تأیید نمایید.`,
        dependencies: deps,
      });
    }

    const removed = partsStore[index];
    const codeUpper = String(removed.code || '').trim().toUpperCase();
    partsStore.splice(index, 1);
    delete serverVipPartsStore[removed.id];
    delete serverVipPartsStore[removed.code];
    delete serverVipPartsStore[codeUpper];

    // Clean orphaned BOMs, ParallelFlows, Product Structures & Routings referencing this part
    const bomClean = removePartReferencesFromBomEngine(removed.id, removed.code);
    const beforeRoutings = routingsStore.length;
    routingsStore = routingsStore.filter(
      r => r.partId !== removed.id && String(r.partCode || '').trim().toUpperCase() !== codeUpper,
    );
    const routingsRemoved = beforeRoutings - routingsStore.length;

    let structuresUpdated = 0;
    productStructuresStore = (productStructuresStore || [])
      .filter(ps => !(ps.rootPartId === removed.id || String(ps.rootPartCode || '').trim().toUpperCase() === codeUpper))
      .map(ps => {
        if (!Array.isArray(ps.nodes)) return ps;
        const cleanedNodes = removePartFromProductStructureNodes(ps.nodes, removed.id, codeUpper);
        structuresUpdated += 1;
        return { ...ps, nodes: cleanedNodes };
      });

    if (isDatabaseUrlConfigured()) {
      try {
        const prisma = getPrismaClient();
        const matchingRows = await prisma.part.findMany({
          where: {
            OR: [
              { id: removed.id },
              { partNumber: { equals: removed.code, mode: 'insensitive' } },
            ],
          },
          select: { id: true },
        });
        for (const row of matchingRows) {
          await prisma.part.delete({ where: { id: row.id } }).catch(() => {
            return prisma.part.update({ where: { id: row.id }, data: { active: false } });
          });
        }
      } catch (dbErr) {
        console.warn('[KPIMS /api/parts DELETE] DB delete warning:', dbErr);
      }
    }

    auditLogsStore.unshift({
      id: `AUD-DEL-PART-${Date.now()}`,
      action: 'DELETE_PART',
      entityName: 'Part',
      entityId: removed.id,
      user: { uid: 'SYSTEM', displayName: 'کاربر سامانه' },
      details: `حذف قطعه «${removed.name}» (${removed.code}) و پاکسازی وابستگی‌ها (${bomClean.bomsRemoved} BOM، ${bomClean.componentsRemoved} ردیفBOM، ${routingsRemoved} مسیر تولید).`,
      timestamp: new Date().toISOString(),
    });

    skipDbPartsMergeAfterPull = false;
    lastLocalPartMutationMs = Date.now();
    await persistInventoryAppState();
    return res.json({
      success: true,
      message: `قطعه «${removed.name}» و ارجاعات وابسته (${bomClean.bomsRemoved} BOM، ${routingsRemoved} مسیر تولید) با موفقیت حذف و پاکسازی شدند.`,
      cleanup: { ...bomClean, routingsRemoved, structuresUpdated },
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در حذف قطعه' });
  }
});

/**
 * 6. Machines Endpoints
 */
apiRouter.get('/machines', (_req: Request, res: Response) => {
  machinesStore = uniqueById(machinesStore);
  res.json({ success: true, count: machinesStore.length, data: machinesStore });
});

const syncMachineToPostgres = async (machineObj: Machine) => {
  if (!isDatabaseUrlConfigured()) return;
  try {
    const prisma = getPrismaClient();
    const code = String(machineObj.code || '').trim().toUpperCase();
    if (!code) return;
    const existingDbMachine = await prisma.machine.findFirst({
      where: { OR: [{ code }, { id: machineObj.id }] },
    });
    const pt = String(machineObj.processType || '').toUpperCase();
    const factoryLine = inferFactoryLineFromMachine(machineObj);
    const lineStd = getFactoryLineStandard(factoryLine);
    const mappedMachineType =
      factoryLine === 'PRESS'
        ? pt === 'BENDING' && Number(machineObj.tonnage || 0) <= 0
          ? 'PRESS_BRAKE'
          : Number(machineObj.tonnage || 0) >= 200
            ? 'HYDRAULIC_PRESS'
            : 'MECHANICAL_PRESS'
        : lineStd.prismaMachineType;
    const rawStatus = String(machineObj.status || 'ACTIVE').toUpperCase();
    const mappedStatus =
      rawStatus === 'MAINTENANCE'
        ? 'MAINTENANCE'
        : rawStatus === 'DOWN' || rawStatus === 'BREAKDOWN'
          ? 'BREAKDOWN'
          : rawStatus === 'INACTIVE' || rawStatus === 'IDLE'
            ? 'INACTIVE'
            : 'ACTIVE';
    const dbMachine = existingDbMachine
      ? await prisma.machine.update({
          where: { id: existingDbMachine.id },
          data: {
            name: machineObj.name,
            machineType: mappedMachineType as any,
            tonnageCapacity: Number(machineObj.tonnage) || 0,
            hallLocation: machineObj.location || existingDbMachine.hallLocation || lineStd.defaultHallName,
            status: mappedStatus as any,
            active: rawStatus !== 'INACTIVE',
          },
        })
      : await prisma.machine.create({
          data: {
            id: machineObj.id,
            code,
            name: machineObj.name,
            machineType: mappedMachineType as any,
            tonnageCapacity: Number(machineObj.tonnage) || 0,
            hallLocation: machineObj.location || lineStd.defaultHallName,
            status: mappedStatus as any,
            active: rawStatus !== 'INACTIVE',
          },
        });

    const selectedCaps = new Set<string>(
      ((machineObj.capabilities && machineObj.capabilities.length > 0)
        ? machineObj.capabilities
        : [machineObj.processType]
      ).map(c => String(c || '').trim().toUpperCase()).filter(Boolean)
    );
    selectedCaps.add(pt);
    if (factoryLine === 'PRESS') {
      for (const pressPt of PRESS_PROCESS_TYPES) {
        selectedCaps.add(pressPt);
      }
    }

    const allOps = await prisma.operation.findMany();
    const matchingOps = allOps.filter(op =>
      selectedCaps.has(String(op.processType || '').trim().toUpperCase())
    );
    for (const op of matchingOps) {
      await prisma.machineCapability.upsert({
        where: {
          machineId_operationId: {
            machineId: dbMachine.id,
            operationId: op.id,
          },
        },
        update: {
          maxTonnage: dbMachine.tonnageCapacity,
        },
        create: {
          machineId: dbMachine.id,
          operationId: op.id,
          maxTonnage: dbMachine.tonnageCapacity,
          efficiencyFactor: 1,
          isPreferred: String(op.processType || '').trim().toUpperCase() === pt,
        },
      });
    }
  } catch (err) {
    console.warn('[KPIMS Machines] Warning syncing machine capabilities to PostgreSQL:', err);
  }
};

apiRouter.post('/machines', async (req: Request, res: Response) => {
  const payload: Partial<Machine> = req.body;
  if (!payload.code || !payload.name || !payload.processType) {
    return res.status(400).json({ success: false, error: 'اطلاعات ماشین (کد، عنوان، نوع فرایند) تکمیل نشده است.' });
  }

  const inferredLine = inferFactoryLineFromMachine(payload);
  const lineStandard = getFactoryLineStandard(inferredLine);
  const normalizedCapabilities =
    inferredLine === 'PRESS'
      ? Array.from(new Set([...(payload.capabilities || []), payload.processType, ...PRESS_PROCESS_TYPES].filter(Boolean))) as any
      : (payload.capabilities && payload.capabilities.length > 0)
        ? payload.capabilities
        : lineStandard.defaultCapabilities;

  const existingIndex = machinesStore.findIndex(m => m.id === payload.id || m.code === payload.code);
  if (existingIndex >= 0) {
    const prev = machinesStore[existingIndex];
    const merged: Machine = {
      ...prev,
      ...payload,
      productionLine: payload.productionLine || inferredLine,
      shearingMode: inferredLine === 'SHEARING' ? (payload.shearingMode || prev.shearingMode || 'BOTH') : undefined,
      toolingHeads: inferredLine === 'SPOT_WELD' ? (payload.toolingHeads || prev.toolingHeads || []) : undefined,
      executionMode: payload.executionMode || lineStandard.executionMode,
      maxConcurrentParts: Number(payload.maxConcurrentParts || prev.maxConcurrentParts || lineStandard.defaultMaxConcurrentParts),
      capabilities: normalizedCapabilities,
    };
    machinesStore[existingIndex] = merged;
    await syncMachineToPostgres(merged);
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مشخصات ماشین و قابلیت‌های فنی در پایگاه داده به‌روز شد.', data: merged });
  } else {
    const newMachine: Machine = {
      id: payload.id || `MCH-${Date.now()}`,
      code: payload.code,
      name: payload.name,
      productionLine: payload.productionLine || inferredLine,
      shearingMode: inferredLine === 'SHEARING' ? (payload.shearingMode || 'BOTH') : undefined,
      toolingHeads: inferredLine === 'SPOT_WELD' ? (payload.toolingHeads || []) : undefined,
      executionMode: payload.executionMode || lineStandard.executionMode,
      maxConcurrentParts: Number(payload.maxConcurrentParts || lineStandard.defaultMaxConcurrentParts),
      capabilities: normalizedCapabilities,
      processType: payload.processType,
      tonnage: Number(payload.tonnage) || 0,
      bolsterSize: payload.bolsterSize || '',
      strokeLengthMm: Number(payload.strokeLengthMm) || 0,
      strokesPerMinute: Number(payload.strokesPerMinute) || 0,
      hallId: payload.hallId || '',
      location: payload.location || lineStandard.defaultHallName,
      status: payload.status || 'ACTIVE',
      operatorName: payload.operatorName || '',
      isDemo: false,
      createdAt: new Date().toISOString(),
    };
    machinesStore.unshift(newMachine);
    await syncMachineToPostgres(newMachine);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'ماشین جدید ثبت گردید.', data: newMachine });
  }
});

/**
 * 6.1. Machine Capability Diagnostic Audit & Resolver (Assigned Operations vs. Technical Capabilities)
 */
apiRouter.get('/machines/capability-diagnostics', async (_req: Request, res: Response) => {
  try {
    const report = await getMachineCapabilityDiagnostics(machinesStore, routingsStore);
    return res.json({ success: true, data: report });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تحلیل قابلیت‌های ماشین‌آلات',
    });
  }
});

apiRouter.post('/machines/capability-diagnostics/resolve', async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const result = await resolveMachineCapabilityDiscrepancy(
      {
        machineId: typeof body.machineId === 'string' ? body.machineId.trim() : undefined,
        operationId: typeof body.operationId === 'string' ? body.operationId.trim() : undefined,
        sourceType: body.sourceType === 'ROUTING' || body.sourceType === 'MANUFACTURING_ORDER' ? body.sourceType : undefined,
        sourceId: typeof body.sourceId === 'string' ? body.sourceId.trim() : undefined,
        syncAll: Boolean(body.syncAll),
      },
      machinesStore,
    );
    if (result.updatedUiMachines.length > 0) {
      await persistInventoryAppState();
    }
    const updatedReport = await getMachineCapabilityDiagnostics(machinesStore, routingsStore);
    return res.json({
      success: true,
      message: result.message,
      resolution: result,
      data: updatedReport,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در رفع مغایرت قابلیت ماشین',
    });
  }
});

/**
 * 6.2. Production Planning -> Shop Floor Execution Validation Layer (MO Scheduling Compatibility Check)
 */
apiRouter.post('/planning/validate-mo-compatibility', async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const report = await validateMoSchedulingCompatibility({
      partId: typeof body.partId === 'string' ? body.partId.trim() : undefined,
      partCode: typeof body.partCode === 'string' ? body.partCode.trim() : undefined,
      routingId: typeof body.routingId === 'string' ? body.routingId.trim() : undefined,
      moId: typeof body.moId === 'string' ? body.moId.trim() : undefined,
      stepOverrides: Array.isArray(body.stepOverrides) ? body.stepOverrides : undefined,
      memoryMachines: machinesStore,
      memoryRoutings: routingsStore,
    });
    return res.json({ success: true, data: report });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اعتبارسنجی سازگاری ماشین و عملیات',
    });
  }
});

/**
 * 7. Routings Endpoints (PostgreSQL Single Source of Truth: part_routes + route_operations)
 */
apiRouter.get('/routings', async (req: Request, res: Response) => {
  const partId = typeof req.query.partId === 'string' ? req.query.partId.trim() : undefined;
  const partCode = typeof req.query.partCode === 'string' ? req.query.partCode.trim() : undefined;

  if (isEngineeringPostgresActive()) {
    try {
      const dbRoutings = await listRoutingsFromDb({ partId, partCode });
      // Never wipe non-empty snapshot cache when relational table has not been backfilled yet
      if (!partId && !partCode && (dbRoutings.length > 0 || routingsStore.length === 0)) {
        routingsStore = [...dbRoutings];
      }
      return res.json({ success: true, count: dbRoutings.length, data: dbRoutings });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 500;
      return res.status(status).json({
        success: false,
        error: err?.message || 'خطا در خواندن مسیرهای تولید از پایگاه داده PostgreSQL',
      });
    }
  }

  let result = [...routingsStore];
  if (partId) {
    result = result.filter(r => r.partId === partId || r.partCode === partId);
  }
  if (partCode) {
    result = result.filter(r => r.partCode === partCode || r.partId === partCode);
  }
  res.json({ success: true, count: result.length, data: result });
});

apiRouter.get('/routings/:id', async (req: Request, res: Response) => {
  const { id } = req.params;
  if (isEngineeringPostgresActive()) {
    try {
      const found =
        (await getRoutingByIdFromDb(id)) ||
        (await listRoutingsFromDb({ partId: id, partCode: id }))[0] ||
        null;
      if (!found) {
        return res.status(404).json({ success: false, error: 'مسیر تولید یافت نشد.' });
      }
      return res.json({ success: true, data: found });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 500;
      return res.status(status).json({ success: false, error: err?.message || 'خطا در خواندن مسیر تولید' });
    }
  }

  const found = routingsStore.find(r => r.id === id || r.partId === id || r.partCode === id);
  if (!found) {
    return res.status(404).json({ success: false, error: 'مسیر تولید یافت نشد.' });
  }
  return res.json({ success: true, data: found });
});

const handleUpsertRouting = async (req: Request, res: Response, explicitId?: string) => {
  const payload: Partial<Routing> & { partCode?: string; operations?: any[] } = req.body || {};
  if ((!payload.partId && !payload.partCode) || !Array.isArray(payload.operations) || payload.operations.length === 0) {
    return res.status(400).json({ success: false, error: 'انتخاب قطعه و حداقل یک عملیات الزامی است.' });
  }

  if (isEngineeringPostgresActive()) {
    try {
      const targetId = explicitId || (payload.id ? String(payload.id).trim() : undefined);
      const existedBefore = targetId
        ? Boolean(await getRoutingByIdFromDb(targetId))
        : false;

      const persisted = await upsertRoutingInDb(
        payload as any,
        explicitId,
        partsStore,
        undefined,
        { machines: machinesStore, dies: diesStore }
      );

      const idx = routingsStore.findIndex(r => r.id === persisted.id || (r.partId === persisted.partId && r.version === persisted.version));
      if (idx >= 0) {
        routingsStore[idx] = persisted;
      } else {
        routingsStore.unshift(persisted);
      }
      await persistInventoryAppState().catch(() => {});
      invalidateAllApiReadCache();

      return res.status(existedBefore ? 200 : 201).json({
        success: true,
        message: existedBefore ? 'مسیر تولید در پایگاه داده PostgreSQL به‌روزرسانی شد.' : 'مسیر تولید جدید در پایگاه داده PostgreSQL ثبت گردید.',
        data: persisted,
      });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 400;
      return res.status(status).json({
        success: false,
        code: err instanceof EngineeringMasterDataError ? err.code : undefined,
        error: err?.message || 'خطا در ذخیره‌سازی مسیر تولید در پایگاه داده PostgreSQL',
      });
    }
  }

  const part = partsStore.find(p => p.id === payload.partId || (payload.partCode && p.code === payload.partCode));
  const now = new Date().toISOString();
  const targetId = explicitId || payload.id;
  const existingIndex = routingsStore.findIndex(
    r => (targetId && r.id === targetId) || (payload.partId && r.partId === payload.partId && (!payload.version || r.version === payload.version))
  );

  if (existingIndex >= 0) {
    routingsStore[existingIndex] = {
      ...routingsStore[existingIndex],
      ...payload,
      id: routingsStore[existingIndex].id,
      partId: part ? part.id : (payload.partId || routingsStore[existingIndex].partId),
      partCode: part ? part.code : (payload.partCode || routingsStore[existingIndex].partCode),
      partName: part ? part.name : (payload.partName || routingsStore[existingIndex].partName),
      updatedAt: now,
    };
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مسیر تولید به‌روزرسانی شد.', data: routingsStore[existingIndex] });
  } else {
    const newRouting: Routing = {
      id: targetId || `RTG-${Date.now()}`,
      partId: part ? part.id : (payload.partId || ''),
      partCode: part ? part.code : (payload.partCode || 'UNKNOWN'),
      partName: part ? part.name : (payload.partName || 'UNKNOWN'),
      version: payload.version || 'V1.0',
      operations: payload.operations,
      notes: payload.notes || '',
      isDemo: false,
      createdAt: now,
      updatedAt: now,
    };
    routingsStore.unshift(newRouting);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'مسیر تولید جدید تعریف گردید.', data: newRouting });
  }
};

apiRouter.post('/routings', async (req: Request, res: Response) => {
  return handleUpsertRouting(req, res);
});

apiRouter.put('/routings/:id', async (req: Request, res: Response) => {
  return handleUpsertRouting(req, res, req.params.id);
});

apiRouter.put('/routings', async (req: Request, res: Response) => {
  const id = String(req.body?.id || req.query.id || '').trim() || undefined;
  return handleUpsertRouting(req, res, id);
});

const handleDeleteRouting = async (req: Request, res: Response, rawId?: string) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف مسیر تولید')) return;
  const id = String(rawId || req.params.id || req.query.id || req.body?.id || '').trim();
  if (!id) {
    return res.status(400).json({ success: false, error: 'شناسه مسیر تولید جهت حذف الزامی است.' });
  }

  if (isEngineeringPostgresActive()) {
    try {
      const deleted = await deleteRoutingInDb(id);
      routingsStore = routingsStore.filter(r => r.id !== deleted.deletedId);
      await persistInventoryAppState().catch(() => {});
      invalidateAllApiReadCache();
      return res.json({
        success: true,
        message: 'مسیر تولید از پایگاه داده PostgreSQL حذف گردید.',
        data: deleted,
      });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 400;
      return res.status(status).json({
        success: false,
        code: err instanceof EngineeringMasterDataError ? err.code : undefined,
        error: err?.message || 'خطا در حذف مسیر تولید از پایگاه داده PostgreSQL',
      });
    }
  }

  const initialLength = routingsStore.length;
  routingsStore = routingsStore.filter(r => r.id !== id);
  if (routingsStore.length < initialLength) {
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مسیر تولید حذف گردید.' });
  } else {
    return res.status(404).json({ success: false, error: 'مسیر تولید یافت نشد.' });
  }
};

apiRouter.delete('/routings/:id', async (req: Request, res: Response) => {
  return handleDeleteRouting(req, res, req.params.id);
});

apiRouter.delete('/routings', async (req: Request, res: Response) => {
  return handleDeleteRouting(req, res);
});

/**
 * 7.1. Advanced Multi-Level BOM Endpoints (PostgreSQL Single Source of Truth: boms + bom_items)
 */
apiRouter.get('/production/boms', async (req: Request, res: Response) => {
  const partId = typeof req.query.partId === 'string' ? req.query.partId.trim() : undefined;
  const partCode = typeof req.query.partCode === 'string' ? req.query.partCode.trim() : undefined;

  if (isEngineeringPostgresActive()) {
    try {
      const dbBoms = await listBomsFromDb({ partId, partCode });
      // Never wipe non-empty snapshot cache when relational table has not been backfilled yet
      if (!partId && !partCode && (dbBoms.length > 0 || getAllBoms().length === 0)) {
        setAllBoms(dbBoms);
      }
      return res.json({ success: true, count: dbBoms.length, data: dbBoms });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 500;
      return res.status(status).json({
        success: false,
        error: err?.message || 'خطا در خواندن ساختارهای BOM از پایگاه داده PostgreSQL',
      });
    }
  }

  let boms = getAllBoms();
  if (partId) {
    boms = boms.filter(b => b.assemblyPartId === partId || b.assemblyPartCode === partId);
  }
  if (partCode) {
    boms = boms.filter(b => b.assemblyPartCode === partCode || b.assemblyPartId === partCode);
  }
  res.json({ success: true, count: boms.length, data: boms });
});

apiRouter.get('/production/boms/:partId', async (req: Request, res: Response) => {
  const { partId } = req.params;
  if (isEngineeringPostgresActive()) {
    try {
      const bom = await getBomForPartFromDb(partId);
      if (!bom) {
        return res.status(404).json({ success: false, error: 'BOM برای این قطعه در پایگاه داده یافت نشد.' });
      }
      return res.json({ success: true, data: bom });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 500;
      return res.status(status).json({
        success: false,
        error: err?.message || 'خطا در خواندن BOM از پایگاه داده PostgreSQL',
      });
    }
  }

  const bom = getBomByPartId(partId) || getAllBoms().find(b => b.id === partId);
  if (!bom) {
    return res.status(404).json({ success: false, error: 'BOM برای این قطعه یافت نشد.' });
  }
  res.json({ success: true, data: bom });
});

const handleUpsertBom = async (req: Request, res: Response, explicitId?: string) => {
  if (isEngineeringPostgresActive()) {
    try {
      const targetId = explicitId || (req.body?.id ? String(req.body.id).trim() : undefined);
      const existedBefore = targetId ? Boolean(await getBomForPartFromDb(targetId)) : false;

      const saved = await upsertBomInDb(req.body || {}, explicitId, partsStore);
      const allDbBoms = await listBomsFromDb();
      setAllBoms(allDbBoms);
      await persistInventoryAppState().catch(() => {});

      return res.status(existedBefore ? 200 : 201).json({
        success: true,
        message: 'ساختار درخت محصول (BOM) با موفقیت در پایگاه داده PostgreSQL ذخیره شد.',
        data: saved,
      });
    } catch (err: any) {
      const status =
        err instanceof EngineeringMasterDataError
          ? err.statusCode
          : err instanceof MrpValidationError || err?.statusCode === 400
            ? 400
            : 500;
      return res.status(status).json({
        success: false,
        code: err instanceof EngineeringMasterDataError ? err.code : undefined,
        error: err?.message || 'خطا در ثبت BOM در پایگاه داده PostgreSQL',
      });
    }
  }

  try {
    const payload = explicitId ? { ...(req.body || {}), id: explicitId } : req.body;
    const saved = saveAdvancedBom(payload);
    await persistInventoryAppState();
    return res.json({ success: true, message: 'ساختار درخت محصول (BOM) با موفقیت ذخیره شد.', data: saved });
  } catch (err: any) {
    const status =
      err instanceof MrpValidationError || err?.statusCode === 400 ? 400 : 500;
    return res.status(status).json({ success: false, error: err?.message || 'خطا در ثبت BOM' });
  }
};

apiRouter.post('/production/boms', async (req: Request, res: Response) => {
  return handleUpsertBom(req, res);
});

apiRouter.put('/production/boms/:id', async (req: Request, res: Response) => {
  return handleUpsertBom(req, res, req.params.id);
});

apiRouter.put('/production/boms', async (req: Request, res: Response) => {
  const id = String(req.body?.id || req.query.id || '').trim() || undefined;
  return handleUpsertBom(req, res, id);
});

const handleDeleteBom = async (req: Request, res: Response, rawId?: string) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف درخت محصول (BOM)')) return;
  const id = String(rawId || req.params.id || req.query.id || req.body?.id || '').trim();
  if (!id) {
    return res.status(400).json({ success: false, error: 'شناسه BOM جهت حذف الزامی است.' });
  }

  if (isEngineeringPostgresActive()) {
    try {
      const deleted = await deleteBomInDb(id);
      const allDbBoms = await listBomsFromDb();
      setAllBoms(allDbBoms);
      await persistInventoryAppState().catch(() => {});
      return res.json({
        success: true,
        message: 'درخت محصول (BOM) با موفقیت از پایگاه داده PostgreSQL حذف گردید.',
        data: deleted,
      });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 400;
      return res.status(status).json({
        success: false,
        code: err instanceof EngineeringMasterDataError ? err.code : undefined,
        error: err?.message || 'خطا در حذف BOM از پایگاه داده PostgreSQL',
      });
    }
  }

  const deleted = deleteAdvancedBom(id);
  if (deleted) {
    await persistInventoryAppState();
    return res.json({ success: true, message: 'درخت محصول (BOM) با موفقیت حذف گردید.' });
  } else {
    return res.status(404).json({ success: false, error: 'BOM مورد نظر یافت نشد.' });
  }
};

apiRouter.delete('/production/boms/:id', async (req: Request, res: Response) => {
  return handleDeleteBom(req, res, req.params.id);
});

apiRouter.delete('/production/boms', async (req: Request, res: Response) => {
  return handleDeleteBom(req, res);
});

/**
 * 7.1b. Pre-MO Inspection & Material/WIP Preflight Endpoint (Phase 2E)
 * GET / POST /api/wip/mo-preflight
 * Eliminates browser/server imports, fake math, and BOM-ECU-ANTI-THEFT fallbacks.
 */
const handleMoPreflight = async (req: Request, res: Response) => {
  try {
    const rawPartId = String(req.query.partId ?? req.body?.partId ?? '').trim();
    const rawPartCode = String(req.query.partCode ?? req.body?.partCode ?? '').trim();
    const rawQty =
      req.query.targetQuantity ??
      req.query.targetQty ??
      req.query.quantity ??
      req.query.qty ??
      req.body?.targetQuantity ??
      req.body?.targetQty ??
      req.body?.quantity ??
      req.body?.qty;

    if (!rawPartId && !rawPartCode) {
      return res.status(400).json({
        success: false,
        code: 'PREFLIGHT_PART_REQUIRED',
        error: 'شناسه یا کد قطعه (partId / partCode) برای بررسی پیش‌نیاز دستور ساخت الزامی است.',
      });
    }

    const targetQuantity = Number(rawQty);
    if (rawQty === undefined || rawQty === null || String(rawQty).trim() === '' || !Number.isFinite(targetQuantity) || targetQuantity <= 0) {
      return res.status(400).json({
        success: false,
        code: 'PREFLIGHT_INVALID_QUANTITY',
        error: 'تعداد هدف دستور ساخت (targetQuantity) باید عددی معتبر و بزرگتر از صفر باشد.',
      });
    }

    let subMoOverrides: Record<string, number> | undefined;
    const rawOverrides = req.body?.subMoOverrides ?? req.query.subMoOverrides;
    if (rawOverrides) {
      if (typeof rawOverrides === 'string') {
        try {
          subMoOverrides = JSON.parse(rawOverrides);
        } catch {
          return res.status(400).json({
            success: false,
            code: 'INVALID_SUB_MO_OVERRIDES_JSON',
            error: 'فرمت subMoOverrides نامعتبر است.',
          });
        }
      } else if (typeof rawOverrides === 'object') {
        subMoOverrides = rawOverrides as Record<string, number>;
      }
    }

    if (isEngineeringPostgresActive()) {
      const result = await evaluatePreMoPreflightFromDb(
        {
          partId: rawPartId || undefined,
          partCode: rawPartCode || undefined,
          targetQuantity,
          subMoOverrides,
        },
        partsStore
      );
      return res.json({ success: true, data: result });
    }

    // Fallback when running in offline Hybrid Disk mode (still 100% real catalog/ledger/WIP, zero ECU fallback or fake math)
    const matchedPart = partsStore.find(
      p =>
        (rawPartId && (p.id === rawPartId || p.code === rawPartId)) ||
        (rawPartCode && (p.code === rawPartCode || p.id === rawPartCode))
    );
    if (!matchedPart) {
      return res.status(404).json({
        success: false,
        code: 'PREFLIGHT_PART_NOT_FOUND',
        error: `قطعه مورد نظر (${rawPartCode || rawPartId}) در کاتالوگ قطعات یافت نشد.`,
      });
    }

    // Strict lookup: NEVER fall back to BOM-ECU-ANTI-THEFT or any other part's BOM!
    const bom =
      getAllBoms().find(
        b =>
          b.isActive &&
          (b.assemblyPartId === matchedPart.id ||
            b.assemblyPartCode === matchedPart.code ||
            (rawPartId && (b.assemblyPartId === rawPartId || b.assemblyPartCode === rawPartId)) ||
            (rawPartCode && (b.assemblyPartCode === rawPartCode || b.assemblyPartId === rawPartCode)))
      ) ||
      getAllBoms().find(
        b =>
          b.assemblyPartId === matchedPart.id ||
          b.assemblyPartCode === matchedPart.code
      ) ||
      null;

    const activeParentRouting =
      routingsStore.find(r => r.partId === matchedPart.id || r.partCode === matchedPart.code) || null;

    const warnings: string[] = [];
    if (!bom || !Array.isArray(bom.components) || bom.components.length === 0) {
      warnings.push(
        `برای قطعه «${matchedPart.name}» (${matchedPart.code}) هیچ ساختار درخت محصول (BOM) ثبت نشده است. لطفاً ابتدا BOM قطعه را ثبت نمایید.`
      );
      const emptyResponse: PreMoPreflightResponse = {
        partId: matchedPart.id,
        partCode: matchedPart.code,
        partName: matchedPart.name,
        carModel: matchedPart.carModel || 'عمومی',
        targetQuantity,
        hasBom: false,
        bomStatus: 'MISSING_BOM',
        bomId: null,
        bomVersion: null,
        hasActiveRouting: Boolean(activeParentRouting),
        routingId: activeParentRouting?.id || null,
        routingVersion: activeParentRouting?.version || null,
        components: [],
        summary: {
          totalComponentsCount: 0,
          subAssemblyComponentsCount: 0,
          componentsWithShortageCount: 0,
          subMoRequiredCount: 0,
          allMaterialsReady: false,
          totalBlockedOrQuarantinedQty: 0,
          totalReservedQty: 0,
        },
        warnings,
        evaluatedAt: new Date().toISOString(),
      };
      return res.json({ success: true, data: emptyResponse });
    }

    const { balances: detailedBalances } = calculateDetailedStockBalances(
      inventoryDocsStore,
      reservationsStore,
      partsStore,
      serverQcHoldStore
    );

    const evaluatedComponents: PreflightComponentEvaluation[] = [];
    let totalBlockedOrQuarantinedQty = 0;
    let totalReservedQty = 0;

    for (const comp of bom.components) {
      const requiredPerUnit = Number(comp.quantityPerAssembly || 0);
      const scrapAllowancePercent = Number(comp.scrapAllowancePercent || 0);
      const isDiscrete = String(comp.unit || 'PCS').toUpperCase() === 'PCS';
      const rawBaseReq = targetQuantity * requiredPerUnit;
      const baseRequiredQty = isDiscrete ? Math.ceil(rawBaseReq) : Number(rawBaseReq.toFixed(3));
      const totalRequiredQty = baseRequiredQty;

      const compBalances = detailedBalances.filter(
        (b: any) => b.partId === comp.componentPartId || b.partCode === comp.componentPartCode
      );

      let availableWarehouseQty = 0;
      let reservedWarehouseQty = 0;
      let blockedOrQuarantinedQty = 0;
      let wipWarehouseQty = 0;

      for (const sb of compBalances as any[]) {
        const onHand = Math.max(0, Number(sb.onHandQty ?? sb.physicalQty ?? 0));
        const reserved = Math.max(0, Number(sb.reservedQty ?? 0));
        const avail = Math.max(0, Number(sb.availableQty ?? onHand - reserved));
        const qStatus = String(sb.qualityStatus || 'AVAILABLE').toUpperCase();
        const isWipWh = String(sb.warehouseId || '').toUpperCase().includes('WIP');

        reservedWarehouseQty += reserved;
        if (qStatus !== 'AVAILABLE') {
          blockedOrQuarantinedQty += onHand;
        } else if (isWipWh) {
          wipWarehouseQty += avail;
        } else {
          availableWarehouseQty += avail;
        }
      }

      const compRouting =
        (comp.subRoutingId ? routingsStore.find(r => r.id === comp.subRoutingId) : undefined) ||
        routingsStore.find(r => r.partId === comp.componentPartId || r.partCode === comp.componentPartCode) ||
        null;

      const activeCompMos = manufacturingOrdersStore.filter(
        m =>
          (m.partId === comp.componentPartId || m.partCode === comp.componentPartCode) &&
          ['RELEASED', 'IN_PROGRESS'].includes(String(m.status))
      );

      const stageMap = new Map<number, PreflightWipStageBuffer>();
      if (compRouting && Array.isArray(compRouting.operations)) {
        for (const op of compRouting.operations) {
          stageMap.set(Number(op.stepNumber), {
            stepNumber: Number(op.stepNumber),
            operationName: op.stepName,
            workstation: op.machineName || 'ایستگاه تولید',
            availableWipQty: 0,
            inProcessQty: 0,
            status: 'SHORTAGE',
          });
        }
      }

      let shopFloorAvailableWipQty = 0;
      for (const mo of activeCompMos) {
        const ops = Array.isArray(mo.operations) ? mo.operations : [];
        for (let i = 0; i < ops.length; i++) {
          const op: any = ops[i];
          const stepNum = Number(op.stepNumber);
          const buffered = Math.max(
            0,
            Number(op.availableNextInputQty ?? op.completedQuantity ?? op.completedQty ?? 0)
          );
          const inProc = Math.max(0, Number(op.inProcessQuantity ?? op.inProcessQty ?? 0));
          const existing = stageMap.get(stepNum) || {
            stepNumber: stepNum,
            operationName: op.stepName,
            workstation: op.machineName || 'ایستگاه کارگاهی',
            availableWipQty: 0,
            inProcessQty: 0,
            status: 'SHORTAGE' as const,
          };
          existing.availableWipQty += buffered;
          existing.inProcessQty += inProc;
          stageMap.set(stepNum, existing);
          if (i === ops.length - 1) {
            shopFloorAvailableWipQty += buffered;
          }
        }
      }

      const availableWipQty = Number((wipWarehouseQty + shopFloorAvailableWipQty).toFixed(3));
      const totalAvailableQty = Number((availableWarehouseQty + availableWipQty).toFixed(3));
      const rawShortage = Math.max(0, Number((totalRequiredQty - totalAvailableQty).toFixed(3)));

      const overrideSubMoRaw =
        subMoOverrides &&
        (subMoOverrides[comp.id] !== undefined
          ? subMoOverrides[comp.id]
          : subMoOverrides[comp.componentPartId] !== undefined
            ? subMoOverrides[comp.componentPartId]
            : subMoOverrides[comp.componentPartCode]);

      if (overrideSubMoRaw !== undefined) {
        const parsedOverride = Number(overrideSubMoRaw);
        if (!Number.isFinite(parsedOverride) || parsedOverride < 0) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_SUB_MO_QUANTITY',
            error: `تعداد دستور ساخت فرعی (Sub-MO) برای قطعه "${comp.componentPartName}" باید عددی معتبر و غیرمنفی باشد.`,
          });
        }
      }

      const isSubMoCandidate = Boolean(comp.subMoRequired || comp.componentType === 'WIP_SUB_PART');
      const proposedSubMoQty =
        overrideSubMoRaw !== undefined
          ? Number(overrideSubMoRaw)
          : isSubMoCandidate
            ? rawShortage
            : 0;
      const effectiveCoverage = totalAvailableQty + (overrideSubMoRaw !== undefined ? Number(overrideSubMoRaw) : 0);
      const shortageQty =
        overrideSubMoRaw !== undefined
          ? Math.max(0, Number((totalRequiredQty - effectiveCoverage).toFixed(3)))
          : rawShortage;

      const stages = Array.from(stageMap.values())
        .sort((a, b) => a.stepNumber - b.stepNumber)
        .map(st => ({
          ...st,
          status: (st.availableWipQty >= totalRequiredQty
            ? 'SUFFICIENT'
            : st.availableWipQty > 0 || st.inProcessQty > 0
              ? 'PARTIAL'
              : 'SHORTAGE') as 'SUFFICIENT' | 'PARTIAL' | 'SHORTAGE',
        }));

      totalBlockedOrQuarantinedQty += blockedOrQuarantinedQty;
      totalReservedQty += reservedWarehouseQty;

      evaluatedComponents.push({
        componentId: comp.id,
        componentPartId: comp.componentPartId,
        componentCode: comp.componentPartCode,
        componentName: comp.componentPartName,
        componentType: comp.componentType,
        joiningProcess: comp.joiningProcess,
        stageJoinedStepNumber: comp.stageJoinedStepNumber,
        requiredPerUnit,
        unit: comp.unit,
        scrapAllowancePercent,
        baseRequiredQty,
        totalRequiredQty,
        availableWarehouseQty: Number(availableWarehouseQty.toFixed(3)),
        reservedWarehouseQty: Number(reservedWarehouseQty.toFixed(3)),
        blockedOrQuarantinedQty: Number(blockedOrQuarantinedQty.toFixed(3)),
        availableWipQty,
        totalAvailableQty,
        shortageQty,
        coveragePercent:
          totalRequiredQty > 0 ? Math.min(100, Math.round((totalAvailableQty / totalRequiredQty) * 100)) : 100,
        subMoRequired: isSubMoCandidate,
        proposedSubMoQty,
        hasActiveRouting: Boolean(compRouting),
        activeRoutingId: compRouting?.id,
        stages,
      });
    }

    const componentsWithShortageCount = evaluatedComponents.filter(c => c.shortageQty > 0).length;
    const subMoRequiredCount = evaluatedComponents.filter(c => c.subMoRequired && c.shortageQty > 0).length;
    const subAssemblyComponentsCount = evaluatedComponents.filter(c => c.subMoRequired).length;

    const responseData: PreMoPreflightResponse = {
      partId: matchedPart.id,
      partCode: matchedPart.code,
      partName: matchedPart.name,
      carModel: matchedPart.carModel || bom.carModel || 'عمومی',
      targetQuantity,
      hasBom: true,
      bomStatus: 'ACTIVE_BOM',
      bomId: bom.id,
      bomVersion: bom.version,
      hasActiveRouting: Boolean(activeParentRouting),
      routingId: activeParentRouting?.id || null,
      routingVersion: activeParentRouting?.version || null,
      components: evaluatedComponents,
      summary: {
        totalComponentsCount: evaluatedComponents.length,
        subAssemblyComponentsCount,
        componentsWithShortageCount,
        subMoRequiredCount,
        allMaterialsReady: componentsWithShortageCount === 0,
        totalBlockedOrQuarantinedQty: Number(totalBlockedOrQuarantinedQty.toFixed(3)),
        totalReservedQty: Number(totalReservedQty.toFixed(3)),
      },
      warnings,
      evaluatedAt: new Date().toISOString(),
    };

    return res.json({ success: true, data: responseData });
  } catch (err: any) {
    const status = err instanceof EngineeringMasterDataError ? err.statusCode : 500;
    return res.status(status).json({
      success: false,
      code: err instanceof EngineeringMasterDataError ? err.code : undefined,
      error: err?.message || 'خطا در بررسی پیش‌نیاز و موجودی دستور ساخت (Pre-MO Preflight)',
    });
  }
};

apiRouter.get('/wip/mo-preflight', handleMoPreflight);
apiRouter.post('/wip/mo-preflight', handleMoPreflight);

apiRouter.get('/production/product-structures', (_req: Request, res: Response) => {
  reconcileAllPartReferencesFromCatalog();
  res.json({ success: true, count: productStructuresStore.length, data: productStructuresStore });
});

apiRouter.post('/production/product-structures', async (req: Request, res: Response) => {
  try {
    const incoming = Array.isArray(req.body?.structures)
      ? req.body.structures
      : Array.isArray(req.body)
        ? req.body
        : null;
    if (!incoming) {
      return res.status(400).json({ success: false, error: 'ساختار محصول نامعتبر است (structures array الزامی است).' });
    }
    productStructuresStore = incoming;
    reconcileAllPartReferencesFromCatalog();
    await persistInventoryAppState();
    res.json({
      success: true,
      message: 'ساختارهای درختی محصول با موفقیت در پایگاه داده ذخیره شدند.',
      count: productStructuresStore.length,
      data: productStructuresStore,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'خطا در ذخیره‌سازی ساختار محصول' });
  }
});

apiRouter.post('/production/boms/generate-sub-mos', async (req: Request, res: Response) => {
  try {
    const {
      bomId,
      plannedQty = 500,
      masterMoNumber = `MO-${Date.now()}`,
      startDate,
      dueDate,
      componentIds,
    } = req.body || {};

    const numericPlannedQty = Number(plannedQty);
    if (!Number.isFinite(numericPlannedQty) || numericPlannedQty <= 0) {
      return res.status(400).json({ success: false, error: 'تیراژ برنامه‌ریزی‌شده باید عددی بزرگ‌تر از صفر باشد.' });
    }

    const bom = getAllBoms().find(b => b.id === bomId);
    if (!bom) {
      return res.status(404).json({ success: false, error: 'BOM مورد نظر یافت نشد.' });
    }

    let subComponents = bom.components.filter(c => c.subMoRequired);
    if (Array.isArray(componentIds) && componentIds.length > 0) {
      const allowedSet = new Set(componentIds.map(String));
      subComponents = subComponents.filter(c => allowedSet.has(c.id) || allowedSet.has(c.componentPartCode));
    }
    if (subComponents.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'در این BOM هیچ زیرقطعه نیازمند صدور دستور ساخت فرعی (Sub-MO) انتخاب نشده است.',
      });
    }

    // Strict pre-flight validation: no silent fallback or fake PLANNED status when a Part or Routing is missing
    const missingComponents: Array<{
      componentId: string;
      componentPartCode: string;
      componentPartName: string;
      reason: string;
    }> = [];

    const resolvedPlans = subComponents.map(c => {
      const codeUpper = String(c.componentPartCode || '').trim().toUpperCase();
      const matchedPart = partsStore.find(
        p => p.id === c.componentPartId || String(p.code || '').trim().toUpperCase() === codeUpper,
      );
      const routing =
        (c.subRoutingId ? routingsStore.find(r => r.id === c.subRoutingId) : undefined) ||
        (matchedPart
          ? routingsStore.find(
              r => r.partId === matchedPart.id || String(r.partCode || '').trim().toUpperCase() === matchedPart.code.toUpperCase(),
            )
          : undefined);

      if (!matchedPart) {
        missingComponents.push({
          componentId: c.id,
          componentPartCode: c.componentPartCode,
          componentPartName: c.componentPartName,
          reason: 'قطعه فرعی در کاتالوگ مرکزی قطعات (Parts) تعریف نشده است.',
        });
      } else if (!routing || !Array.isArray(routing.operations) || routing.operations.length === 0) {
        missingComponents.push({
          componentId: c.id,
          componentPartCode: c.componentPartCode,
          componentPartName: c.componentPartName,
          reason: 'مسیر تولید مصوب (Routing) با ایستگاه‌های عملیاتی برای این زیرقطعه تعریف نشده است.',
        });
      }

      return { component: c, matchedPart, routing };
    });

    if (missingComponents.length > 0) {
      return res.status(400).json({
        success: false,
        error: `صدور دستور ساخت فرعی به دلیل ناقص بودن مسیر تولید (${missingComponents.length} مورد) متوقف شد. لطفاً ابتدا مسیر تولید را در بخش اطلاعات پایه / Routings تعریف کنید.`,
        missingComponents,
      });
    }

    const sourceStockBalanceIdsByPart = (req.body?.sourceStockBalanceIds && typeof req.body.sourceStockBalanceIds === 'object')
      ? req.body.sourceStockBalanceIds
      : {};

    if (isDatabaseUrlConfigured()) {
      try {
        const batchItems = resolvedPlans.map(({ component: c, matchedPart, routing }) => {
          const reqQty = Math.ceil(
            numericPlannedQty * Number(c.quantityPerAssembly || 1) * (1 + (Number(c.scrapAllowancePercent) || 0) / 100),
          );
          const explicitSourceId = typeof sourceStockBalanceIdsByPart[matchedPart!.id] === 'string'
            ? sourceStockBalanceIdsByPart[matchedPart!.id].trim()
            : (typeof sourceStockBalanceIdsByPart[c.componentPartCode] === 'string'
              ? sourceStockBalanceIdsByPart[c.componentPartCode].trim()
              : undefined);
          return {
            componentId: c.id,
            partId: matchedPart!.id,
            partCode: matchedPart!.code,
            partName: matchedPart!.name,
            routingId: routing!.id,
            requiredQty: reqQty,
            unit: c.unit,
            stageJoined: c.stageJoinedStepNumber || 30,
            sourceStockBalanceId: explicitSourceId || undefined,
          };
        });

        const createdSubMos = await createSubManufacturingOrdersBatchDb({
          masterMoNumber: String(masterMoNumber).trim(),
          bomId: bom.id,
          bomAssemblyPartCode: bom.assemblyPartCode,
          startDate: typeof startDate === 'string' && startDate ? startDate : undefined,
          dueDate:
            typeof dueDate === 'string' && dueDate
              ? dueDate
              : new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
          createdBy: 'موتور انفجار BOM (SAP PP)',
          items: batchItems,
        });

        return res.status(201).json({
          success: true,
          message: `تعداد ${createdSubMos.length} دستور ساخت فرعی (Sub-MO) واقعی به‌صورت یکپارچه و اتمیک در PostgreSQL ایجاد و ذخیره گردید.`,
          data: createdSubMos,
        });
      } catch (err: any) {
        const statusCode = err instanceof WipServiceError ? err.statusCode : 500;
        return res.status(statusCode).json({
          success: false,
          conflict: err instanceof WipServiceError ? err.conflict : false,
          error: err?.message || 'خطا در ایجاد اتمیک دستورات ساخت فرعی در PostgreSQL',
        });
      }
    }

    const parentMo = manufacturingOrdersStore.find(
      m => m.moNumber === String(masterMoNumber).trim() || m.id === String(masterMoNumber).trim(),
    );

    const createdMoIds = new Set<string>();
    const createdMoNumbers = new Set<string>();
    const createdSubMos: any[] = [];

    for (const plan of resolvedPlans) {
      const { component: c, matchedPart, routing } = plan;
      const reqQty = Math.ceil(
        numericPlannedQty * Number(c.quantityPerAssembly || 1) * (1 + (Number(c.scrapAllowancePercent) || 0) / 100),
      );

      const moResult = createManufacturingOrder({
        partId: matchedPart!.id,
        partCode: matchedPart!.code,
        routingId: routing!.id,
        parentMoId: parentMo?.id,
        parentMoNumber: String(masterMoNumber).trim() || parentMo?.moNumber,
        bomId: bom.id,
        targetQuantity: reqQty,
        initialInputQuantity: 0,
        startDate: typeof startDate === 'string' && startDate ? startDate : undefined,
        dueDate:
          typeof dueDate === 'string' && dueDate
            ? dueDate
            : new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
        notes: `دستور ساخت فرعی (Sub-MO) منشعب از BOM «${bom.assemblyPartCode}» و دستور کار اصلی ${masterMoNumber}`,
        createdBy: 'موتور انفجار BOM (SAP PP)',
      });

      if (!moResult.success || !moResult.data) {
        if (createdMoIds.size > 0) {
          deleteManufacturingOrdersFromWipEngine({ moIds: createdMoIds, moNumbers: createdMoNumbers });
        }
        return res.status(400).json({
          success: false,
          error: moResult.error || `خطا در ایجاد دستور ساخت فرعی برای «${c.componentPartCode}»`,
        });
      }

      createdMoIds.add(moResult.data.id);
      createdMoNumbers.add(moResult.data.moNumber);
      createdSubMos.push({
        moId: moResult.data.id,
        subMoNumber: moResult.data.moNumber,
        masterMoNumber: String(masterMoNumber).trim(),
        componentPartCode: matchedPart!.code,
        componentPartName: matchedPart!.name,
        requiredQty: reqQty,
        unit: c.unit,
        stageJoined: c.stageJoinedStepNumber || 30,
        routingId: routing!.id,
        routingVersion: routing!.version,
        operationsCount: moResult.data.operations.length,
        operations: moResult.data.operations.map(op => ({
          stepNumber: op.stepNumber,
          stepCode: op.stepCode,
          stepName: op.stepName,
          machineName: op.machineName,
        })),
        status: moResult.data.status,
        createdAt: moResult.data.createdAt,
      });
    }

    await persistProductionWipState();
    await persistInventoryAppState();

    return res.status(201).json({
      success: true,
      message: `تعداد ${createdSubMos.length} دستور ساخت فرعی (Sub-MO) واقعی مبتنی بر مسیر تولید مصوب در کارگاه ایجاد و ذخیره گردید.`,
      data: createdSubMos,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطا در صدور دستورات ساخت فرعی' });
  }
});

/**
 * 7.2. Parallel Production, Co-Production & Split/Merge Flows
 */
apiRouter.get('/production/parallel-flows', (_req: Request, res: Response) => {
  const flows = getAllParallelFlows();
  res.json({ success: true, count: flows.length, data: flows });
});

apiRouter.post('/production/parallel-flows', async (req: Request, res: Response) => {
  try {
    const saved = saveParallelFlow(req.body);
    await persistInventoryAppState();
    res.json({ success: true, message: 'جریان تولید موازی با موفقیت ذخیره گردید.', data: saved });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.delete('/production/parallel-flows/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف جریان تولید موازی')) return;
  const { id } = req.params;
  const deleted = deleteParallelFlow(id);
  if (deleted) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'جریان تولید موازی با موفقیت حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'جریان تولید موازی یافت نشد.' });
  }
});

/**
 * 7.3. Traceability Lot & Batch Tag Issuance
 */
apiRouter.get('/production/traceability/history', (_req: Request, res: Response) => {
  const tags = getAllTraceabilityTags();
  res.json({ success: true, count: tags.length, data: tags });
});

apiRouter.post('/production/traceability/generate-tag', async (req: Request, res: Response) => {
  try {
    const tag = issueTraceabilityTag(req.body);
    await persistInventoryAppState();
    res.json({ success: true, message: 'شناسه بچ و کارت رهگیری استاندارد با موفقیت صادر شد.', data: tag });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * 8. Dies & Molds (قالب‌های پرس و سنبه ماتریس)
 */
apiRouter.get('/dies', (req: Request, res: Response) => {
  const { partId, processType, status, search } = req.query;
  let result = [...diesStore];

  if (partId && typeof partId === 'string') {
    result = result.filter(d => d.partId === partId);
  }
  if (processType && typeof processType === 'string') {
    result = result.filter(d => d.processType === processType);
  }
  if (status && typeof status === 'string') {
    result = result.filter(d => d.status === status);
  }
  if (search && typeof search === 'string') {
    const q = search.toLowerCase();
    result = result.filter(d =>
      d.code.toLowerCase().includes(q) ||
      d.name.toLowerCase().includes(q) ||
      d.partName.toLowerCase().includes(q) ||
      d.location.toLowerCase().includes(q)
    );
  }

  res.json({ success: true, count: result.length, data: result });
});

apiRouter.post('/dies', async (req: Request, res: Response) => {
  const payload: Partial<DieMold> = req.body;
  if (!payload.code || !payload.name || !payload.partId) {
    return res.status(400).json({ success: false, error: 'کد قالب، عنوان قالب و قطعه مربوطه الزامی هستند.' });
  }

  const syncDieToPostgres = async (dieObj: DieMold) => {
    if (!isDatabaseUrlConfigured()) return;
    try {
      const prisma = getPrismaClient();
      const code = String(dieObj.code || '').trim().toUpperCase();
      if (!code) return;
      const existingDbDie = await prisma.die.findFirst({
        where: { OR: [{ code }, { id: dieObj.id }] },
      });
      let dbPart =
        dieObj.partId || dieObj.partCode
          ? await prisma.part.findFirst({
              where: {
                OR: [
                  ...(dieObj.partId ? [{ id: dieObj.partId }] : []),
                  ...(dieObj.partCode ? [{ partNumber: dieObj.partCode }] : []),
                ],
              },
            })
          : null;
      if (!dbPart) {
        dbPart = await prisma.part.findFirst();
      }
      if (!dbPart) return;

      const diePt = String(dieObj.processType || '').toUpperCase();
      const mappedDieType =
        diePt === 'BLANKING' || diePt === 'SHEARING'
          ? 'BLANKING_DIE'
          : diePt === 'DRAWING'
            ? 'DRAWING_DIE'
            : diePt === 'TRIMMING'
              ? 'TRIMMING_DIE'
              : diePt === 'PIERCING' || diePt === 'PUNCH'
                ? 'PIERCING_DIE'
                : 'FORMING_DIE';

      const rawDieStatus = String(dieObj.status || 'READY').toUpperCase();
      const mappedStatus =
        rawDieStatus === 'IN_USE' || rawDieStatus === 'ON_MACHINE'
          ? 'ON_MACHINE'
          : rawDieStatus === 'UNDER_MAINTENANCE' || rawDieStatus === 'REPAIR' || rawDieStatus === 'MAINTENANCE'
            ? 'MAINTENANCE'
            : rawDieStatus === 'CALIBRATION'
              ? 'CALIBRATION'
              : rawDieStatus === 'SCRAPPED' || rawDieStatus === 'RETIRED'
                ? 'RETIRED'
                : 'READY';
      const dbDie = existingDbDie
        ? await prisma.die.update({
            where: { id: existingDbDie.id },
            data: {
              name: dieObj.name,
              partId: dbPart.id,
              dieType: mappedDieType as any,
              tonnageRequired: Number(dieObj.requiredTonnage) || 100,
              totalStrokeTarget: Number(dieObj.strokeLifeTarget) || 250000,
              currentStrokes: Number(dieObj.currentStrokes) || 0,
              storageLocation: dieObj.location || existingDbDie.storageLocation || 'انبار قالب‌ها',
              status: mappedStatus as any,
              active: true,
            },
          })
        : await prisma.die.create({
            data: {
              id: dieObj.id,
              code,
              name: dieObj.name,
              partId: dbPart.id,
              dieType: mappedDieType as any,
              tonnageRequired: Number(dieObj.requiredTonnage) || 100,
              totalStrokeTarget: Number(dieObj.strokeLifeTarget) || 250000,
              currentStrokes: Number(dieObj.currentStrokes) || 0,
              storageLocation: dieObj.location || 'انبار قالب‌ها',
              status: mappedStatus as any,
              active: true,
            },
          });

      // Sync explicit expert exclusions into MachineDieCompatibility using setupDifficulty = 'EXCLUDED'
      const excludedCodes = new Set(
        (dieObj.excludedMachineCodes || []).map(c => String(c || '').trim().toUpperCase()).filter(Boolean)
      );
      const excludedIds = new Set(
        (dieObj.excludedMachineIds || []).map(id => String(id || '').trim()).filter(Boolean)
      );
      const dbMachines = await prisma.machine.findMany();
      // Remove stale exclusion rows for this die
      await prisma.machineDieCompatibility.deleteMany({
        where: {
          dieId: dbDie.id,
          setupDifficulty: 'EXCLUDED',
        },
      });
      for (const m of dbMachines) {
        const isExcluded =
          excludedIds.has(m.id) || excludedCodes.has(String(m.code || '').trim().toUpperCase());
        if (isExcluded) {
          await prisma.machineDieCompatibility.upsert({
            where: {
              machineId_dieId: {
                machineId: m.id,
                dieId: dbDie.id,
              },
            },
            update: {
              isOptimal: false,
              setupDifficulty: 'EXCLUDED',
              notes: '[EXCLUDED] مستثنی شده توسط کارشناس برای این قالب',
            },
            create: {
              machineId: m.id,
              dieId: dbDie.id,
              isOptimal: false,
              setupDifficulty: 'EXCLUDED',
              notes: '[EXCLUDED] مستثنی شده توسط کارشناس برای این قالب',
            },
          });
        }
      }
    } catch (err) {
      console.warn('[POST /api/dies] Warning syncing die & exclusions to PostgreSQL:', err);
    }
  };

  const part = partsStore.find(p => p.id === payload.partId);
  const existingIndex = diesStore.findIndex(d => d.id === payload.id || d.code === payload.code);

  if (existingIndex >= 0) {
    diesStore[existingIndex] = {
      ...diesStore[existingIndex],
      ...payload,
      excludedMachineCodes: payload.excludedMachineCodes ?? diesStore[existingIndex].excludedMachineCodes ?? [],
      excludedMachineIds: payload.excludedMachineIds ?? diesStore[existingIndex].excludedMachineIds ?? [],
      partCode: part ? part.code : diesStore[existingIndex].partCode,
      partName: part ? part.name : diesStore[existingIndex].partName,
    };
    await syncDieToPostgres(diesStore[existingIndex]);
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مشخصات قالب پرس و استثنائات ماشین در پایگاه داده به‌روزرسانی شد.', data: diesStore[existingIndex] });
  } else {
    const newDie: DieMold = {
      id: payload.id || `DIE-${Date.now()}`,
      code: payload.code,
      name: payload.name,
      partId: payload.partId,
      partCode: part ? part.code : '',
      partName: part ? part.name : '',
      processType: payload.processType || 'BLANKING',
      requiredTonnage: Number(payload.requiredTonnage) || 250,
      compatibleMachineCodes: payload.compatibleMachineCodes || [],
      excludedMachineCodes: payload.excludedMachineCodes || [],
      excludedMachineIds: payload.excludedMachineIds || [],
      strokeLifeTarget: Number(payload.strokeLifeTarget) || 250000,
      currentStrokes: Number(payload.currentStrokes) || 0,
      status: payload.status || 'READY',
      location: payload.location || 'انبار قالب‌ها',
      notes: payload.notes || '',
      isDemo: false,
    };
    diesStore.unshift(newDie);
    await syncDieToPostgres(newDie);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'قالب پرس جدید ثبت گردید.', data: newDie });
  }
});

apiRouter.delete('/dies/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف قالب پرس')) return;
  const { id } = req.params;
  diesStore = diesStore.filter(d => d.id !== id);
  await persistInventoryAppState();
  res.json({ success: true, message: 'قالب حذف گردید.' });
});

/**
 * 9. Operators & Line Technicians (اپراتورها و پرسنل خطوط)
 */
apiRouter.get('/operators', (req: Request, res: Response) => {
  const { hallId, shift } = req.query;
  let result = [...operatorsStore];
  if (hallId && typeof hallId === 'string') {
    result = result.filter(o => o.hallId === hallId);
  }
  if (shift && typeof shift === 'string') {
    result = result.filter(o => o.defaultShift === shift);
  }
  res.json({ success: true, count: result.length, data: result });
});

apiRouter.post('/operators', async (req: Request, res: Response) => {
  const payload: Partial<Operator> = req.body;
  if (!payload.fullName || !payload.personnelCode) {
    return res.status(400).json({ success: false, error: 'نام و کد پرسنلی اپراتور الزامی است.' });
  }

  const existingIndex = operatorsStore.findIndex(o => o.id === payload.id || o.personnelCode === payload.personnelCode);
  if (existingIndex >= 0) {
    operatorsStore[existingIndex] = { ...operatorsStore[existingIndex], ...payload };
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مشخصات اپراتور به‌روزرسانی شد.', data: operatorsStore[existingIndex] });
  } else {
    const newOp: Operator = {
      id: payload.id || `OPR-${Date.now()}`,
      personnelCode: payload.personnelCode,
      fullName: payload.fullName,
      skillProcessTypes: payload.skillProcessTypes || ['BLANKING'],
      defaultShift: payload.defaultShift || 'MORNING',
      phone: payload.phone || '',
      hallId: payload.hallId,
      active: payload.active !== undefined ? payload.active : true,
      isDemo: false,
    };
    operatorsStore.unshift(newOp);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'اپراتور جدید ثبت گردید.', data: newOp });
  }
});

apiRouter.delete('/operators/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف اپراتور')) return;
  const { id } = req.params;
  const initialCount = operatorsStore.length;
  operatorsStore = operatorsStore.filter(o => o.id !== id && o.personnelCode !== id);
  if (operatorsStore.length < initialCount) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'اپراتور با موفقیت حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'اپراتور مورد نظر یافت نشد.' });
  }
});

apiRouter.get('/operators/:id/timesheet', (req: Request, res: Response) => {
  const { id } = req.params;
  const op = operatorsStore.find(o => o.id === id || o.personnelCode === id);
  if (!op) {
    return res.status(404).json({ success: false, error: 'اپراتور یافت نشد.' });
  }

  const timesheet = {
    operator: op,
    summary: {
      totalHoursWorked: 168,
      productiveHours: 154,
      downtimeReportedHours: 14,
      totalPiecesProduced: 18450,
      totalScrapPieces: 112,
      scrapRatePercent: 0.61,
      overallEfficiencyPercent: 91.6,
      currentStatus: 'فعال در خط پرس ۲ (شیفت روز)',
    },
    shiftRecords: [
      {
        date: '۱۴۰۳/۰۸/۲۴',
        shift: 'صبح (۰۷:۰۰ - ۱۵:۰۰)',
        machineCode: 'PRS-800-01',
        partCode: 'SAPCO-ASSY-206-001',
        partName: 'مجموعه براکت رام زیر رادیاتور پژو ۲۰۶',
        plannedStrokes: 1200,
        actualProduced: 1180,
        scrapCount: 6,
        downtimeMin: 20,
        downtimeReason: 'تعویض کویل ورق و تنظیم روانکار',
        approvalStatus: 'تایید سرپرست شیفت',
      },
      {
        date: '۱۴۰۳/۰۸/۲۳',
        shift: 'صبح (۰۷:۰۰ - ۱۵:۰۰)',
        machineCode: 'PRS-400-01',
        partCode: 'SAPCO-ASSY-TAR-002',
        partName: 'مجموعه دیاق سپر جلو تارا با براکت ضربه‌گیر',
        plannedStrokes: 1400,
        actualProduced: 1420,
        scrapCount: 8,
        downtimeMin: 0,
        downtimeReason: '—',
        approvalStatus: 'تایید سرپرست شیفت',
      },
      {
        date: '۱۴۰۳/۰۸/۲۲',
        shift: 'صبح (۰۷:۰۰ - ۱۵:۰۰)',
        machineCode: 'PRS-250-01',
        partCode: 'SAPCO-PNL-206-003',
        partName: 'تقویتی گلگیر جلو چپ ۲۰۶',
        plannedStrokes: 950,
        actualProduced: 910,
        scrapCount: 14,
        downtimeMin: 45,
        downtimeReason: 'گیرپاژ پین پران قالب و سرویس سریع',
        approvalStatus: 'تایید سرپرست شیفت',
      },
      {
        date: '۱۴۰۳/۰۸/۲۱',
        shift: 'صبح (۰۷:۰۰ - ۱۵:۰۰)',
        machineCode: 'PRS-800-01',
        partCode: 'SAPCO-ASSY-SHH-004',
        partName: 'سینی محافظ فلزی زیر موتور شاهین',
        plannedStrokes: 1100,
        actualProduced: 1090,
        scrapCount: 5,
        downtimeMin: 15,
        downtimeReason: 'شارژ روغن هیدرولیک',
        approvalStatus: 'تایید سرپرست شیفت',
      },
    ],
  };

  res.json({ success: true, data: timesheet });
});

/**
 * 10. Factory Halls & Production Lines (سالن‌ها و خطوط تولید)
 */
apiRouter.get('/halls', (_req: Request, res: Response) => {
  res.json({ success: true, count: hallsStore.length, data: hallsStore });
});

const handleUpsertHall = async (req: Request, res: Response, explicitId?: string) => {
  const payload: Partial<FactoryHall> = req.body || {};
  const cleanCode = String(payload.code || '').trim();
  const cleanName = String(payload.name || '').trim();
  if (!cleanCode || !cleanName) {
    return res.status(400).json({ success: false, error: 'کد و نام سالن الزامی است.' });
  }

  const targetId = explicitId || (payload.id ? String(payload.id).trim() : undefined);
  const existingIndex = targetId
    ? hallsStore.findIndex(h => h.id === targetId)
    : hallsStore.findIndex(h => h.code === cleanCode);

  if (existingIndex >= 0) {
    const previous = hallsStore[existingIndex];
    const updated: FactoryHall = {
      ...previous,
      ...payload,
      id: previous.id,
      code: cleanCode,
      name: cleanName,
      type: payload.type || previous.type || 'STAMPING',
      supervisorName: payload.supervisorName !== undefined ? String(payload.supervisorName).trim() : previous.supervisorName,
      capacityDesc: payload.capacityDesc !== undefined ? String(payload.capacityDesc).trim() : previous.capacityDesc,
      description: payload.description !== undefined ? String(payload.description).trim() : previous.description,
      active: payload.active ?? previous.active ?? true,
    };
    hallsStore[existingIndex] = updated;

    // Cascade renamed hall name to all linked machines in memory and PostgreSQL
    if (previous.name !== updated.name) {
      machinesStore = machinesStore.map(m =>
        m.hallId === updated.id || m.location === previous.name
          ? { ...m, hallId: updated.id, location: updated.name }
          : m
      );
      if (isDatabaseUrlConfigured()) {
        try {
          const prisma = getPrismaClient();
          await prisma.machine.updateMany({
            where: { hallLocation: previous.name },
            data: { hallLocation: updated.name },
          });
        } catch (err) {
          console.warn('[KPIMS Halls] Failed to cascade hall rename to PostgreSQL machines:', err);
        }
      }
    }

    await persistInventoryAppState();
    invalidateAllApiReadCache();
    return res.json({ success: true, message: 'مشخصات و نام سالن با موفقیت به‌روزرسانی شد.', data: updated });
  }

  const newHall: FactoryHall = {
    id: targetId || `HALL-${Date.now()}`,
    code: cleanCode,
    name: cleanName,
    type: payload.type || 'STAMPING',
    supervisorName: String(payload.supervisorName || '').trim(),
    capacityDesc: String(payload.capacityDesc || '').trim(),
    description: String(payload.description || '').trim(),
    active: payload.active ?? true,
  };
  hallsStore.push(newHall);
  await persistInventoryAppState();
  invalidateAllApiReadCache();
  return res.status(201).json({ success: true, message: 'سالن جدید تعریف گردید.', data: newHall });
};

apiRouter.post('/halls', async (req: Request, res: Response) => {
  return handleUpsertHall(req, res);
});

apiRouter.put('/halls/:id', async (req: Request, res: Response) => {
  return handleUpsertHall(req, res, req.params.id);
});

apiRouter.delete('/halls/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف سالن تولید')) return;
  const { id } = req.params;
  const initialLen = hallsStore.length;
  hallsStore = hallsStore.filter(h => h.id !== id && h.code !== id);
  if (hallsStore.length < initialLen) {
    await persistInventoryAppState();
    invalidateAllApiReadCache();
    res.json({ success: true, message: 'سالن استقرار با موفقیت حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'سالن مورد نظر یافت نشد.' });
  }
});

/**
 * 11. Process Definitions Catalog (انواع فرایندهای تولید کارخانه)
 */
apiRouter.get('/processes', (_req: Request, res: Response) => {
  res.json({ success: true, count: processesStore.length, data: processesStore });
});

apiRouter.post('/processes', async (req: Request, res: Response) => {
  const payload = req.body;
  if (!payload.code || !payload.name) {
    return res.status(400).json({ success: false, error: 'کد و عنوان فرایند الزامی است.' });
  }
  const existingIndex = processesStore.findIndex(p => p.code === payload.code);
  if (existingIndex >= 0) {
    processesStore[existingIndex] = { ...processesStore[existingIndex], ...payload };
    await persistInventoryAppState();
    return res.json({ success: true, message: 'فرایند به‌روز شد.', data: processesStore[existingIndex] });
  } else {
    const newProc = {
      id: `PROC-${Date.now()}`,
      code: payload.code.toUpperCase().replace(/\s+/g, '_'),
      name: payload.name,
      category: payload.category || 'STAMPING',
      description: payload.description || '',
    };
    processesStore.push(newProc);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'فرایند جدید تعریف شد.', data: newProc });
  }
});

apiRouter.delete('/processes/:code', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف فرآیند تولید')) return;
  const { code } = req.params;
  const initialCount = processesStore.length;
  processesStore = processesStore.filter(p => p.code !== code);
  if (processesStore.length < initialCount) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'قابلیت فرآیندی حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'قابلیت فرآیندی یافت نشد.' });
  }
});

/**
 * 11.0. Steel Coil Material Grades (گریدهای فولاد و آلیاژهای کلاف ساپکو)
 */
let materialGradesStore = [
  { code: 'DC04', name: 'DC04 (کشش عمیق - Deep Drawing)', standard: 'EN 10130', yieldStrengthMpa: 210 },
  { code: 'ST14', name: 'ST14 (نورد سرد کیفیت کشش عالی)', standard: 'DIN 1623', yieldStrengthMpa: 220 },
  { code: 'ST12', name: 'ST12 (کشش معمولی تجاری)', standard: 'DIN 1623', yieldStrengthMpa: 280 },
  { code: 'DX51D', name: 'DX51D (گالوانیزه غوطه‌وری گرم)', standard: 'EN 10346', yieldStrengthMpa: 260 },
  { code: 'ST37', name: 'ST37 (فولاد ساختمانی و قطعات شاسی)', standard: 'DIN 17100', yieldStrengthMpa: 235 },
  { code: 'ST52', name: 'ST52 (استحکام بالا سازه‌ای)', standard: 'DIN 17100', yieldStrengthMpa: 355 },
  { code: 'DC01', name: 'DC01 (ورق روغنی نورد سرد تجاری)', standard: 'EN 10130', yieldStrengthMpa: 280 },
];

apiRouter.get('/material-grades', (_req: Request, res: Response) => {
  res.json({ success: true, count: materialGradesStore.length, data: materialGradesStore });
});

apiRouter.post('/material-grades', async (req: Request, res: Response) => {
  const payload = req.body;
  if (!payload.code || !payload.name) {
    return res.status(400).json({ success: false, error: 'کد و عنوان گرید الزامی است.' });
  }
  const existingIndex = materialGradesStore.findIndex(g => g.code.toUpperCase() === payload.code.toUpperCase());
  if (existingIndex >= 0) {
    materialGradesStore[existingIndex] = { ...materialGradesStore[existingIndex], ...payload };
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مشخصات گرید به‌روزرسانی شد.', data: materialGradesStore[existingIndex] });
  } else {
    const newGrade = {
      code: payload.code.toUpperCase().trim(),
      name: payload.name.trim(),
      standard: payload.standard || 'استاندارد ساپکو',
      yieldStrengthMpa: Number(payload.yieldStrengthMpa) || 240,
    };
    materialGradesStore.push(newGrade);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'گرید آلیاژ جدید با موفقیت ثبت شد.', data: newGrade });
  }
});

apiRouter.delete('/material-grades/:code', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف گرید آلیاژ')) return;
  const { code } = req.params;
  const initialCount = materialGradesStore.length;
  materialGradesStore = materialGradesStore.filter(g => g.code.toUpperCase() !== code.toUpperCase());
  if (materialGradesStore.length < initialCount) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'گرید آلیاژ با موفقیت حذف شد.' });
  } else {
    res.status(404).json({ success: false, error: 'گرید آلیاژ یافت نشد.' });
  }
});

/**
 * 11.1. Warehouses Master Data (انبارها و موقعیت‌ها)
 */
apiRouter.get('/warehouses', (_req: Request, res: Response) => {
  res.json({ success: true, count: warehousesStore.length, data: warehousesStore });
});

apiRouter.post('/warehouses', async (req: Request, res: Response) => {
  const payload: Partial<WarehouseDefinition> = req.body;
  if (!payload.name) {
    return res.status(400).json({ success: false, error: 'نام انبار الزامی است.' });
  }

  const code = payload.code || `WH-${Date.now().toString().slice(-4)}`;
  const existingIndex = warehousesStore.findIndex(w => w.id === payload.id || w.code === payload.code);

  if (existingIndex >= 0) {
    warehousesStore[existingIndex] = {
      ...warehousesStore[existingIndex],
      ...payload,
      locations: Array.isArray(payload.locations) && payload.locations.length > 0
        ? payload.locations
        : warehousesStore[existingIndex].locations,
    };
    await syncWarehousesToPostgres([warehousesStore[existingIndex]]);
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مشخصات انبار با موفقیت به‌روزرسانی شد.', data: warehousesStore[existingIndex] });
  } else {
    const newWarehouse: WarehouseDefinition = {
      id: payload.id || `WH-${Date.now()}`,
      code,
      name: payload.name,
      type: payload.type || 'RAW_MATERIALS',
      managerName: payload.managerName || '',
      locations: Array.isArray(payload.locations) && payload.locations.length > 0 ? payload.locations : [`LOC-${code}-01`],
    };
    warehousesStore.push(newWarehouse);
    await syncWarehousesToPostgres([newWarehouse]);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'انبار جدید با موفقیت ثبت شد.', data: newWarehouse });
  }
});

apiRouter.delete('/warehouses/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف انبار')) return;
  const { id } = req.params;
  const initialCount = warehousesStore.length;
  warehousesStore = warehousesStore.filter(w => w.id !== id && w.code !== id);
  if (warehousesStore.length < initialCount) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'انبار با موفقیت حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'انبار مورد نظر یافت نشد.' });
  }
});

/**
 * 11.2. Units of Measure Master Data (واحدهای سنجش و تبدیل)
 */
apiRouter.get('/units', (_req: Request, res: Response) => {
  const existingSymbols = new Set(unitsStore.map(u => String(u.symbol || '').trim().toUpperCase()));
  for (const def of CANONICAL_DEFAULT_UNITS) {
    if (!existingSymbols.has(def.symbol.toUpperCase())) {
      unitsStore.push({ ...def });
      existingSymbols.add(def.symbol.toUpperCase());
    }
  }
  res.json({ success: true, count: unitsStore.length, data: unitsStore });
});

apiRouter.post('/units', async (req: Request, res: Response) => {
  const payload: Partial<UnitDefinition> = req.body;
  if (!payload.symbol || !payload.title) {
    return res.status(400).json({ success: false, error: 'نماد و عنوان واحد الزامی هستند.' });
  }

  const existingIndex = unitsStore.findIndex(u => u.id === payload.id || u.symbol.toUpperCase() === payload.symbol?.toUpperCase());
  if (existingIndex >= 0) {
    unitsStore[existingIndex] = { ...unitsStore[existingIndex], ...payload };
    await syncUnitsToPostgres([unitsStore[existingIndex]]);
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مشخصات واحد سنجش به‌روزرسانی شد.', data: unitsStore[existingIndex] });
  } else {
    const newUnit: UnitDefinition = {
      id: payload.id || `UNIT-${Date.now()}`,
      symbol: payload.symbol.toUpperCase(),
      title: payload.title,
      description: payload.description || '',
      conversionFactorToKg: payload.conversionFactorToKg ? Number(payload.conversionFactorToKg) : undefined,
      isBaseUnit: payload.isBaseUnit || false,
    };
    unitsStore.push(newUnit);
    await syncUnitsToPostgres([newUnit]);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'واحد سنجش جدید با موفقیت تعریف گردید.', data: newUnit });
  }
});

apiRouter.delete('/units/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف واحد سنجش')) return;
  const { id } = req.params;
  const initialCount = unitsStore.length;
  unitsStore = unitsStore.filter(u => u.id !== id && u.symbol !== id);
  if (unitsStore.length < initialCount) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'واحد سنجش حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'واحد سنجش یافت نشد.' });
  }
});

/**
 * 11.3. Customers & Automakers Master Data (مشتریان و خودروسازان)
 */
apiRouter.get('/customers', (_req: Request, res: Response) => {
  res.json({ success: true, count: customersStore.length, data: customersStore });
});

apiRouter.post('/customers', async (req: Request, res: Response) => {
  const payload: Partial<CustomerDefinition> = req.body;
  if (!payload.name) {
    return res.status(400).json({ success: false, error: 'نام مشتری / شرکت طرف قرارداد الزامی است.' });
  }

  const existingIndex = customersStore.findIndex(c => c.id === payload.id || (payload.code && c.code === payload.code));
  if (existingIndex >= 0) {
    customersStore[existingIndex] = { ...customersStore[existingIndex], ...payload };
    await syncCustomersToPostgres([customersStore[existingIndex]]);
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مشخصات مشتری به‌روزرسانی شد.', data: customersStore[existingIndex] });
  } else {
    const newCustomer: CustomerDefinition = {
      id: payload.id || `CUST-${Date.now()}`,
      code: payload.code || `CUST-${Date.now().toString().slice(-4)}`,
      name: payload.name,
      contractType: payload.contractType || 'تامین قطعات پرسی بدنه',
      phone: payload.phone || '',
      email: payload.email || '',
      address: payload.address || '',
      isDefault: payload.isDefault || false,
    };
    customersStore.push(newCustomer);
    await syncCustomersToPostgres([newCustomer]);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'مشتری جدید با موفقیت ثبت گردید.', data: newCustomer });
  }
});

apiRouter.delete('/customers/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف مشتری')) return;
  const { id } = req.params;
  const initialCount = customersStore.length;
  customersStore = customersStore.filter(c => c.id !== id && c.code !== id);
  if (customersStore.length < initialCount) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'مشتری با موفقیت حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'مشتری یافت نشد.' });
  }
});

/**
 * 11.4. Work Shifts Master Data (شیفت‌های کاری)
 */
apiRouter.get('/shifts', (_req: Request, res: Response) => {
  res.json({ success: true, count: shiftsStore.length, data: shiftsStore });
});

apiRouter.post('/shifts', async (req: Request, res: Response) => {
  const payload: Partial<ShiftDefinition> = req.body;
  if (!payload.name) {
    return res.status(400).json({ success: false, error: 'نام شیفت کاری الزامی است.' });
  }

  const existingIndex = shiftsStore.findIndex(s => s.id === payload.id || s.code === payload.code);
  if (existingIndex >= 0) {
    shiftsStore[existingIndex] = { ...shiftsStore[existingIndex], ...payload };
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مشخصات شیفت به‌روزرسانی شد.', data: shiftsStore[existingIndex] });
  } else {
    const newShift: ShiftDefinition = {
      id: payload.id || `SHIFT-${Date.now()}`,
      code: payload.code || `SHIFT-${Date.now().toString().slice(-3)}`,
      name: payload.name,
      startTime: payload.startTime || '07:00',
      endTime: payload.endTime || '14:30',
      netWorkMinutes: Number(payload.netWorkMinutes) || 450,
      hasOvertime: payload.hasOvertime ?? true,
      overtimeStartTime: payload.overtimeStartTime || '15:00',
      overtimeEndTime: payload.overtimeEndTime || '17:00',
      overtimeMinutes: Number(payload.overtimeMinutes) || 120,
      overtimeDaysDescription: payload.overtimeDaysDescription || 'شنبه تا چهارشنبه',
      thursdayStatus: payload.thursdayStatus || 'OVERTIME_15_17',
      status: payload.status || 'ACTIVE',
    };
    shiftsStore.push(newShift);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'شیفت کاری جدید ثبت گردید.', data: newShift });
  }
});

apiRouter.delete('/shifts/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف شیفت کاری')) return;
  const { id } = req.params;
  const initialCount = shiftsStore.length;
  shiftsStore = shiftsStore.filter(s => s.id !== id && s.code !== id);
  if (shiftsStore.length < initialCount) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'شیفت کاری با موفقیت حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'شیفت کاری یافت نشد.' });
  }
});

/**
 * 11.5. Car Models & Product Families Master Data (مدل‌های خودرو و خانواده محصول)
 */
apiRouter.get('/car-models', (_req: Request, res: Response) => {
  res.json({ success: true, count: carModelsStore.length, data: carModelsStore });
});

apiRouter.post('/car-models', async (req: Request, res: Response) => {
  const payload: Partial<CarModel> = req.body;
  if (!payload.name) {
    return res.status(400).json({ success: false, error: 'نام مدل خودرو / خانواده محصول الزامی است.' });
  }

  const existingIndex = carModelsStore.findIndex(c => c.id === payload.id || (payload.code && c.code === payload.code));
  if (existingIndex >= 0) {
    carModelsStore[existingIndex] = { ...carModelsStore[existingIndex], ...payload };
    await persistInventoryAppState();
    return res.json({ success: true, message: 'مدل خودرو با موفقیت به‌روزرسانی شد.', data: carModelsStore[existingIndex] });
  } else {
    const newCarModel: CarModel = {
      id: payload.id || `CAR-${Date.now()}`,
      code: payload.code || `CAR-${Date.now().toString().slice(-4)}`,
      name: payload.name,
      oem: payload.oem || 'ایران‌خودرو (ساپکو)',
      description: payload.description || '',
      active: payload.active ?? true,
    };
    carModelsStore.push(newCarModel);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'مدل خودروی جدید با موفقیت ثبت شد.', data: newCarModel });
  }
});

apiRouter.delete('/car-models/:id', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف مدل خودرو')) return;
  const { id } = req.params;
  const initialCount = carModelsStore.length;
  carModelsStore = carModelsStore.filter(c => c.id !== id && c.code !== id);
  if (carModelsStore.length < initialCount) {
    await persistInventoryAppState();
    res.json({ success: true, message: 'مدل خودرو با موفقیت حذف گردید.' });
  } else {
    res.status(404).json({ success: false, error: 'مدل خودرو یافت نشد.' });
  }
});

/**
 * 11.6. Standard Operations Master Data (عملیات و ایستگاه‌های استاندارد تولید)
 * Supports both /api/operations and /api/master-data/operations (PostgreSQL table: operations)
 */
const handleListMasterOperations = async (_req: Request, res: Response) => {
  if (isEngineeringPostgresActive()) {
    try {
      const dbOps = await listMasterOperationsFromDb();
      // Never wipe non-empty snapshot cache when relational table has not been backfilled yet
      if (dbOps.length > 0 || operationsStore.length === 0) {
        operationsStore = [...dbOps];
      }
      return res.json({ success: true, count: dbOps.length, data: dbOps });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 500;
      return res.status(status).json({
        success: false,
        error: err?.message || 'خطا در دریافت لیست عملیات استاندارد از پایگاه داده PostgreSQL',
      });
    }
  }
  return res.json({ success: true, count: operationsStore.length, data: operationsStore });
};

const handleUpsertMasterOperation = async (req: Request, res: Response, explicitId?: string) => {
  const payload: Partial<OperationDefinition> & { processType?: string; isActive?: boolean } = req.body || {};
  if (!payload.name) {
    return res.status(400).json({ success: false, error: 'عنوان عملیات الزامی است.' });
  }

  if (isEngineeringPostgresActive()) {
    try {
      const targetId = explicitId || (payload.id ? String(payload.id).trim() : undefined);
      const existingOps = await listMasterOperationsFromDb();
      const existedBefore = existingOps.some(
        o => (targetId && o.id === targetId) || (payload.code && o.code === String(payload.code).trim())
      );

      const saved = await upsertMasterOperationInDb(payload, explicitId);
      const updatedOps = await listMasterOperationsFromDb();
      operationsStore = [...updatedOps];
      await persistInventoryAppState().catch(() => {});

      return res.status(existedBefore ? 200 : 201).json({
        success: true,
        message: existedBefore
          ? 'مشخصات عملیات استاندارد در پایگاه داده PostgreSQL به‌روزرسانی شد.'
          : 'عملیات استاندارد جدید در پایگاه داده PostgreSQL ثبت شد.',
        data: saved,
      });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 400;
      return res.status(status).json({
        success: false,
        code: err instanceof EngineeringMasterDataError ? err.code : undefined,
        error: err?.message || 'خطا در ثبت عملیات استاندارد در پایگاه داده PostgreSQL',
      });
    }
  }

  const targetId = explicitId || payload.id;
  const existingIndex = operationsStore.findIndex(
    o => (targetId && o.id === targetId) || (payload.code && o.code === payload.code)
  );
  if (existingIndex >= 0) {
    operationsStore[existingIndex] = {
      ...operationsStore[existingIndex],
      ...payload,
      id: operationsStore[existingIndex].id,
      cycleTimeSec:
        payload.cycleTimeSec !== undefined
          ? Number(payload.cycleTimeSec)
          : operationsStore[existingIndex].cycleTimeSec,
      setupTimeMin:
        payload.setupTimeMin !== undefined
          ? Number(payload.setupTimeMin)
          : operationsStore[existingIndex].setupTimeMin,
    };
    await persistInventoryAppState();
    return res.json({
      success: true,
      message: 'مشخصات عملیات با موفقیت به‌روزرسانی شد.',
      data: operationsStore[existingIndex],
    });
  } else {
    const newOperation: OperationDefinition = {
      id: targetId || `OP-${Date.now().toString().slice(-4)}`,
      code: payload.code || `OP-${Date.now().toString().slice(-3)}`,
      name: payload.name,
      stationType: payload.stationType || 'پرس یا ایستگاه مونتاژ',
      cycleTimeSec: Number(payload.cycleTimeSec) || 5.0,
      setupTimeMin: Number(payload.setupTimeMin) || 15,
      category: payload.category || 'STAMPING',
      description: payload.description || '',
      active: payload.active ?? true,
    };
    operationsStore.push(newOperation);
    await persistInventoryAppState();
    return res.status(201).json({
      success: true,
      message: 'عملیات استاندارد جدید با موفقیت ثبت شد.',
      data: newOperation,
    });
  }
};

const handleDeleteMasterOperation = async (req: Request, res: Response, rawId?: string) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف عملیات استاندارد')) return;
  const id = String(rawId || req.params.id || req.query.id || req.body?.id || req.body?.code || '').trim();
  if (!id) {
    return res.status(400).json({ success: false, error: 'شناسه یا کد عملیات جهت حذف الزامی است.' });
  }

  if (isEngineeringPostgresActive()) {
    try {
      const deleted = await deleteMasterOperationInDb(id);
      operationsStore = operationsStore.filter(o => o.id !== deleted.deletedId && o.code !== deleted.code);
      await persistInventoryAppState().catch(() => {});
      return res.json({
        success: true,
        message: 'عملیات استاندارد با موفقیت از پایگاه داده PostgreSQL حذف گردید.',
        data: deleted,
      });
    } catch (err: any) {
      const status = err instanceof EngineeringMasterDataError ? err.statusCode : 400;
      return res.status(status).json({
        success: false,
        code: err instanceof EngineeringMasterDataError ? err.code : undefined,
        error: err?.message || 'خطا در حذف عملیات استاندارد از پایگاه داده PostgreSQL',
      });
    }
  }

  const initialCount = operationsStore.length;
  operationsStore = operationsStore.filter(o => o.id !== id && o.code !== id);
  if (operationsStore.length < initialCount) {
    await persistInventoryAppState();
    return res.json({ success: true, message: 'عملیات استاندارد با موفقیت حذف گردید.' });
  } else {
    return res.status(404).json({ success: false, error: 'عملیات مورد نظر یافت نشد.' });
  }
};

apiRouter.get('/operations', handleListMasterOperations);
apiRouter.post('/operations', (req: Request, res: Response) => handleUpsertMasterOperation(req, res));
apiRouter.put('/operations/:id', (req: Request, res: Response) => handleUpsertMasterOperation(req, res, req.params.id));
apiRouter.put('/operations', (req: Request, res: Response) =>
  handleUpsertMasterOperation(req, res, String(req.body?.id || req.query.id || '').trim() || undefined)
);
apiRouter.delete('/operations/:id', (req: Request, res: Response) => handleDeleteMasterOperation(req, res, req.params.id));
apiRouter.delete('/operations', (req: Request, res: Response) => handleDeleteMasterOperation(req, res));

apiRouter.get('/master-data/operations', handleListMasterOperations);
apiRouter.post('/master-data/operations', (req: Request, res: Response) => handleUpsertMasterOperation(req, res));
apiRouter.put('/master-data/operations/:id', (req: Request, res: Response) =>
  handleUpsertMasterOperation(req, res, req.params.id)
);
apiRouter.put('/master-data/operations', (req: Request, res: Response) =>
  handleUpsertMasterOperation(req, res, String(req.body?.id || req.query.id || '').trim() || undefined)
);
apiRouter.delete('/master-data/operations/:id', (req: Request, res: Response) =>
  handleDeleteMasterOperation(req, res, req.params.id)
);
apiRouter.delete('/master-data/operations', (req: Request, res: Response) => handleDeleteMasterOperation(req, res));

/**
 * 12. Safe Sample Data Reset & Clean
 */
apiRouter.post('/demo-data/seed', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN'], 'بازنشانی داده‌های نمونه کارخانه')) return;
  // Re-seed sample data without wiping non-demo user data
  const realParts = partsStore.filter(p => !p.isDemo);
  const realMachines = machinesStore.filter(m => !m.isDemo);
  const realRoutings = routingsStore.filter(r => !r.isDemo);
  const realTx = transactionsStore.filter(t => !t.isDemo);
  const realDies = diesStore.filter(d => !d.isDemo);
  const realOps = operatorsStore.filter(o => !o.isDemo);

  partsStore = uniqueParts([...realParts, ...INITIAL_PARTS]);
  machinesStore = uniqueById([...realMachines, ...INITIAL_MACHINES]);
  routingsStore = uniqueById([...realRoutings, ...INITIAL_ROUTINGS]);
  transactionsStore = uniqueById([...realTx, ...INITIAL_TRANSACTIONS]);
  diesStore = uniqueById([...realDies, ...INITIAL_DIES_MOLDS]);
  operatorsStore = uniqueById([...realOps, ...INITIAL_OPERATORS]);
  plansStore = uniqueById([...INITIAL_PRODUCTION_PLANS]);
  coilsStore = uniqueById([...INITIAL_SAPCO_COILS]);
  physicalCoilsStore.length = 0;
  physicalCoilsStore.push(...INITIAL_PHYSICAL_COILS);
  inventoryDocsStore.length = 0;
  inventoryDocsStore.push(...INITIAL_INVENTORY_DOCUMENTS);
  contractsStore.length = 0;
  contractsStore.push(...INITIAL_SAPCO_CONTRACTS);
  reservationsStore.length = 0;
  reservationsStore.push(...INITIAL_INVENTORY_RESERVATIONS);

  reseedCustomerOrdersAndPlans();
  reseedProductionWipData();
  await persistProductionWipState();
  auditLogsStore.length = 0;
  auditLogsStore.push(...INITIAL_AUDIT_LOGS);
  await persistInventoryAppState();

  const summary = calculateInventoryLedger(transactionsStore, partsStore);
  res.json({
    success: true,
    message: 'داده‌های نمونه کارخانه (قطعات، قالب‌ها، اپراتورها، ماشین‌آلات، مسیرهای تولید، سفارشات و کار در جریان) با موفقیت بازنشانی شدند.',
    summary,
  });
});

const KNOWN_DEMO_DIE_CODES = new Set([
  'DIE-ECU-BLK-01',
  'DIE-ECU-BND-02',
  'DIE-ECU-PNC-03',
  'JIG-ECU-NUT15',
  'DIE-CMP-BLK-01',
  'DIE-CMP-BP-02',
  'JIG-CMP-BLT2',
  'JIG-ECU-CO2-ASY',
  'DIE-01',
  'DIE-02',
  'DIE-03',
  'DIE-04',
  'DIE-05',
  'DIE-06',
  'DIE-07',
  'DIE-08',
  'DIE-09',
  'DIE-10',
]);

const KNOWN_SEEDED_MACHINE_IDS = new Set([
  'MCH-001',
  'MCH-002',
  'MCH-003',
  'MCH-004',
  'MCH-005',
  'MCH-006',
  'MCH-007',
  'MCH-008',
  'MCH-009',
  'MCH-010',
]);

apiRouter.post('/demo-data/clean', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN'], 'پاکسازی کامل داده‌های نمونه')) return;

  partsStore = partsStore.filter(
    p => !p.isDemo && !String(p.code || '').startsWith('ECU-') && !String(p.code || '').startsWith('WIP-ECU')
  );
  routingsStore = routingsStore.filter(r => !r.isDemo && !String(r.partId || '').includes('ECU'));

  // Determine which machines and dies are actively referenced by user routings
  const referencedMachineIds = new Set<string>();
  const referencedDieIds = new Set<string>();
  for (const r of routingsStore) {
    for (const op of (r.operations || []) as any[]) {
      if (op.machineId) referencedMachineIds.add(op.machineId);
      if (Array.isArray(op.BackupMachineIds)) {
        op.BackupMachineIds.forEach((id: string) => referencedMachineIds.add(id));
      }
      if (op.dieId) referencedDieIds.add(op.dieId);
    }
  }

  machinesStore = machinesStore.filter(
    m => !m.isDemo && (!KNOWN_SEEDED_MACHINE_IDS.has(m.id) || referencedMachineIds.has(m.id))
  );
  diesStore = diesStore.filter(
    d =>
      !d.isDemo &&
      !KNOWN_DEMO_DIE_CODES.has(d.code) &&
      !KNOWN_DEMO_DIE_CODES.has(d.id) &&
      !String(d.code || '').includes('ECU') &&
      !String(d.code || '').includes('CMP-B')
  );
  transactionsStore = transactionsStore.filter(t => !t.isDemo);
  operatorsStore = operatorsStore.filter(o => !o.isDemo);
  setAllBoms(
    getAllBoms().filter(
      (b: any) => !b.isDemo && !String(b.partId || '').includes('ECU') && !String(b.code || '').includes('ECU')
    )
  );
  productStructuresStore = (productStructuresStore || []).filter(
    (ps: any) => !ps.isDemo && !String(ps.parentPartCode || '').includes('ECU')
  );

  // Clear demo maintenance requests, demo PRs, and SAP PP relational demo file
  maintenanceRequestsStore = (maintenanceRequestsStore || []).filter(
    (mr: any) => !['MR-01', 'MR-02', 'MR-03', 'MR-04'].includes(String(mr.id))
  );
  mrpPurchaseRequisitionsStore.length = 0;
  hydrateOeeConsumablesSnapshot({ purchaseRequisitions: [] });
  planSuggestionsStore.length = 0;

  try {
    const sapPpFile = path.resolve(process.cwd(), 'data', 'kpims-sap-pp-relational.json');
    if (fs.existsSync(sapPpFile)) {
      fs.writeFileSync(
        sapPpFile,
        JSON.stringify(
          { items: [], bomComponents: [], routingOperations: [], workOrders: [], productionLogs: [] },
          null,
          2
        ),
        'utf-8'
      );
    }
  } catch {
    // ignore
  }

  // Also clean demo rows in PostgreSQL while preserving real user records
  try {
    const prisma = getPrismaClient();
    if (prisma) {
      await prisma.die
        .deleteMany({
          where: {
            OR: [
              { code: { in: Array.from(KNOWN_DEMO_DIE_CODES) } },
              { id: { in: Array.from(KNOWN_DEMO_DIE_CODES) } },
            ],
          },
        })
        .catch(() => {});

      // Check ALL referencing tables in PostgreSQL before removing any seeded machine
      const [dbAssigns, dbRouteOps, dbReports, dbProdOps] = await Promise.all([
        prisma.machineAssignment.findMany({ select: { machineId: true } }).catch(() => []),
        prisma.routeOperation.findMany({ select: { machineId: true } }).catch(() => []),
        prisma.productionReport.findMany({ select: { machineId: true } }).catch(() => []),
        prisma.productionOperation.findMany({ select: { plannedMachineId: true } }).catch(() => []),
      ]);
      const dbRefMachines = new Set<string>([
        ...Array.from(referencedMachineIds),
        ...dbAssigns.map((o: any) => o.machineId).filter(Boolean),
        ...dbRouteOps.map((o: any) => o.machineId).filter(Boolean),
        ...dbReports.map((o: any) => o.machineId).filter(Boolean),
        ...dbProdOps.map((o: any) => o.plannedMachineId).filter(Boolean),
      ]);
      const unreferencedDemoMachineIds = Array.from(KNOWN_SEEDED_MACHINE_IDS).filter(id => !dbRefMachines.has(id));
      if (unreferencedDemoMachineIds.length > 0) {
        await prisma.machine
          .deleteMany({
            where: { id: { in: unreferencedDemoMachineIds } },
          })
          .catch(() => {});
      }
      // Also ensure machinesStore keeps any machine still referenced in PostgreSQL
      const keptMachineIds = new Set(machinesStore.map(m => m.id));
      for (const refId of dbRefMachines) {
        if (!keptMachineIds.has(refId)) {
          const fromInitial = INITIAL_MACHINES.find(m => m.id === refId);
          if (fromInitial) machinesStore.push(fromInitial);
        }
      }
    }
  } catch (dbErr) {
    console.warn('Prisma demo cleanup notice:', dbErr);
  }

  await persistInventoryAppState();
  await persistProductionWipState();

  const summary = calculateInventoryLedger(transactionsStore, partsStore);
  res.json({
    success: true,
    message:
      'کلیه اطلاعات نمونه و آزمایشی (قالب‌های نمونه ECU، ماشین‌آلات نمونه بدون استفاده، درخواست‌های نت و خرید آزمایشی) با موفقیت پاکسازی شدند و اطلاعات واقعی شما حفظ گردید.',
    summary,
  });
});

/**
 * 12.5 System Backup, Restore & Zero-Point Reset (ADMIN Only)
 */
const SAFE_BACKUP_FILENAME_RE = /^[a-zA-Z0-9._-]+\.json$/;

function getSystemBackupsDir(): string {
  const dir = path.resolve(process.cwd(), 'data', 'backups');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveSafeBackupPath(fileName: string): string | null {
  if (!fileName || !SAFE_BACKUP_FILENAME_RE.test(fileName) || fileName.includes('..')) {
    return null;
  }
  const baseDir = getSystemBackupsDir();
  const fullPath = path.resolve(baseDir, fileName);
  if (!fullPath.startsWith(baseDir + path.sep)) {
    return null;
  }
  return fullPath;
}

async function buildFullSystemBackupPayload(meta?: {
  label?: string;
  snapshotType?: 'CLEAN_BASELINE' | 'MANUAL_BACKUP' | 'PRE_RESET' | 'PRE_PURGE' | 'PRE_RESTORE';
  createdBy?: string;
}) {
  await refreshInMemoryStoresFromActivePostgres().catch(() => {});
  const prisma = getPrismaClient();
  let postgresOperational: any = {};
  if (prisma) {
    const [
      materialLots,
      materialContracts,
      materialContractTransactions,
      physicalCoils,
      contractCoilAllocations,
      coilIssueReturnRecords,
      stockBalances,
      inventoryDocuments,
      inventoryTransactions,
      inventoryReservations,
      customerOrders,
      productionPlans,
      purchaseRequisitions,
      manufacturingOrders,
      productionReports,
      productionScraps,
      productionTransfers,
      machineAssignments,
      qualityInspections,
      qualityNonconformances,
      qualityReworkOrders,
      boms,
      routings,
    ] = await Promise.all([
      prisma.materialLot.findMany().catch(() => []),
      prisma.materialContract.findMany({ include: { commercialLines: true } }).catch(() => []),
      prisma.materialContractTransaction.findMany().catch(() => []),
      prisma.physicalCoil.findMany().catch(() => []),
      prisma.contractCoilAllocation.findMany().catch(() => []),
      prisma.coilIssueReturnRecord.findMany().catch(() => []),
      prisma.stockBalance.findMany().catch(() => []),
      prisma.inventoryDocument.findMany({ include: { lines: true } }).catch(() => []),
      prisma.inventoryTransaction.findMany().catch(() => []),
      prisma.inventoryReservation.findMany().catch(() => []),
      prisma.customerOrder.findMany({ include: { orderLines: true } }).catch(() => []),
      prisma.productionPlan.findMany({ include: { planLines: true } }).catch(() => []),
      prisma.purchaseRequisition.findMany({ include: { lines: true } }).catch(() => []),
      prisma.manufacturingOrder.findMany({ include: { operations: true } }).catch(() => []),
      prisma.productionReport.findMany().catch(() => []),
      prisma.productionScrap.findMany().catch(() => []),
      prisma.productionTransfer.findMany().catch(() => []),
      prisma.machineAssignment.findMany().catch(() => []),
      prisma.qualityInspection.findMany().catch(() => []),
      prisma.qualityNonconformance.findMany().catch(() => []),
      prisma.qualityReworkOrder.findMany().catch(() => []),
      prisma.bom.findMany({ include: { items: true } }).catch(() => []),
      prisma.partRoute.findMany({ include: { operations: true } }).catch(() => []),
    ]);
    postgresOperational = {
      materialLots,
      materialContracts,
      materialContractTransactions,
      physicalCoils,
      contractCoilAllocations,
      coilIssueReturnRecords,
      stockBalances,
      inventoryDocuments,
      inventoryTransactions,
      inventoryReservations,
      customerOrders,
      productionPlans,
      purchaseRequisitions,
      manufacturingOrders,
      productionReports,
      productionScraps,
      productionTransfers,
      machineAssignments,
      qualityInspections,
      qualityNonconformances,
      qualityReworkOrders,
      boms,
      routings,
    };
  }

  return {
    version: 'KPIMS-ENTERPRISE-BACKUP-V2',
    createdAt: new Date().toISOString(),
    snapshotType: meta?.snapshotType || 'MANUAL_BACKUP',
    label: meta?.label || 'پشتیبان کامل سیستم',
    createdBy: meta?.createdBy || 'مدیر سیستم',
    inventoryState: buildInventoryAppStatePayload(),
    wipState: exportProductionWipSnapshotPayload(),
    postgresOperational,
  };
}

async function restorePostgresFromBackupPayload(backupObj: any): Promise<{ restoredTables: Record<string, number> }> {
  const restoredTables: Record<string, number> = {};
  const prisma = getPrismaClient();
  const pg = backupObj?.postgresOperational;
  if (!prisma || !pg || typeof pg !== 'object') {
    return { restoredTables };
  }

  // Step 1: Clear operational tables in strict FK-safe order so snapshot restore is an exact Point-in-Time rollback
  await executeSelectivePurge({
    mode: 'PURGE_MODULES',
    targetModules: [
      'QUALITY_RECORDS',
      'WIP_AND_MOS',
      'PRODUCTION_REPORTS',
      'PURCHASE_REQUISITIONS',
      'PLANS_AND_MRP',
      'INVENTORY_AND_COILS',
    ],
  }).catch(() => {});

  const safeCreateMany = async (label: string, fn: () => Promise<{ count: number }>) => {
    try {
      const r = await fn();
      if (r.count > 0) restoredTables[label] = (restoredTables[label] || 0) + r.count;
    } catch {
      // resilient row-by-row fallback handled where needed
    }
  };

  // Step 2: Material Contracts & Commercial Lines
  const contracts: any[] = Array.isArray(pg.materialContracts) ? pg.materialContracts : [];
  if (contracts.length > 0) {
    const contractRows = contracts.map(({ commercialLines: _lines, ...row }) => row);
    await safeCreateMany('materialContracts', () =>
      prisma.materialContract.createMany({ data: contractRows, skipDuplicates: true })
    );
    const commercialLines = contracts.flatMap((c: any) =>
      Array.isArray(c.commercialLines) ? c.commercialLines : []
    );
    if (commercialLines.length > 0) {
      await safeCreateMany('contractCommercialLines', () =>
        prisma.contractCommercialLine.createMany({ data: commercialLines, skipDuplicates: true })
      );
    }
  }

  // Step 3: Material Lots (from backup OR synthesized for V2 snapshots referenced by PhysicalCoils)
  const lots: any[] = Array.isArray(pg.materialLots) ? [...pg.materialLots] : [];
  const existingLotIds = new Set(lots.map(l => l.id));
  const coils: any[] = Array.isArray(pg.physicalCoils) ? pg.physicalCoils : [];
  for (const coil of coils) {
    if (coil.materialLotId && !existingLotIds.has(coil.materialLotId)) {
      existingLotIds.add(coil.materialLotId);
      lots.push({
        id: coil.materialLotId,
        lotNumber: `LOT-${coil.coilId || coil.id}`,
        materialId: coil.materialId || null,
        partId: coil.partId || null,
        heatNumber: coil.heatNumber || null,
        coilSerialNumber: coil.coilPackNumber || coil.coilId || null,
        thicknessMm: coil.thicknessMm ?? 1,
        widthMm: coil.widthMm ?? 1000,
        initialWeightKg: coil.originalWeightKg ?? 0,
        remainingWeightKg: coil.remainingWeightKg ?? 0,
        warehouseLocationId: coil.locationId || null,
        status: Number(coil.remainingWeightKg || 0) > 0 ? 'AVAILABLE' : 'CONSUMED',
        receivedDate: coil.receivedDate ? new Date(coil.receivedDate) : new Date(),
      });
    }
  }
  if (lots.length > 0) {
    await safeCreateMany('materialLots', () =>
      prisma.materialLot.createMany({ data: lots, skipDuplicates: true })
    );
  }

  // Step 4: Material Contract Transactions
  if (Array.isArray(pg.materialContractTransactions) && pg.materialContractTransactions.length > 0) {
    await safeCreateMany('materialContractTransactions', () =>
      prisma.materialContractTransaction.createMany({
        data: pg.materialContractTransactions,
        skipDuplicates: true,
      })
    );
  }

  // Step 5: Physical Coils (2-pass for parentCoilId self-reference)
  if (coils.length > 0) {
    const firstPassCoils = coils.map(c => ({ ...c, parentCoilId: null }));
    await safeCreateMany('physicalCoils', () =>
      prisma.physicalCoil.createMany({ data: firstPassCoils, skipDuplicates: true })
    );
    for (const c of coils) {
      if (c.parentCoilId) {
        await prisma.physicalCoil
          .update({ where: { id: c.id }, data: { parentCoilId: c.parentCoilId } })
          .catch(() => {});
      }
    }
  }

  if (Array.isArray(pg.contractCoilAllocations) && pg.contractCoilAllocations.length > 0) {
    await safeCreateMany('contractCoilAllocations', () =>
      prisma.contractCoilAllocation.createMany({
        data: pg.contractCoilAllocations,
        skipDuplicates: true,
      })
    );
  }

  // Step 6: Ensure Routings & BOMs exist if snapshot captured them and DB is missing any
  if (Array.isArray(pg.routings) && pg.routings.length > 0) {
    const routeHeaders = pg.routings.map(({ operations: _ops, ...r }: any) => r);
    await safeCreateMany('partRoutes', () =>
      prisma.partRoute.createMany({ data: routeHeaders, skipDuplicates: true })
    );
    const routeOps = pg.routings.flatMap((r: any) => (Array.isArray(r.operations) ? r.operations : []));
    if (routeOps.length > 0) {
      await safeCreateMany('routeOperations', () =>
        prisma.routeOperation.createMany({ data: routeOps, skipDuplicates: true })
      );
    }
  }
  if (Array.isArray(pg.boms) && pg.boms.length > 0) {
    const bomHeaders = pg.boms.map(({ items: _items, ...b }: any) => b);
    await safeCreateMany('boms', () =>
      prisma.bom.createMany({ data: bomHeaders, skipDuplicates: true })
    );
    const bomItems = pg.boms.flatMap((b: any) => (Array.isArray(b.items) ? b.items : []));
    if (bomItems.length > 0) {
      const firstPassItems = bomItems.map((it: any) => ({ ...it, parentBomItemId: null }));
      await safeCreateMany('bomItems', () =>
        prisma.bomItem.createMany({ data: firstPassItems, skipDuplicates: true })
      );
      for (const it of bomItems) {
        if (it.parentBomItemId) {
          await prisma.bomItem
            .update({ where: { id: it.id }, data: { parentBomItemId: it.parentBomItemId } })
            .catch(() => {});
        }
      }
    }
  }

  // Step 7: Customer Orders, Production Plans, Purchase Requisitions
  if (Array.isArray(pg.customerOrders) && pg.customerOrders.length > 0) {
    const headers = pg.customerOrders.map(({ orderLines: _ol, lines: _l, ...h }: any) => h);
    await safeCreateMany('customerOrders', () =>
      prisma.customerOrder.createMany({ data: headers, skipDuplicates: true })
    );
    const lines = pg.customerOrders.flatMap((o: any) =>
      Array.isArray(o.orderLines) ? o.orderLines : Array.isArray(o.lines) ? o.lines : []
    );
    if (lines.length > 0) {
      await safeCreateMany('customerOrderLines', () =>
        prisma.customerOrderLine.createMany({ data: lines, skipDuplicates: true })
      );
    }
  }

  if (Array.isArray(pg.productionPlans) && pg.productionPlans.length > 0) {
    const headers = pg.productionPlans.map(({ planLines: _pl, lines: _l, ...h }: any) => h);
    await safeCreateMany('productionPlans', () =>
      prisma.productionPlan.createMany({ data: headers, skipDuplicates: true })
    );
    const lines = pg.productionPlans.flatMap((p: any) =>
      Array.isArray(p.planLines) ? p.planLines : Array.isArray(p.lines) ? p.lines : []
    );
    if (lines.length > 0) {
      await safeCreateMany('productionPlanLines', () =>
        prisma.productionPlanLine.createMany({ data: lines, skipDuplicates: true })
      );
    }
  }

  if (Array.isArray(pg.purchaseRequisitions) && pg.purchaseRequisitions.length > 0) {
    const headers = pg.purchaseRequisitions.map(({ lines: _l, ...h }: any) => h);
    await safeCreateMany('purchaseRequisitions', () =>
      prisma.purchaseRequisition.createMany({ data: headers, skipDuplicates: true })
    );
    const lines = pg.purchaseRequisitions.flatMap((p: any) => (Array.isArray(p.lines) ? p.lines : []));
    if (lines.length > 0) {
      await safeCreateMany('purchaseRequisitionLines', () =>
        prisma.purchaseRequisitionLine.createMany({ data: lines, skipDuplicates: true })
      );
    }
  }

  // Step 8: Manufacturing Orders & Production Operations (2-pass for parentMoId)
  const mos: any[] = Array.isArray(pg.manufacturingOrders) ? pg.manufacturingOrders : [];
  if (mos.length > 0) {
    const moHeaders = mos.map(({ operations: _ops, ...m }: any) => ({ ...m, parentMoId: null }));
    await safeCreateMany('manufacturingOrders', () =>
      prisma.manufacturingOrder.createMany({ data: moHeaders, skipDuplicates: true })
    );
    for (const m of mos) {
      if (m.parentMoId) {
        await prisma.manufacturingOrder
          .update({ where: { id: m.id }, data: { parentMoId: m.parentMoId } })
          .catch(() => {});
      }
    }
    const moOps = mos.flatMap((m: any) => (Array.isArray(m.operations) ? m.operations : []));
    if (moOps.length > 0) {
      await safeCreateMany('productionOperations', () =>
        prisma.productionOperation.createMany({ data: moOps, skipDuplicates: true })
      );
    }
  }

  // Step 9: Production Transfers, Reports, Scraps, Machine Assignments
  if (Array.isArray(pg.productionTransfers) && pg.productionTransfers.length > 0) {
    await safeCreateMany('productionTransfers', () =>
      prisma.productionTransfer.createMany({ data: pg.productionTransfers, skipDuplicates: true })
    );
  }
  if (Array.isArray(pg.productionReports) && pg.productionReports.length > 0) {
    await safeCreateMany('productionReports', () =>
      prisma.productionReport.createMany({ data: pg.productionReports, skipDuplicates: true })
    );
  }
  if (Array.isArray(pg.productionScraps) && pg.productionScraps.length > 0) {
    await safeCreateMany('productionScraps', () =>
      prisma.productionScrap.createMany({ data: pg.productionScraps, skipDuplicates: true })
    );
  }
  if (Array.isArray(pg.machineAssignments) && pg.machineAssignments.length > 0) {
    await safeCreateMany('machineAssignments', () =>
      prisma.machineAssignment.createMany({ data: pg.machineAssignments, skipDuplicates: true })
    );
  }

  // Step 10: Inventory Documents, Lines, Transactions, Reservations, Coil Issues, Stock Balances
  const docs: any[] = Array.isArray(pg.inventoryDocuments) ? pg.inventoryDocuments : [];
  if (docs.length > 0) {
    const docHeaders = docs.map(({ lines: _l, ...d }: any) => d);
    await safeCreateMany('inventoryDocuments', () =>
      prisma.inventoryDocument.createMany({ data: docHeaders, skipDuplicates: true })
    );
    const docLines = docs.flatMap((d: any) => (Array.isArray(d.lines) ? d.lines : []));
    if (docLines.length > 0) {
      await safeCreateMany('inventoryDocumentLines', () =>
        prisma.inventoryDocumentLine.createMany({ data: docLines, skipDuplicates: true })
      );
    }
  }

  if (Array.isArray(pg.inventoryTransactions) && pg.inventoryTransactions.length > 0) {
    await safeCreateMany('inventoryTransactions', () =>
      prisma.inventoryTransaction.createMany({ data: pg.inventoryTransactions, skipDuplicates: true })
    );
  }
  if (Array.isArray(pg.inventoryReservations) && pg.inventoryReservations.length > 0) {
    await safeCreateMany('inventoryReservations', () =>
      prisma.inventoryReservation.createMany({ data: pg.inventoryReservations, skipDuplicates: true })
    );
  }
  if (Array.isArray(pg.coilIssueReturnRecords) && pg.coilIssueReturnRecords.length > 0) {
    await safeCreateMany('coilIssueReturnRecords', () =>
      prisma.coilIssueReturnRecord.createMany({ data: pg.coilIssueReturnRecords, skipDuplicates: true })
    );
  }

  if (Array.isArray(pg.stockBalances) && pg.stockBalances.length > 0) {
    await safeCreateMany('stockBalances', () =>
      prisma.stockBalance.createMany({ data: pg.stockBalances, skipDuplicates: true })
    );
  } else if (coils.length > 0 && (!Array.isArray(pg.inventoryTransactions) || pg.inventoryTransactions.length === 0)) {
    // Only synthesize coil stock balances for legacy backups that have NO stockBalances AND NO inventoryTransactions.
    // Always preserve warehouseLocationId (never fallback to wrong c.locationId) and avoid duplicating existing coil balances.
    const existingCoilBalances = await prisma.stockBalance.findMany({
      where: { physicalCoilId: { not: null } },
      select: { physicalCoilId: true },
    });
    const existingCoilIds = new Set(existingCoilBalances.map((b: any) => String(b.physicalCoilId)));
    const synthesizedBalances = coils
      .filter(c => c.partId && c.warehouseId && Number(c.remainingWeightKg || 0) > 0 && !existingCoilIds.has(String(c.id)))
      .map(c => ({
        partId: c.partId,
        warehouseId: c.warehouseId,
        locationId: c.warehouseLocationId || c.locationId || null,
        materialLotId: c.materialLotId || null,
        physicalCoilId: c.id,
        quantityOnHand: c.remainingWeightKg,
        quantityReserved: 0,
        quantityAvailable: c.remainingWeightKg,
        weightKgOnHand: c.remainingWeightKg,
        weightKgReserved: 0,
        weightKgAvailable: c.remainingWeightKg,
        ownership: c.ownership || 'SAPCO_SUPPLIER_OWNED',
        qualityStatus: c.qualityStatus || 'AVAILABLE',
      }));
    if (synthesizedBalances.length > 0) {
      await safeCreateMany('stockBalances', () =>
        prisma.stockBalance.createMany({ data: synthesizedBalances, skipDuplicates: true })
      );
    }
  }

  // Step 11: Quality Records
  if (Array.isArray(pg.qualityInspections) && pg.qualityInspections.length > 0) {
    await safeCreateMany('qualityInspections', () =>
      prisma.qualityInspection.createMany({ data: pg.qualityInspections, skipDuplicates: true })
    );
  }
  if (Array.isArray(pg.qualityNonconformances) && pg.qualityNonconformances.length > 0) {
    await safeCreateMany('qualityNonconformances', () =>
      prisma.qualityNonconformance.createMany({ data: pg.qualityNonconformances, skipDuplicates: true })
    );
  }
  if (Array.isArray(pg.qualityReworkOrders) && pg.qualityReworkOrders.length > 0) {
    await safeCreateMany('qualityReworkOrders', () =>
      prisma.qualityReworkOrder.createMany({ data: pg.qualityReworkOrders, skipDuplicates: true })
    );
  }

  return { restoredTables };
}

function summarizeBackupFile(fileName: string, fullPath: string) {
  const stat = fs.statSync(fullPath);
  let parsed: any = null;
  try {
    parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
  } catch {
    parsed = null;
  }
  const inv = parsed?.inventoryState || {};
  const wip = parsed?.wipState || {};
  const pg = parsed?.postgresOperational || {};
  const inferredType =
    parsed?.snapshotType ||
    (fileName.startsWith('clean-baseline')
      ? 'CLEAN_BASELINE'
      : fileName.startsWith('pre-reset')
        ? 'PRE_RESET'
        : fileName.startsWith('pre-purge')
          ? 'PRE_PURGE'
          : fileName.startsWith('pre-restore')
            ? 'PRE_RESTORE'
            : 'MANUAL_BACKUP');

  return {
    fileName,
    createdAt: parsed?.createdAt || stat.mtime.toISOString(),
    sizeBytes: stat.size,
    version: parsed?.version || 'KPIMS-ENTERPRISE-BACKUP-V1',
    snapshotType: inferredType,
    label:
      parsed?.label ||
      (inferredType === 'CLEAN_BASELINE'
        ? 'نقطه مرجع تمیز (Clean Initial Baseline)'
        : inferredType === 'PRE_RESET'
          ? 'پشتیبان خودکار پیش از نقطه صفر'
          : inferredType === 'PRE_PURGE'
            ? 'پشتیبان خودکار پیش از پاک‌سازی انتخابی'
            : inferredType === 'PRE_RESTORE'
              ? 'پشتیبان خودکار پیش از بازگردانی'
              : 'پشتیبان دستی سیستم'),
    createdBy: parsed?.createdBy || 'سیستم',
    counts: {
      parts: Array.isArray(inv.parts) ? inv.parts.length : 0,
      machines: Array.isArray(inv.machines) ? inv.machines.length : 0,
      boms: Array.isArray(pg.boms) ? pg.boms.length : Array.isArray(inv.boms) ? inv.boms.length : 0,
      routings: Array.isArray(pg.routings) ? pg.routings.length : Array.isArray(inv.routings) ? inv.routings.length : 0,
      manufacturingOrders: Array.isArray(pg.manufacturingOrders)
        ? pg.manufacturingOrders.length
        : Array.isArray(wip.manufacturingOrders)
          ? wip.manufacturingOrders.length
          : 0,
      physicalCoils: Array.isArray(pg.physicalCoils)
        ? pg.physicalCoils.length
        : Array.isArray(inv.physicalCoils)
          ? inv.physicalCoils.length
          : 0,
    },
  };
}

apiRouter.get('/system/backup', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN'], 'دریافت فایل پشتیبان کامل سیستم')) return;
  try {
    const backupPayload = await buildFullSystemBackupPayload({
      snapshotType: 'MANUAL_BACKUP',
      label: 'دانلود پشتیبان کامل سیستم',
    });

    res.json({
      success: true,
      data: backupPayload,
      backup: backupPayload,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تولید فایل پشتیبان سیستم',
    });
  }
});

apiRouter.post('/system/backup', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN'], 'ایجاد و ذخیره فایل پشتیبان کامل سیستم')) return;
  try {
    const rawType = req.body?.snapshotType;
    const snapshotType: 'CLEAN_BASELINE' | 'MANUAL_BACKUP' =
      rawType === 'CLEAN_BASELINE' ? 'CLEAN_BASELINE' : 'MANUAL_BACKUP';
    const label =
      typeof req.body?.label === 'string' && req.body.label.trim()
        ? req.body.label.trim().slice(0, 120)
        : snapshotType === 'CLEAN_BASELINE'
          ? 'نقطه مرجع تمیز اولیه (Clean Baseline)'
          : 'پشتیبان کامل سیستم';
    const createdBy =
      typeof req.body?.createdBy === 'string' && req.body.createdBy.trim()
        ? req.body.createdBy.trim().slice(0, 80)
        : 'مدیر سیستم';

    const backupPayload = await buildFullSystemBackupPayload({ snapshotType, label, createdBy });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const prefix = snapshotType === 'CLEAN_BASELINE' ? 'clean-baseline' : 'manual-backup';
    const fileName = `${prefix}-${ts}.json`;
    const fullPath = path.join(getSystemBackupsDir(), fileName);
    fs.writeFileSync(fullPath, JSON.stringify(backupPayload, null, 2), 'utf-8');

    res.json({
      success: true,
      fileName,
      snapshot: summarizeBackupFile(fileName, fullPath),
      backup: backupPayload,
      data: backupPayload,
      message:
        snapshotType === 'CLEAN_BASELINE'
          ? 'اسنپ‌شات «نقطه مرجع تمیز» با موفقیت ثبت و ذخیره شد.'
          : 'فایل پشتیبان کامل سیستم ایجاد و روی سرور ذخیره شد.',
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ذخیره فایل پشتیبان سیستم',
    });
  }
});

apiRouter.get('/system/backups', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'مشاهده فهرست نقاط بازیابی (Point-in-Time Backups)')) {
    return;
  }
  try {
    const dir = getSystemBackupsDir();
    const files = fs
      .readdirSync(dir)
      .filter(f => SAFE_BACKUP_FILENAME_RE.test(f));

    const snapshots = files
      .map(f => {
        try {
          return summarizeBackupFile(f, path.join(dir, f));
        } catch {
          return null;
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({
      success: true,
      data: snapshots,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت فهرست نقاط بازیابی',
    });
  }
});

apiRouter.delete('/system/backups/:fileName', async (req: Request, res: Response) => {
  if (!assertStrictAdminRole(req, res, 'حذف فایل پشتیبان سرور')) return;
  try {
    const safePath = resolveSafeBackupPath(String(req.params.fileName || ''));
    if (!safePath || !fs.existsSync(safePath)) {
      return res.status(404).json({ success: false, error: 'فایل پشتیبان مورد نظر یافت نشد.' });
    }
    fs.unlinkSync(safePath);
    res.json({ success: true, message: 'فایل پشتیبان با موفقیت حذف شد.' });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در حذف فایل پشتیبان',
    });
  }
});

apiRouter.post('/system/point-in-time-restore', async (req: Request, res: Response) => {
  if (!assertStrictAdminRole(req, res, 'اجرای بازگردانی نقطه‌ای (Point-in-Time Restore) یا بازنشانی کارخانه')) {
    return;
  }
  try {
    const {
      restoreSource,
      fileName,
      backup: uploadedBackup,
      resetScope,
      recoveryCode,
      typedRecoveryCode,
    } = req.body || {};

    // Mandatory server-side Recovery Code verification to prevent accidental data loss
    const expectedCode = String(recoveryCode || '').trim().toUpperCase();
    const providedCode = String(typedRecoveryCode || '').trim().toUpperCase();
    if (!expectedCode || expectedCode.length < 6 || expectedCode !== providedCode) {
      return res.status(400).json({
        success: false,
        error: 'کد بازیابی (Recovery Code) واردشده با کد تایید مطابقت ندارد. برای جلوگیری از حذف تصادفی داده‌ها، کد را دقیقاً بازنویسی کنید.',
      });
    }

    // Save an automatic pre-restore safety backup before touching any state
    let savedSafetyBackup: string | null = null;
    try {
      const safetyPayload = await buildFullSystemBackupPayload({
        snapshotType: 'PRE_RESTORE',
        label: 'پشتیبان ایمنی خودکار پیش از بازگردانی/بازنشانی',
      });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      savedSafetyBackup = `pre-restore-${ts}.json`;
      fs.writeFileSync(
        path.join(getSystemBackupsDir(), savedSafetyBackup),
        JSON.stringify(safetyPayload, null, 2),
        'utf-8'
      );
    } catch {
      // ignore disk warning
    }

    if (restoreSource === 'CLEAN_FACTORY_RESET') {
      const scope: 'OPERATIONAL_ONLY' | 'FULL_FACTORY_ZERO' =
        resetScope === 'FULL_FACTORY_ZERO' ? 'FULL_FACTORY_ZERO' : 'OPERATIONAL_ONLY';

      const targetModules: SelectivePurgeRequest['targetModules'] =
        scope === 'FULL_FACTORY_ZERO'
          ? ['MASTER_DATA_ALL']
          : [
              'WIP_AND_MOS',
              'PRODUCTION_REPORTS',
              'INVENTORY_AND_COILS',
              'PLANS_AND_MRP',
              'PURCHASE_REQUISITIONS',
              'QUALITY_RECORDS',
            ];

      const purgeRes = await executeSelectivePurge({
        mode: 'PURGE_MODULES',
        targetModules,
      });

      // Clear in-memory operational stores
      plansStore = [];
      coilsStore = [];
      physicalCoilsStore.length = 0;
      inventoryDocsStore.length = 0;
      contractsStore.length = 0;
      reservationsStore.length = 0;
      coilIssueRecordsStore.length = 0;
      transactionsStore.length = 0;
      auditLogsStore.length = 0;
      customerOrdersStore.length = 0;
      planSuggestionsStore.length = 0;
      mrpPurchaseRequisitionsStore.length = 0;
      maintenanceRequestsStore = [];
      for (const key of Object.keys(serverQcHoldStore)) delete serverQcHoldStore[key];
      for (const key of Object.keys(machineWorkloadHoursMap)) delete machineWorkloadHoursMap[key];
      hydrateOeeConsumablesSnapshot({ purchaseRequisitions: [] });
      clearCustomerOrdersAndPlans();
      clearFallbackProposalsStore();
      clearProductionWipData();

      if (scope === 'FULL_FACTORY_ZERO') {
        partsStore = [];
        machinesStore = [];
        routingsStore = [];
        diesStore = [];
        operatorsStore = [];
        operationsStore = [];
        customersStore = [];
        setAllBoms([]);
        setAllParallelFlows([]);
        setAllTraceabilityTags([]);
        productStructuresStore = [];
      }

      await persistInventoryAppState().catch(() => {});
      await persistProductionWipState().catch(() => {});
      invalidateAllApiReadCache();
      const updatedAudit = await runDataIntegrityAudit();

      return res.json({
        success: true,
        restoreSource,
        resetScope: scope,
        savedSafetyBackup,
        totalDeleted: purgeRes.totalDeleted,
        audit: updatedAudit,
        message:
          scope === 'FULL_FACTORY_ZERO'
            ? `بازنشانی کارخانه (Factory Reset کامل) با موفقیت اجرا شد (${purgeRes.totalDeleted} رکورد پاک و پشتیبان ایمنی ذخیره گردید).`
            : `بازنشانی عملیاتی به وضعیت اولیه تمیز اجرا شد (${purgeRes.totalDeleted} رکورد عملیاتی پاک و اطلاعات پایه حفظ گردید).`,
      });
    }

    // Otherwise restore from SERVER_SNAPSHOT or UPLOADED_JSON
    let backupObj: any = null;
    let restoredLabel = 'فایل پشتیبان آپلودشده';

    if (restoreSource === 'SERVER_SNAPSHOT') {
      const safePath = resolveSafeBackupPath(String(fileName || ''));
      if (!safePath || !fs.existsSync(safePath)) {
        return res.status(404).json({
          success: false,
          error: 'فایل نقطه بازیابی انتخاب‌شده روی سرور یافت نشد.',
        });
      }
      backupObj = JSON.parse(fs.readFileSync(safePath, 'utf-8'));
      restoredLabel = backupObj?.label ? `${backupObj.label} (${fileName})` : String(fileName);
    } else if (restoreSource === 'UPLOADED_JSON') {
      backupObj = uploadedBackup?.backup || uploadedBackup;
    } else {
      return res.status(400).json({
        success: false,
        error: 'منبع بازگردانی معتبر نیست.',
      });
    }

    const invState = backupObj?.inventoryState || (backupObj?.parts ? backupObj : null);
    if (!invState || typeof invState !== 'object') {
      return res.status(400).json({
        success: false,
        error: 'ساختار فایل پشتیبان نامعتبر است.',
      });
    }

    const pgRestoreSummary = await restorePostgresFromBackupPayload(backupObj);
    applyHydratedInventoryPayload(invState);
    if (backupObj?.wipState) {
      replaceProductionWipStateFromSync(backupObj.wipState);
    }

    await persistInventoryAppState().catch(() => {});
    await persistProductionWipState().catch(() => {});
    await refreshInMemoryStoresFromActivePostgres().catch(() => {});
    invalidateAllApiReadCache();
    const updatedAudit = await runDataIntegrityAudit();

    res.json({
      success: true,
      restoreSource,
      restoredFrom: restoredLabel,
      savedSafetyBackup,
      restoredPostgresTables: pgRestoreSummary.restoredTables,
      audit: updatedAudit,
      counts: {
        parts: partsStore.length,
        machines: machinesStore.length,
        dies: diesStore.length,
        routings: routingsStore.length,
        contracts: contractsStore.length,
        coils: physicalCoilsStore.length,
      },
      message: `بازگردانی نقطه‌ای (Point-in-Time Restore) از «${restoredLabel}» با موفقیت انجام شد و یک نسخه پشتیبان ایمنی از وضعیت قبلی نیز ذخیره گردید.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای بازگردانی نقطه‌ای',
    });
  }
});

apiRouter.post('/system/restore', async (req: Request, res: Response) => {
  if (!assertStrictAdminRole(req, res, 'بازگردانی اطلاعات از فایل پشتیبان')) return;
  try {
    const backup = req.body?.backup || req.body;
    const invState = backup?.inventoryState || (backup?.parts ? backup : null);
    if (!invState || typeof invState !== 'object') {
      return res.status(400).json({
        success: false,
        error: 'ساختار فایل پشتیبان نامعتبر است. لطفاً فایل JSON معتبر پشتیبان سیستم را انتخاب نمایید.',
      });
    }

    // Save an automatic pre-restore backup on disk
    try {
      const backupDir = getSystemBackupsDir();
      const safetyFile = path.join(backupDir, `pre-restore-${Date.now()}.json`);
      fs.writeFileSync(
        safetyFile,
        JSON.stringify(
          {
            version: 'KPIMS-ENTERPRISE-BACKUP-V2',
            snapshotType: 'PRE_RESTORE',
            label: 'پشتیبان ایمنی پیش از بازگردانی',
            createdAt: new Date().toISOString(),
            inventoryState: buildInventoryAppStatePayload(),
            wipState: exportProductionWipSnapshotPayload(),
          },
          null,
          2
        ),
        'utf-8'
      );
    } catch {
      // ignore disk backup warning
    }

    await restorePostgresFromBackupPayload(backup);
    applyHydratedInventoryPayload(invState);
    if (backup?.wipState) {
      replaceProductionWipStateFromSync(backup.wipState);
    }

    await persistInventoryAppState();
    await persistProductionWipState();
    await refreshInMemoryStoresFromActivePostgres().catch(() => {});
    invalidateAllApiReadCache();

    res.json({
      success: true,
      message: 'بازگردانی اطلاعات از فایل پشتیبان با موفقیت انجام شد.',
      counts: {
        parts: partsStore.length,
        machines: machinesStore.length,
        dies: diesStore.length,
        routings: routingsStore.length,
        contracts: contractsStore.length,
        coils: physicalCoilsStore.length,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بازگردانی فایل پشتیبان',
    });
  }
});

apiRouter.post('/system/zero-point-reset', async (req: Request, res: Response) => {
  if (!assertAuthorizedRole(req, res, ['ADMIN'], 'بازگشت نرم‌افزار به نقطه صفر')) return;
  try {
    const mode: 'OPERATIONAL_ONLY' | 'FULL_FACTORY_ZERO' =
      req.body?.mode === 'FULL_FACTORY_ZERO' ? 'FULL_FACTORY_ZERO' : 'OPERATIONAL_ONLY';

    // Always write an automatic safety backup on server disk before zero-point reset
    let savedBackupFile = '';
    try {
      const backupDir = path.resolve(process.cwd(), 'data', 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      savedBackupFile = path.join(backupDir, `pre-zero-point-${Date.now()}.json`);
      fs.writeFileSync(
        savedBackupFile,
        JSON.stringify(
          {
            version: 'KPIMS-ENTERPRISE-BACKUP-V1',
            createdAt: new Date().toISOString(),
            modeBeforeReset: mode,
            inventoryState: buildInventoryAppStatePayload(),
            wipState: exportProductionWipSnapshotPayload(),
          },
          null,
          2
        ),
        'utf-8'
      );
    } catch {
      // ignore disk warning
    }

    // 1. Wipe all operational stores
    plansStore = [];
    coilsStore = [];
    physicalCoilsStore.length = 0;
    inventoryDocsStore.length = 0;
    contractsStore.length = 0;
    reservationsStore.length = 0;
    coilIssueRecordsStore.length = 0;
    transactionsStore.length = 0;
    auditLogsStore.length = 0;
    customerOrdersStore.length = 0;
    planSuggestionsStore.length = 0;
    mrpPurchaseRequisitionsStore.length = 0;
    maintenanceRequestsStore = [];
    for (const key of Object.keys(serverQcHoldStore)) delete serverQcHoldStore[key];
    for (const key of Object.keys(machineWorkloadHoursMap)) delete machineWorkloadHoursMap[key];
    hydrateOeeConsumablesSnapshot({ purchaseRequisitions: [] });
    clearCustomerOrdersAndPlans();
    clearFallbackProposalsStore();
    clearProductionWipData();

    // 2. If FULL_FACTORY_ZERO, also wipe master data stores
    if (mode === 'FULL_FACTORY_ZERO') {
      partsStore = [];
      machinesStore = [];
      routingsStore = [];
      diesStore = [];
      operatorsStore = [];
      operationsStore = [];
      customersStore = [];
      setAllBoms([]);
      setAllParallelFlows([]);
      setAllTraceabilityTags([]);
      productStructuresStore = [];
    } else {
      // Even in OPERATIONAL_ONLY mode, strip any residual demo master data
      partsStore = partsStore.filter(p => !p.isDemo);
      machinesStore = machinesStore.filter(m => !m.isDemo && !KNOWN_SEEDED_MACHINE_IDS.has(m.id));
      diesStore = diesStore.filter(
        d => !d.isDemo && !KNOWN_DEMO_DIE_CODES.has(d.code) && !KNOWN_DEMO_DIE_CODES.has(d.id)
      );
      routingsStore = routingsStore.filter(r => !r.isDemo);
      operatorsStore = operatorsStore.filter(o => !o.isDemo);
    }

    try {
      const sapPpFile = path.resolve(process.cwd(), 'data', 'kpims-sap-pp-relational.json');
      if (fs.existsSync(sapPpFile)) {
        fs.writeFileSync(
          sapPpFile,
          JSON.stringify(
            { items: [], bomComponents: [], routingOperations: [], workOrders: [], productionLogs: [] },
            null,
            2
          ),
          'utf-8'
        );
      }
    } catch {
      // ignore
    }

    // 3. Wipe PostgreSQL tables
    try {
      const prisma = getPrismaClient();
      if (prisma) {
        await prisma.wipStateSnapshot.deleteMany({}).catch(() => {});
        await prisma.inventoryAppStateSnapshot.deleteMany({}).catch(() => {});
        await prisma.productionActivityLog.deleteMany({}).catch(() => {});
        await prisma.productionScrap.deleteMany({}).catch(() => {});
        await prisma.machineAssignment.deleteMany({}).catch(() => {});
        await prisma.productionReport.deleteMany({}).catch(() => {});
        await prisma.productionTransfer.deleteMany({}).catch(() => {});
        await prisma.productionOperation.deleteMany({}).catch(() => {});
        await prisma.manufacturingOrder.deleteMany({}).catch(() => {});
        await prisma.customerOrderLine.deleteMany({}).catch(() => {});
        await prisma.customerOrder.deleteMany({}).catch(() => {});
        await prisma.productionPlanLine.deleteMany({}).catch(() => {});
        await prisma.productionPlan.deleteMany({}).catch(() => {});
        await prisma.inventoryTransaction.deleteMany({}).catch(() => {});
        await prisma.inventoryDocumentLine.deleteMany({}).catch(() => {});
        await prisma.inventoryDocument.deleteMany({}).catch(() => {});
        await prisma.inventoryReservation.deleteMany({}).catch(() => {});
        await prisma.coilIssueReturnRecord.deleteMany({}).catch(() => {});
        await prisma.contractCoilAllocation.deleteMany({}).catch(() => {});
        await prisma.physicalCoil.deleteMany({}).catch(() => {});
        await prisma.contractCommercialLine.deleteMany({}).catch(() => {});
        await prisma.materialContractTransaction.deleteMany({}).catch(() => {});
        await prisma.materialContract.deleteMany({}).catch(() => {});
        await prisma.materialLot.deleteMany({}).catch(() => {});
        await prisma.stockBalance.deleteMany({}).catch(() => {});

        await prisma.purchaseRequisitionLine.deleteMany({}).catch(() => {});
        await prisma.purchaseRequisition.deleteMany({}).catch(() => {});
        await prisma.qualityReworkOrder.deleteMany({}).catch(() => {});
        await prisma.qualityNonconformance.deleteMany({}).catch(() => {});
        await prisma.qualityInspection.deleteMany({}).catch(() => {});

        if (mode === 'FULL_FACTORY_ZERO') {
          await prisma.routeOperation.deleteMany({}).catch(() => {});
          await prisma.partRoute.deleteMany({}).catch(() => {});
          await prisma.bomItem.deleteMany({}).catch(() => {});
          await prisma.bom.deleteMany({}).catch(() => {});
          await prisma.machineDieCompatibility.deleteMany({}).catch(() => {});
          await prisma.machineCapability.deleteMany({}).catch(() => {});
          await prisma.die.deleteMany({}).catch(() => {});
          await prisma.machine.deleteMany({}).catch(() => {});
          await prisma.part.deleteMany({}).catch(() => {});
          await prisma.customer.deleteMany({}).catch(() => {});
        } else {
          await prisma.die
            .deleteMany({
              where: {
                OR: [
                  { code: { in: Array.from(KNOWN_DEMO_DIE_CODES) } },
                  { id: { in: Array.from(KNOWN_DEMO_DIE_CODES) } },
                ],
              },
            })
            .catch(() => {});
          await prisma.machine
            .deleteMany({
              where: { id: { in: Array.from(KNOWN_SEEDED_MACHINE_IDS) } },
            })
            .catch(() => {});
        }
      }
    } catch (dbErr) {
      console.warn('Prisma zero-point wipe notice:', dbErr);
    }

    await persistInventoryAppState();
    await persistProductionWipState();
    invalidateAllApiReadCache();

    res.json({
      success: true,
      mode,
      savedBackupFile,
      message:
        mode === 'FULL_FACTORY_ZERO'
          ? 'نقطه صفر کامل کارخانه اعمال شد. کلیه اطلاعات عملیاتی و اطلاعات پایه پاکسازی گردید و یک نسخه پشتیبان خودکار قبل از حذف ذخیره شد.'
          : 'نقطه صفر عملیاتی اعمال شد. کلیه دستورات کار، موجودی‌ها، برنامه‌ها و تراکنش‌ها صفر شدند و اطلاعات پایه قطعات و ماشین‌آلات واقعی شما حفظ گردید.',
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای بازگشت به نقطه صفر',
    });
  }
});

/**
 * 12B. Data Integrity Audit Scanner (اسکن یکپارچگی داده‌ها در تمامی ماژول‌ها)
 */
apiRouter.get('/system/integrity-audit', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_MANAGER'], 'مشاهده گزارش یکپارچگی داده‌ها')) {
      return;
    }
    const report = await runDataIntegrityAudit();
    res.json({
      success: true,
      data: report,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای اسکن یکپارچگی داده‌ها',
    });
  }
});

/**
 * 12C. Selective Data Purge & Planned-Status Repair (پاک‌سازی انتخابی و اصلاح خودکار)
 */
apiRouter.post('/system/selective-purge', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN'], 'اجرای پاک‌سازی انتخابی یا اصلاح داده‌های سیستم')) {
      return;
    }
    const body = req.body as Partial<SelectivePurgeRequest> & { confirmationPhrase?: string };
    const mode = body?.mode;
    if (
      mode !== 'PURGE_INVALID_RECORDS' &&
      mode !== 'REPAIR_PLANNED_STATUS' &&
      mode !== 'PURGE_MODULES'
    ) {
      return res.status(400).json({
        success: false,
        error: 'نوع عملیات پاک‌سازی معتبر نیست.',
      });
    }

    if (mode === 'PURGE_MODULES') {
      const targetModules = Array.isArray(body.targetModules) ? body.targetModules : [];
      if (targetModules.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'حداقل یک ماژول برای پاک‌سازی انتخاب کنید.',
        });
      }
      if (targetModules.includes('MASTER_DATA_ALL') && body.confirmationPhrase !== 'DELETE-ALL') {
        return res.status(400).json({
          success: false,
          error: 'برای حذف کامل اطلاعات پایه، عبارت تایید DELETE-ALL الزامی است.',
        });
      }
    }

    // Automatic pre-purge safety backup
    let savedBackupFile: string | null = null;
    try {
      const backupsDir = path.resolve(process.cwd(), 'data', 'backups');
      fs.mkdirSync(backupsDir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      savedBackupFile = `pre-purge-${mode.toLowerCase()}-${ts}.json`;
      fs.writeFileSync(
        path.join(backupsDir, savedBackupFile),
        JSON.stringify(
          {
            version: 'KPIMS-ENTERPRISE-BACKUP-V1',
            createdAt: new Date().toISOString(),
            purgeMode: mode,
            inventoryState: buildInventoryAppStatePayload(),
            wipState: exportProductionWipSnapshotPayload(),
          },
          null,
          2
        ),
        'utf-8'
      );
    } catch {
      // ignore disk warning
    }

    const result = await executeSelectivePurge({
      mode,
      records: Array.isArray(body.records) ? body.records : undefined,
      targetModules: Array.isArray(body.targetModules) ? body.targetModules : undefined,
    });

    // Synchronize in-memory stores based on affected modules
    const affected = new Set(result.affectedModules);
    if (mode === 'PURGE_MODULES') {
      if (affected.has('WIP_AND_MOS')) {
        clearProductionWipData();
        for (const key of Object.keys(machineWorkloadHoursMap)) delete machineWorkloadHoursMap[key];
      }
      if (affected.has('INVENTORY_AND_COILS')) {
        coilsStore = [];
        physicalCoilsStore.length = 0;
        inventoryDocsStore.length = 0;
        contractsStore.length = 0;
        reservationsStore.length = 0;
        coilIssueRecordsStore.length = 0;
        transactionsStore.length = 0;
      }
      if (affected.has('PLANS_AND_MRP')) {
        plansStore = [];
        customerOrdersStore.length = 0;
        planSuggestionsStore.length = 0;
        clearCustomerOrdersAndPlans();
        clearFallbackProposalsStore();
      }
      if (affected.has('PURCHASE_REQUISITIONS')) {
        mrpPurchaseRequisitionsStore.length = 0;
        hydrateOeeConsumablesSnapshot({ purchaseRequisitions: [] });
      }
      if (affected.has('BOMS_AND_ROUTINGS')) {
        routingsStore = [];
        setAllBoms([]);
        setAllParallelFlows([]);
        productStructuresStore = [];
      }
      if (affected.has('MASTER_DATA_ALL')) {
        partsStore = [];
        machinesStore = [];
        diesStore = [];
        operatorsStore = [];
        operationsStore = [];
        customersStore = [];
        setAllTraceabilityTags([]);
      }
    } else if (affected.has('BOMS_AND_ROUTINGS') || affected.has('WIP_AND_MOS') || affected.has('INVENTORY_AND_COILS')) {
      // Refresh mirrors cleanly from PostgreSQL after surgical invalid-record cleanup
      await refreshInMemoryStoresFromActivePostgres().catch(() => {});
    }

    await persistInventoryAppState().catch(() => {});
    await persistProductionWipState().catch(() => {});
    invalidateAllApiReadCache();

    const updatedAudit = await runDataIntegrityAudit();

    res.json({
      success: true,
      data: result,
      audit: updatedAudit,
      savedBackupFile,
      message:
        mode === 'REPAIR_PLANNED_STATUS'
          ? result.repairedCount > 0
            ? `وضعیت ${result.repairedCount} دستور ساخت بر اساس تاریخ برنامه و کارکرد واقعی اصلاح شد.`
            : 'تمام دستورات ساخت دارای وضعیت همگام و صحیح بودند.'
          : mode === 'PURGE_INVALID_RECORDS'
            ? `عملیات پاک‌سازی انجام شد: ${result.totalDeleted} رکورد نامعتبر حذف و ${result.repairedCount} ارجاع اصلاح گردید.`
            : `پاک‌سازی انتخابی ماژول‌ها با موفقیت انجام شد (${result.totalDeleted} رکورد حذف و نسخه پشتیبان خودکار ذخیره گردید).`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای پاک‌سازی انتخابی داده‌ها',
    });
  }
});

/**
 * 13. Database Configuration & Health Status (Prisma / PostgreSQL Diagnostic)
 */
apiRouter.get('/db/status', async (req: Request, res: Response) => {
  try {
    const probeLinks = req.query.probe === 'true';
    const status = await checkDatabaseConnection(probeLinks);
    res.json({
      success: true,
      data: status,
      architecture: {
        system: 'KPIMS - Kosar Production & Inventory Management System',
        orm: 'Prisma Client v6',
        databaseEngine: 'PostgreSQL 15+',
        tablesDefined: [
          'users',
          'parts',
          'factory_halls',
          'machines',
          'dies_molds',
          'production_routes',
          'route_operations',
          'inventory_transactions',
          'production_plans',
          'sapco_coils',
          'system_audit_logs',
        ],
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ارزیابی اتصال پایگاه داده',
    });
  }
});

apiRouter.get('/db/config', async (req: Request, res: Response) => {
  try {
    const probeLinks = req.query.probe === 'true';
    const data = await getDualDbPublicStatus(probeLinks);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت تنظیمات دو پایگاه داده',
    });
  }
});

apiRouter.put('/db/config', async (req: Request, res: Response) => {
  try {
    const {
      localDbUrl,
      cloudDbUrl,
      activeTarget,
      autoCheckCloudUpdates,
      cloudCheckIntervalSec,
      deviceLabel,
    } = req.body || {};
    const validTargets: DbTargetMode[] = ['AUTO', 'LOCAL', 'CLOUD', 'HYBRID_DISK'];
    if (activeTarget !== undefined && !validTargets.includes(activeTarget)) {
      return res.status(400).json({ success: false, error: 'حالت انتخاب‌شده برای پایگاه داده فعال معتبر نیست.' });
    }
    const updated = await saveDualDbConfig({
      localDbUrl: typeof localDbUrl === 'string' ? localDbUrl : undefined,
      cloudDbUrl: typeof cloudDbUrl === 'string' ? cloudDbUrl : undefined,
      activeTarget,
      autoCheckCloudUpdates: typeof autoCheckCloudUpdates === 'boolean' ? autoCheckCloudUpdates : undefined,
      cloudCheckIntervalSec: typeof cloudCheckIntervalSec === 'number' ? cloudCheckIntervalSec : undefined,
      deviceLabel: typeof deviceLabel === 'string' ? deviceLabel : undefined,
    });
    const status = await checkDatabaseConnection(false);
    res.json({
      success: true,
      message: status.isConnected
        ? `تنظیمات دو پایگاه داده ذخیره و اتصال به ${status.dualLinks?.resolvedTarget === 'LOCAL' ? 'پایگاه داده محلی (Local)' : 'پایگاه داده ابری (Cloud)'} برقرار شد.`
        : 'تنظیمات دو پایگاه داده و همگام‌سازی ذخیره شد؛ موتور پایدار دیسک محلی فعال است.',
      data: updated,
      status,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ذخیره تنظیمات اتصال دو پایگاه داده',
    });
  }
});

apiRouter.post('/db/test', async (req: Request, res: Response) => {
  try {
    const { target, url, persistOnSuccess = true } = req.body || {};
    const validTarget = target === 'LOCAL' || target === 'CLOUD' ? target : undefined;
    const candidate = resolveCandidateDbUrl(validTarget, typeof url === 'string' ? url : undefined);
    if (candidate.missingStoredPassword) {
      return res.status(400).json({
        success: false,
        error: 'لینک دارای رمز ماسک‌شده (****) است و رمز قبلی برای آن ذخیره نشده؛ لطفاً یک‌بار لینک کامل را همراه با رمز عبور واقعی وارد و تست کنید تا برای همیشه ذخیره شود.',
      });
    }
    if (!candidate.url) {
      return res.status(400).json({
        success: false,
        error: 'لینک اتصال پایگاه داده برای تست وارد نشده است.',
      });
    }

    const result = await testSingleDatabaseUrl(candidate.url, 8000);
    let autoSaved = false;
    let dualLinks: Awaited<ReturnType<typeof getDualDbPublicStatus>> | undefined;

    if (result.success && persistOnSuccess !== false && validTarget) {
      const stored = readDualDbStoredConfig();
      const prevUrl = validTarget === 'LOCAL' ? stored.localDbUrl : stored.cloudDbUrl;
      if (candidate.url !== prevUrl) {
        dualLinks = await saveDualDbConfig(
          validTarget === 'LOCAL' ? { localDbUrl: candidate.url } : { cloudDbUrl: candidate.url },
        );
        autoSaved = true;
      }
    }

    res.status(result.success ? 200 : 400).json({
      ...result,
      autoSaved,
      usedStoredPassword: candidate.usedStoredPassword,
      dualLinks,
      message: autoSaved
        ? `${result.message} لینک و رمز عبور به‌صورت دائمی در این سیستم ذخیره شد.`
        : result.message,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تست اتصال پایگاه داده',
    });
  }
});

/**
 * Refreshes process-local in-memory stores from the active PostgreSQL relational tables
 * so Cloud Push and local Git-sync checks always capture authoritative persisted data
 * (contracts, BOMs, routings, operations, physical coils, inventory documents, customer orders, MOs).
 */
async function refreshInMemoryStoresFromActivePostgres(): Promise<void> {
  if (!isDatabaseUrlConfigured()) return;
  const prisma = getPrismaClient();

  await Promise.allSettled([
    (async () => {
      try {
        const dbOps = await listMasterOperationsFromDb();
        if (dbOps.length > 0) {
          operationsStore.splice(0, operationsStore.length, ...dbOps);
        }
      } catch {
        // optional if table not yet migrated
      }
    })(),
    (async () => {
      try {
        const dbRoutings = await listRoutingsFromDb();
        if (dbRoutings.length > 0) {
          routingsStore.splice(0, routingsStore.length, ...dbRoutings);
        }
      } catch {
        // optional
      }
    })(),
    (async () => {
      try {
        const dbBoms = await listBomsFromDb();
        if (dbBoms.length > 0) {
          setAllBoms(dbBoms);
        }
      } catch {
        // optional
      }
    })(),
    (async () => {
      try {
        const { contracts } = await queryContractsAndSapcoAccountFromDb(prisma);
        if (contracts.length > 0) {
          contractsStore.splice(0, contractsStore.length, ...contracts);
        }
      } catch {
        // optional
      }
    })(),
    (async () => {
      try {
        const rows = await prisma.physicalCoil.findMany({
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
            material: { select: { grade: true } },
            warehouse: { select: { id: true, code: true, name: true } },
            warehouseLocation: { select: { code: true } },
            contractAllocations: {
              include: { contract: { select: { id: true, contractNumber: true } } },
              orderBy: { createdAt: 'asc' },
            },
          },
          orderBy: { receiptDate: 'asc' },
        });
        if (rows.length > 0) {
          const mapped = rows.map((row: any) => {
            const appPart = partsStore.find(part => part.code === row.part?.partNumber);
            return {
              id: row.id,
              coilId: row.coilId,
              coilPackNumber: row.coilPackNumber,
              partId: appPart?.id || row.partId || '',
              partCode: row.part?.partNumber || '',
              partName: row.part?.name || '',
              materialGrade: row.material?.grade || '',
              heatNumber: row.heatNumber || '',
              thicknessMm: Number(row.thicknessMm),
              widthMm: Number(row.widthMm),
              originalWeightKg: Number(row.originalWeightKg),
              remainingWeightKg: Number(row.remainingWeightKg),
              warehouseId: row.warehouse?.code || row.warehouseId,
              warehouseName: row.warehouse?.name || '',
              warehouseLocationCode: row.warehouseLocation?.code || '',
              ownership: row.ownership,
              qualityStatus: row.qualityStatus,
              physicalStatus: row.physicalStatus,
              supplierName: row.supplierName || '',
              receiptDate: row.receiptDate instanceof Date ? row.receiptDate.toISOString() : String(row.receiptDate),
              allocations: (row.contractAllocations || []).map((allocation: any) => ({
                contractId: allocation.contractId,
                contractNumber: allocation.contract?.contractNumber || allocation.contractId,
                coilId: row.id,
                allocatedWeightKg: Number(allocation.allocatedWeightKg),
                ownership: allocation.ownership,
                notes: allocation.notes || undefined,
              })),
            } as PhysicalCoil;
          });
          physicalCoilsStore.splice(0, physicalCoilsStore.length, ...mapped);
        }
      } catch {
        // optional
      }
    })(),
    (async () => {
      try {
        const dbCoilIssueRecords = await prisma.coilIssueReturnRecord.findMany({
          include: {
            coil: { select: { id: true, coilId: true, coilPackNumber: true } },
            contract: { select: { id: true, contractNumber: true } },
            part: { select: { id: true, partNumber: true, name: true } },
            manufacturingOrder: { select: { id: true, moNumber: true } },
            productionOperation: {
              include: {
                operation: { select: { name: true } },
                plannedMachine: { select: { code: true, name: true } },
              },
            },
          },
          orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
        });
        if (dbCoilIssueRecords.length > 0) {
          coilIssueRecordsStore.splice(
            0,
            coilIssueRecordsStore.length,
            ...dbCoilIssueRecords.map((row: any) => ({
              id: row.id,
              coilId: row.coilId,
              coilCode: row.coil?.coilId || row.coil?.coilPackNumber || undefined,
              coilPackNumber: row.coil?.coilPackNumber || row.coil?.coilId || undefined,
              manufacturingOrderId: row.manufacturingOrder?.moNumber || row.manufacturingOrderId || '',
              rawManufacturingOrderId: row.manufacturingOrderId || undefined,
              moNumber: row.manufacturingOrder?.moNumber || undefined,
              productionOperationId: row.productionOperationId || undefined,
              inventoryDocumentId: row.inventoryDocumentId || undefined,
              documentNumber: row.documentNumber,
              issuedWeightKg: Number(row.issuedWeightKg),
              consumedWeightKg: Number(row.consumedWeightKg),
              returnedWeightKg: Number(row.returnedWeightKg),
              outstandingWeightKg: Number(row.outstandingWeightKg),
              varianceWeightKg: Number(row.varianceWeightKg),
              scrappedKg: Number(row.varianceWeightKg),
              status: row.status,
              issuedAt: row.issuedAt instanceof Date ? row.issuedAt.toISOString() : String(row.issuedAt),
              returnedAt: row.returnedAt instanceof Date ? row.returnedAt.toISOString() : row.returnedAt ? String(row.returnedAt) : undefined,
              notes: row.notes || undefined,
              contractId: row.contractId || undefined,
              contractNumber: row.contract?.contractNumber || undefined,
              partId: row.partId || undefined,
              partCode: row.part?.partNumber || undefined,
              partName: row.part?.name || undefined,
              operationStep: row.productionOperation?.stepNumber,
              operationName: row.productionOperation?.operation?.name || row.productionOperation?.stepName,
              plannedMachine: row.productionOperation?.plannedMachine
                ? `${row.productionOperation.plannedMachine.code} - ${row.productionOperation.plannedMachine.name}`
                : undefined,
            } as CoilIssueReturnRecord)),
          );
        }
      } catch {
        // optional
      }
    })(),
    (async () => {
      try {
        const docs = await queryInventoryDocumentsFromDb(prisma, mapDbDocumentToInventoryDocument);
        if (docs.length > 0) {
          inventoryDocsStore.splice(0, inventoryDocsStore.length, ...docs);
        }
      } catch {
        // optional
      }
    })(),
    (async () => {
      try {
        const rows = await prisma.customerOrder.findMany({
          include: { customer: true, orderLines: { include: { part: true }, orderBy: { lineNumber: 'asc' } } },
          orderBy: [{ orderDate: 'desc' }, { createdAt: 'desc' }],
        });
        if (rows.length > 0) {
          customerOrdersStore.splice(0, customerOrdersStore.length, ...rows.map(mapRelationalCustomerOrder));
        }
      } catch {
        // optional
      }
    })(),
    (async () => {
      try {
        await syncWipReadCacheFromPostgres();
      } catch {
        // optional
      }
    })(),
    (async () => {
      try {
        const dbMachines = await prisma.machine.findMany({
          include: { capabilities: { include: { operation: true } } },
        });
        if (dbMachines.length > 0) {
          for (const dbM of dbMachines) {
            const dbCaps = Array.from(
              new Set(
                (dbM.capabilities || [])
                  .map((c: any) => String(c.operation?.processType || '').trim())
                  .filter(Boolean)
              )
            ) as any[];
            const idx = machinesStore.findIndex(
              m => m.id === dbM.id || String(m.code || '').toUpperCase() === String(dbM.code || '').toUpperCase()
            );
            if (idx >= 0) {
              const mergedCaps = Array.from(
                new Set([...(machinesStore[idx].capabilities || []), ...dbCaps])
              ) as any[];
              machinesStore[idx] = {
                ...machinesStore[idx],
                id: dbM.id,
                code: dbM.code,
                name: dbM.name || machinesStore[idx].name,
                capabilities: mergedCaps.length > 0 ? mergedCaps : [machinesStore[idx].processType],
              };
            }
          }
        }
      } catch {
        // optional
      }
    })(),
  ]);
}

async function evaluateCloudSyncStatus(
  force = false,
  opts?: { skipPgRefresh?: boolean },
): Promise<CloudSyncCheckResult> {
  if (force && !opts?.skipPgRefresh && isDatabaseUrlConfigured() && !skipDbPartsMergeAfterPull) {
    try {
      const activeDbStatus = await checkDatabaseConnection(false);
      // Only refresh from active PG during check when active DB is Local PG (never pull Cloud state into local hash during check)
      if (activeDbStatus.dualLinks?.resolvedTarget !== 'CLOUD') {
        await refreshInMemoryStoresFromActivePostgres();
      }
    } catch {
      // keep existing memory state if probe fails
    }
  }
  const cfg = readDualDbStoredConfig();
  const localInfo = computeLocalSyncSnapshotInfo();
  const localRevision = recordLocalStateFingerprint(localInfo.hash);
  const refreshedCfg = readDualDbStoredConfig();
  const deviceLabel = refreshedCfg.deviceLabel || getDefaultDeviceLabel();
  const autoCheckEnabled = Boolean(refreshedCfg.autoCheckCloudUpdates);
  const checkIntervalSec = refreshedCfg.cloudCheckIntervalSec || 120;

  const remote = await fetchCloudSyncManifestLightweight(force, force ? 12_000 : 6000);
  if (!remote.cloudConfigured) {
    return {
      state: 'CLOUD_NOT_CONFIGURED',
      checkedAt: remote.checkedAt,
      cached: remote.cached,
      autoCheckEnabled,
      checkIntervalSec,
      deviceLabel,
      cloudConfigured: false,
      cloudReachable: false,
      localHash: localInfo.hash,
      localRevision,
      localUpdatedAt: refreshedCfg.lastLocalUpdatedAt,
      localCounts: localInfo.counts,
      lastSyncedCloudHash: refreshedCfg.lastSyncedCloudHash,
      lastSyncedCloudRevision: refreshedCfg.lastSyncedCloudRevision,
      lastSyncedCloudAt: refreshedCfg.lastSyncedCloudAt,
      cloudManifest: null,
      messageFa: 'لینک پایگاه داده آنلاین (Cloud) هنوز تنظیم نشده است.',
    };
  }

  if (!remote.cloudReachable) {
    return {
      state: 'CLOUD_UNREACHABLE',
      checkedAt: remote.checkedAt,
      cached: remote.cached,
      autoCheckEnabled,
      checkIntervalSec,
      deviceLabel,
      cloudConfigured: true,
      cloudReachable: false,
      latencyMs: remote.latencyMs,
      localHash: localInfo.hash,
      localRevision,
      localUpdatedAt: refreshedCfg.lastLocalUpdatedAt,
      localCounts: localInfo.counts,
      lastSyncedCloudHash: refreshedCfg.lastSyncedCloudHash,
      lastSyncedCloudRevision: refreshedCfg.lastSyncedCloudRevision,
      lastSyncedCloudAt: refreshedCfg.lastSyncedCloudAt,
      cloudManifest: null,
      error: remote.error,
      messageFa: 'امکان اتصال به پایگاه داده آنلاین در این لحظه وجود ندارد (بررسی بدون افت سرعت متوقف شد).',
    };
  }

  if (!remote.manifest && !remote.hasLegacySnapshot) {
    return {
      state: 'CLOUD_EMPTY',
      checkedAt: remote.checkedAt,
      cached: remote.cached,
      autoCheckEnabled,
      checkIntervalSec,
      deviceLabel,
      cloudConfigured: true,
      cloudReachable: true,
      latencyMs: remote.latencyMs,
      localHash: localInfo.hash,
      localRevision,
      localUpdatedAt: refreshedCfg.lastLocalUpdatedAt,
      localCounts: localInfo.counts,
      lastSyncedCloudHash: refreshedCfg.lastSyncedCloudHash,
      lastSyncedCloudRevision: refreshedCfg.lastSyncedCloudRevision,
      lastSyncedCloudAt: refreshedCfg.lastSyncedCloudAt,
      cloudManifest: null,
      messageFa: 'پایگاه داده آنلاین خالی است؛ می‌توانید با دکمه Push نسخه فعلی را آپلود کنید.',
    };
  }

  const cloudManifest: CloudSyncManifest = remote.manifest || {
    schemaVersion: 1,
    revision: 1,
    contentHash: `legacy-${remote.legacyUpdatedAt || 'snapshot'}`,
    updatedAt: remote.legacyUpdatedAt || remote.checkedAt,
    deviceLabel: 'سرور آنلاین (نسخه قبلی)',
    counts: localInfo.counts,
  };

  let state: GitSyncStatusCode = 'IN_SYNC';
  let messageFa = 'نسخه محلی و پایگاه داده آنلاین کاملاً همگام هستند.';

  if (localInfo.hash === cloudManifest.contentHash) {
    state = 'IN_SYNC';
    messageFa = `پایگاه داده این سیستم با نسخه آنلاین (Rev #${cloudManifest.revision}) کاملاً همگام است.`;
  } else if (!refreshedCfg.lastSyncedCloudHash) {
    state = 'REMOTE_AHEAD';
    messageFa = `نسخه آنلاین جدید (Rev #${cloudManifest.revision} از «${cloudManifest.deviceLabel}») یافت شد. برای همگام‌سازی این سیستم، Pull را بزنید.`;
  } else {
    const cloudChangedSinceSync = cloudManifest.contentHash !== refreshedCfg.lastSyncedCloudHash;
    const baseLocalHash = refreshedCfg.lastSyncedLocalHash || refreshedCfg.lastSyncedCloudHash;
    const localChangedSinceSync = localInfo.hash !== baseLocalHash;

    if (cloudChangedSinceSync && !localChangedSinceSync) {
      state = 'REMOTE_AHEAD';
      messageFa = `نسخه جدیدتر (Rev #${cloudManifest.revision}) از «${cloudManifest.deviceLabel}» در دیتابیس آنلاین ثبت شده است. دیتابیس خود را آپدیت (Pull) کنید.`;
    } else if (!cloudChangedSinceSync && localChangedSinceSync) {
      state = 'LOCAL_AHEAD';
      messageFa = `تغییرات جدیدی روی این سیستم («${deviceLabel}») ایجاد شده که هنوز به دیتابیس آنلاین آپلود (Push) نشده است.`;
    } else if (cloudChangedSinceSync && localChangedSinceSync) {
      state = 'DIVERGED';
      messageFa = `هم در این سیستم و هم در دیتابیس آنلاین (توسط «${cloudManifest.deviceLabel}») تغییرات جدیدی وجود دارد. دریافت آنلاین (Pull) یا ارسال محلی (Push) را انتخاب کنید.`;
    } else {
      // Neither cloud nor local changed since the last completed Pull/Push sync
      state = 'IN_SYNC';
      messageFa = `پایگاه داده این سیستم با نسخه آنلاین (Rev #${cloudManifest.revision}) کاملاً همگام است.`;
    }
  }

  return {
    state,
    checkedAt: remote.checkedAt,
    cached: remote.cached,
    autoCheckEnabled,
    checkIntervalSec,
    deviceLabel,
    cloudConfigured: true,
    cloudReachable: true,
    latencyMs: remote.latencyMs,
    localHash: localInfo.hash,
    localRevision,
    localUpdatedAt: refreshedCfg.lastLocalUpdatedAt,
    localCounts: localInfo.counts,
    lastSyncedCloudHash: refreshedCfg.lastSyncedCloudHash,
    lastSyncedCloudRevision: refreshedCfg.lastSyncedCloudRevision,
    lastSyncedCloudAt: refreshedCfg.lastSyncedCloudAt,
    cloudManifest,
    messageFa,
  };
}

async function writeFullSnapshotBundleToPgUrl(
  targetUrl: string,
  inventoryPayload: any,
  wipPayload: ReturnType<typeof exportProductionWipSnapshotPayload>,
  manifestOrBuilder: CloudSyncManifest | ((remoteExistingManifest: CloudSyncManifest | null) => CloudSyncManifest),
  alsoSyncRelationalParts = true,
): Promise<{
  relationalPartsSynced: number;
  deactivatedPartsCount: number;
  relationalSyncWarning?: string;
  manifest: CloudSyncManifest;
  latencyMs: number;
}> {
  const started = Date.now();
  return withNodePgClient(
    targetUrl,
    95_000,
    async (pgClient, enrichedUrl) => {
      const schemaEnsure = await ensureTargetFullSchemaBestEffort(pgClient, enrichedUrl);
      const schemaReady = schemaEnsure.ready;
      await ensureTargetSnapshotTables(pgClient);

      let manifest: CloudSyncManifest;
      if (typeof manifestOrBuilder === 'function') {
        let remoteManifest: CloudSyncManifest | null = null;
        try {
          const curRes = await pgClient.query(
            `SELECT "payload" FROM "inventory_app_state_snapshots" WHERE "id" = $1 LIMIT 1`,
            [CLOUD_SYNC_MANIFEST_ID],
          );
          const rawPayload = curRes.rows?.[0]?.payload;
          if (rawPayload) {
            remoteManifest = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
          }
        } catch {
          remoteManifest = null;
        }
        manifest = manifestOrBuilder(remoteManifest);
      } else {
        manifest = manifestOrBuilder;
      }

      await pgClient.query(
        `INSERT INTO "inventory_app_state_snapshots" ("id", "payload", "updatedAt")
         VALUES ($1, $2::jsonb, CURRENT_TIMESTAMP)
         ON CONFLICT ("id") DO UPDATE SET "payload" = EXCLUDED."payload", "updatedAt" = CURRENT_TIMESTAMP`,
        [INVENTORY_APP_SNAPSHOT_ID, JSON.stringify(inventoryPayload)],
      );

      await pgClient.query(
        `INSERT INTO "wip_state_snapshots" ("id", "payload", "version", "updatedAt")
         VALUES ($1, $2::jsonb, $3, CURRENT_TIMESTAMP)
         ON CONFLICT ("id") DO UPDATE SET "payload" = EXCLUDED."payload", "version" = EXCLUDED."version", "updatedAt" = CURRENT_TIMESTAMP`,
        ['production-wip-state', JSON.stringify(wipPayload), manifest.revision],
      );

      await pgClient.query(
        `INSERT INTO "inventory_app_state_snapshots" ("id", "payload", "updatedAt")
         VALUES ($1, $2::jsonb, CURRENT_TIMESTAMP)
         ON CONFLICT ("id") DO UPDATE SET "payload" = EXCLUDED."payload", "updatedAt" = CURRENT_TIMESTAMP`,
        [CLOUD_SYNC_MANIFEST_ID, JSON.stringify(manifest)],
      );

      let relationalPartsSynced = 0;
      let deactivatedPartsCount = 0;
      let relationalSyncWarning: string | undefined;

      if (alsoSyncRelationalParts && schemaReady && Array.isArray(inventoryPayload?.parts)) {
        try {
          // 1. Bulk sync Units of Measure in max 2 queries
          const existingUomRes = await pgClient.query(`SELECT "id", "code" FROM "units_of_measure"`);
          const uomByCode = new Map<string, string>();
          const claimedUomIds = new Set<string>();
          for (const row of (existingUomRes.rows || []) as Array<{ id: string; code: string }>) {
            uomByCode.set(String(row.code).toUpperCase(), row.id);
            claimedUomIds.add(row.id);
          }

          const unitsToSync = Array.isArray(inventoryPayload?.units) && inventoryPayload.units.length > 0
            ? inventoryPayload.units
            : unitsStore;
          const uIds: string[] = [];
          const uCodes: string[] = [];
          const uNames: string[] = [];
          const uIsBase: boolean[] = [];
          const seenUomCodes = new Set<string>();

          for (const u of unitsToSync) {
            const code = String(u?.symbol || u?.code || 'PCS').trim().toUpperCase();
            if (!code || seenUomCodes.has(code)) continue;
            seenUomCodes.add(code);
            let targetUomId = uomByCode.get(code);
            if (!targetUomId) {
              const candidate = u?.id && String(u.id).startsWith('UNIT-') ? String(u.id) : `UNIT-${code}`;
              targetUomId = !claimedUomIds.has(candidate) ? candidate : `UNIT-${code}-${crypto.randomUUID().slice(0, 6)}`;
              claimedUomIds.add(targetUomId);
              uomByCode.set(code, targetUomId);
            }
            uIds.push(targetUomId);
            uCodes.push(code);
            uNames.push(String(u?.title || u?.name || `واحد ${code}`));
            uIsBase.push(Boolean(u?.isBaseUnit ?? (code === 'KG' || code === 'PCS')));
          }
          for (const def of CANONICAL_DEFAULT_UNITS) {
            const reqCode = def.symbol.toUpperCase();
            if (!seenUomCodes.has(reqCode)) {
              seenUomCodes.add(reqCode);
              const targetUomId = uomByCode.get(reqCode) || (!claimedUomIds.has(def.id) ? def.id : `UNIT-${reqCode}-${crypto.randomUUID().slice(0, 6)}`);
              uomByCode.set(reqCode, targetUomId);
              claimedUomIds.add(targetUomId);
              uIds.push(targetUomId);
              uCodes.push(reqCode);
              uNames.push(def.title);
              uIsBase.push(Boolean(def.isBaseUnit ?? (reqCode === 'KG' || reqCode === 'PCS' || reqCode === 'M')));
            }
          }
          if (uCodes.length > 0) {
            await pgClient.query(
              `INSERT INTO "units_of_measure" ("id", "code", "name", "symbol", "isBase", "active", "createdAt")
               SELECT x.id, x.code, x.name, x.code, x.is_base, true, CURRENT_TIMESTAMP
               FROM unnest($1::text[], $2::text[], $3::text[], $4::boolean[]) AS x(id, code, name, is_base)
               ON CONFLICT ("code") DO UPDATE SET
                 "name" = EXCLUDED."name",
                 "symbol" = EXCLUDED."symbol",
                 "active" = true`,
              [uIds, uCodes, uNames, uIsBase],
            );
          }

          const refreshedUoms = await pgClient.query(`SELECT "id", "code" FROM "units_of_measure"`);
          const uomMap = new Map<string, string>();
          for (const row of (refreshedUoms.rows || []) as Array<{ id: string; code: string }>) {
            uomMap.set(String(row.code).toUpperCase(), row.id);
          }
          const fallbackUomId = uomMap.get('PCS') || Array.from(uomMap.values())[0];

          // 2. Bulk sync Materials needed by parts in max 2 queries
          const matMap = new Map<string, string>();
          try {
            const matRes = await pgClient.query(`SELECT "id", "code" FROM "materials"`);
            const claimedMatIds = new Set<string>();
            for (const row of (matRes.rows || []) as Array<{ id: string; code: string }>) {
              matMap.set(String(row.code).toUpperCase(), row.id);
              claimedMatIds.add(row.id);
            }
            const missingMats = new Map<string, { id: string; code: string; name: string; grade: string }>();
            for (const p of inventoryPayload.parts as Part[]) {
              const gradeStr = String(p?.materialGrade || '').trim().toUpperCase();
              if (!gradeStr) continue;
              const cleaned = gradeStr.replace(/[^A-Z0-9_-]/g, '');
              const matCode = cleaned
                ? `MAT-${cleaned}`
                : `MAT-${Buffer.from(gradeStr).toString('hex').slice(0, 12).toUpperCase()}`;
              if (!matMap.has(matCode) && !missingMats.has(matCode)) {
                const candidateId = !claimedMatIds.has(matCode) ? matCode : `MAT-${crypto.randomUUID().slice(0, 12)}`;
                claimedMatIds.add(candidateId);
                missingMats.set(matCode, {
                  id: candidateId,
                  code: matCode,
                  name: `ورق فولادی گرید ${gradeStr}`,
                  grade: gradeStr,
                });
              }
            }
            if (missingMats.size > 0) {
              const matsArr = Array.from(missingMats.values());
              await pgClient.query(
                `INSERT INTO "materials" ("id", "code", "name", "grade", "active", "createdAt", "updatedAt")
                 SELECT x.id, x.code, x.name, x.grade, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                 FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS x(id, code, name, grade)
                 ON CONFLICT ("code") DO UPDATE SET
                   "grade" = EXCLUDED."grade",
                   "active" = true,
                   "updatedAt" = CURRENT_TIMESTAMP`,
                [
                  matsArr.map(m => m.id),
                  matsArr.map(m => m.code),
                  matsArr.map(m => m.name),
                  matsArr.map(m => m.grade),
                ],
              );
              const refreshedMats = await pgClient.query(`SELECT "id", "code" FROM "materials"`);
              for (const row of (refreshedMats.rows || []) as Array<{ id: string; code: string }>) {
                matMap.set(String(row.code).toUpperCase(), row.id);
              }
            }
          } catch {
            // materials table is optional in older custom schemas
          }

          if (fallbackUomId) {
            // Deduplicate case-insensitively by normalized partNumber
            const dedupPartsMap = new Map<string, { partNumber: string; part: Part }>();
            for (const p of inventoryPayload.parts as Part[]) {
              if (!p?.code || !p?.name) continue;
              const partNumber = normalizeExcelDigits(p.code);
              if (partNumber) {
                dedupPartsMap.set(partNumber.toUpperCase(), { partNumber, part: p });
              }
            }

            await pgClient.query('BEGIN');
            try {
              const existingPartsRes = await pgClient.query(
                `SELECT "id", "partNumber", "active" FROM "parts"`,
              );
              const existingRows = (existingPartsRes.rows || []) as Array<{
                id: string;
                partNumber: string;
                active: boolean;
              }>;
              const existingById = new Map(existingRows.map(r => [r.id, r]));
              const existingByExactCode = new Map(existingRows.map(r => [r.partNumber, r]));
              const existingByUpperCode = new Map(existingRows.map(r => [r.partNumber.toUpperCase(), r]));
              const claimedPartIds = new Set(existingRows.map(r => r.id));

              interface PreparedSyncPart {
                id: string;
                isExisting: boolean;
                partNumber: string;
                supplierPartNumber: string | null;
                name: string;
                category: string;
                carModel: string | null;
                unitId: string;
                materialId: string | null;
                thicknessMm: number | null;
                weightNetKg: number;
                weightGrossKg: number;
                minSafetyStock: number;
                maxStock: number | null;
                leadTimeDays: number;
              }

              const preparedList: PreparedSyncPart[] = [];
              const canonicalTargetIds = new Set<string>();
              const usedTargetPartNumbers = new Set<string>();

              for (const [upperCode, { partNumber, part: p }] of dedupPartsMap.entries()) {
                const matchedExisting =
                  existingByExactCode.get(partNumber) ||
                  existingByUpperCode.get(upperCode) ||
                  (p.id ? existingById.get(p.id) : undefined);

                let targetId: string;
                if (matchedExisting && !canonicalTargetIds.has(matchedExisting.id)) {
                  targetId = matchedExisting.id;
                } else if (p.id && !claimedPartIds.has(p.id)) {
                  targetId = p.id;
                  claimedPartIds.add(targetId);
                } else {
                  targetId = crypto.randomUUID();
                  claimedPartIds.add(targetId);
                }
                canonicalTargetIds.add(targetId);
                usedTargetPartNumbers.add(partNumber);

                const normCat = normalizePartCategory(p.category, partNumber);
                const normUom = normalizePartUnit(p.unit, normCat);
                let resolvedUomId = uomMap.get(normUom);
                if (!resolvedUomId) {
                  const uomInsertRes = await pgClient.query(
                    `INSERT INTO "units_of_measure" ("id", "code", "name", "symbol", "isBase", "active", "createdAt")
                     VALUES ($1, $2, $3, $2, $4, true, CURRENT_TIMESTAMP)
                     ON CONFLICT ("code") DO UPDATE SET "active" = true
                     RETURNING "id"`,
                    [
                      `UNIT-${normUom}`,
                      normUom,
                      getUomFullLabelFa(normUom),
                      normUom === 'KG' || normUom === 'PCS' || normUom === 'M',
                    ],
                  );
                  resolvedUomId = uomInsertRes.rows?.[0]?.id as string | undefined;
                  if (resolvedUomId) {
                    uomMap.set(normUom, resolvedUomId);
                  }
                }
                const uomId = resolvedUomId || fallbackUomId;

                let materialId: string | null = null;
                const gradeStr = String(p.materialGrade || '').trim().toUpperCase();
                if (gradeStr) {
                  const cleaned = gradeStr.replace(/[^A-Z0-9_-]/g, '');
                  const matCode = cleaned
                    ? `MAT-${cleaned}`
                    : `MAT-${Buffer.from(gradeStr).toString('hex').slice(0, 12).toUpperCase()}`;
                  materialId = matMap.get(matCode) || null;
                }

                const weightVal = Math.max(0.0001, parseExcelNumber(p.weightPerUnitKg, 1));
                const minSafety = Math.max(0, parseExcelNumber(p.minStock, 0));
                const maxStock = p.maxStock != null && Number(p.maxStock) > 0 ? parseExcelNumber(p.maxStock, 0) : null;
                const thicknessMm = p.thicknessMm != null && Number(p.thicknessMm) > 0 ? parseExcelNumber(p.thicknessMm, 0) : null;
                const leadTime = Math.max(1, Math.round(Number(p.leadTimeDays) || 1));

                preparedList.push({
                  id: targetId,
                  isExisting: Boolean(matchedExisting && matchedExisting.id === targetId),
                  partNumber,
                  supplierPartNumber: p.sapcoCode ? String(p.sapcoCode).trim() : null,
                  name: String(p.name).trim(),
                  category: normCat,
                  carModel: p.carModel ? String(p.carModel).trim() : null,
                  unitId: uomId,
                  materialId,
                  thicknessMm,
                  weightNetKg: weightVal,
                  weightGrossKg: weightVal,
                  minSafetyStock: minSafety,
                  maxStock,
                  leadTimeDays: leadTime,
                });
              }

              // Deactivate any DB rows not in the canonical target set FIRST and free colliding partNumbers on obsolete rows
              const allCanonicalIdArray = Array.from(canonicalTargetIds);
              if (allCanonicalIdArray.length > 0) {
                const deactRes = await pgClient.query(
                  `UPDATE "parts" SET "active" = false, "updatedAt" = CURRENT_TIMESTAMP
                   WHERE "active" = true AND NOT ("id" = ANY($1::text[]))`,
                  [allCanonicalIdArray],
                );
                deactivatedPartsCount = deactRes.rowCount || 0;

                // Free any unique partNumber held by a deactivated/non-canonical row so renames never fail
                const targetNumberArray = Array.from(usedTargetPartNumbers);
                if (targetNumberArray.length > 0) {
                  await pgClient.query(
                    `UPDATE "parts"
                     SET "partNumber" = "partNumber" || '__OBSOLETE__' || LEFT("id", 8),
                         "active" = false,
                         "updatedAt" = CURRENT_TIMESTAMP
                     WHERE NOT ("id" = ANY($1::text[]))
                       AND "partNumber" = ANY($2::text[])`,
                    [allCanonicalIdArray, targetNumberArray],
                  );
                }
              } else {
                const deactRes = await pgClient.query(
                  `UPDATE "parts" SET "active" = false, "updatedAt" = CURRENT_TIMESTAMP WHERE "active" = true`,
                );
                deactivatedPartsCount = deactRes.rowCount || 0;
              }

              const rowsToUpdate = preparedList.filter(r => r.isExisting);
              const rowsToInsert = preparedList.filter(r => !r.isExisting);
              const BULK_CHUNK = 800;

              for (let i = 0; i < rowsToUpdate.length; i += BULK_CHUNK) {
                const chunk = rowsToUpdate.slice(i, i + BULK_CHUNK);
                await pgClient.query(
                  `UPDATE "parts" AS t
                   SET "partNumber" = v.part_number,
                       "supplierPartNumber" = v.supplier_part_number,
                       "name" = v.name,
                       "category" = v.category,
                       "carModel" = v.car_model,
                       "unitId" = v.unit_id,
                       "materialId" = v.material_id,
                       "thicknessMm" = v.thickness_mm,
                       "weightNetKg" = v.weight_net_kg,
                       "weightGrossKg" = v.weight_gross_kg,
                       "minSafetyStock" = v.min_safety_stock,
                       "maxStock" = v.max_stock,
                       "leadTimeDays" = v.lead_time_days,
                       "active" = true,
                       "updatedAt" = CURRENT_TIMESTAMP
                   FROM unnest(
                     $1::text[], $2::text[], $3::text[], $4::text[], $5::"PartCategory"[],
                     $6::text[], $7::text[], $8::text[], $9::numeric[], $10::numeric[],
                     $11::numeric[], $12::numeric[], $13::numeric[], $14::int4[]
                   ) AS v(
                     id, part_number, supplier_part_number, name, category,
                     car_model, unit_id, material_id, thickness_mm, weight_net_kg,
                     weight_gross_kg, min_safety_stock, max_stock, lead_time_days
                   )
                   WHERE t."id" = v.id`,
                  [
                    chunk.map(r => r.id),
                    chunk.map(r => r.partNumber),
                    chunk.map(r => r.supplierPartNumber),
                    chunk.map(r => r.name),
                    chunk.map(r => r.category),
                    chunk.map(r => r.carModel),
                    chunk.map(r => r.unitId),
                    chunk.map(r => r.materialId),
                    chunk.map(r => r.thicknessMm),
                    chunk.map(r => r.weightNetKg),
                    chunk.map(r => r.weightGrossKg),
                    chunk.map(r => r.minSafetyStock),
                    chunk.map(r => r.maxStock),
                    chunk.map(r => r.leadTimeDays),
                  ],
                );
                relationalPartsSynced += chunk.length;
              }

              for (let i = 0; i < rowsToInsert.length; i += BULK_CHUNK) {
                const chunk = rowsToInsert.slice(i, i + BULK_CHUNK);
                await pgClient.query(
                  `INSERT INTO "parts" (
                     "id", "partNumber", "supplierPartNumber", "name", "category",
                     "carModel", "unitId", "materialId", "thicknessMm", "weightNetKg",
                     "weightGrossKg", "scrapNormPercent", "minSafetyStock", "maxStock",
                     "leadTimeDays", "active", "createdAt", "updatedAt"
                   )
                   SELECT
                     v.id, v.part_number, v.supplier_part_number, v.name, v.category,
                     v.car_model, v.unit_id, v.material_id, v.thickness_mm, v.weight_net_kg,
                     v.weight_gross_kg, 0, v.min_safety_stock, v.max_stock,
                     v.lead_time_days, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                   FROM unnest(
                     $1::text[], $2::text[], $3::text[], $4::text[], $5::"PartCategory"[],
                     $6::text[], $7::text[], $8::text[], $9::numeric[], $10::numeric[],
                     $11::numeric[], $12::numeric[], $13::numeric[], $14::int4[]
                   ) AS v(
                     id, part_number, supplier_part_number, name, category,
                     car_model, unit_id, material_id, thickness_mm, weight_net_kg,
                     weight_gross_kg, min_safety_stock, max_stock, lead_time_days
                   )
                   ON CONFLICT ("partNumber") DO UPDATE SET
                     "supplierPartNumber" = EXCLUDED."supplierPartNumber",
                     "name" = EXCLUDED."name",
                     "category" = EXCLUDED."category",
                     "carModel" = EXCLUDED."carModel",
                     "unitId" = EXCLUDED."unitId",
                     "materialId" = EXCLUDED."materialId",
                     "thicknessMm" = EXCLUDED."thicknessMm",
                     "weightNetKg" = EXCLUDED."weightNetKg",
                     "weightGrossKg" = EXCLUDED."weightGrossKg",
                     "minSafetyStock" = EXCLUDED."minSafetyStock",
                     "maxStock" = EXCLUDED."maxStock",
                     "leadTimeDays" = EXCLUDED."leadTimeDays",
                     "active" = true,
                     "updatedAt" = CURRENT_TIMESTAMP`,
                  [
                    chunk.map(r => r.id),
                    chunk.map(r => r.partNumber),
                    chunk.map(r => r.supplierPartNumber),
                    chunk.map(r => r.name),
                    chunk.map(r => r.category),
                    chunk.map(r => r.carModel),
                    chunk.map(r => r.unitId),
                    chunk.map(r => r.materialId),
                    chunk.map(r => r.thicknessMm),
                    chunk.map(r => r.weightNetKg),
                    chunk.map(r => r.weightGrossKg),
                    chunk.map(r => r.minSafetyStock),
                    chunk.map(r => r.maxStock),
                    chunk.map(r => r.leadTimeDays),
                  ],
                );
                relationalPartsSynced += chunk.length;
              }

              await pgClient.query('COMMIT');
            } catch (txErr) {
              await pgClient.query('ROLLBACK').catch(() => {});
              throw txErr;
            }
          }
        } catch (relErr) {
          relationalSyncWarning = relErr instanceof Error ? relErr.message : String(relErr);
          console.warn('[KPIMS Cloud Sync] Relational part batch sync warning:', relationalSyncWarning);
        }
      } else if (alsoSyncRelationalParts && !schemaReady) {
        relationalSyncWarning = schemaEnsure.warning
          ? `جداول رابطه‌ای PostgreSQL ایجاد نشد (اسنپ‌شات کامل ذخیره شد): ${schemaEnsure.warning}`
          : 'جداول رابطه‌ای PostgreSQL در پایگاه داده مقصد آماده نبود؛ اسنپ‌شات کامل ذخیره شد.';
      }

      return {
        relationalPartsSynced,
        deactivatedPartsCount,
        relationalSyncWarning,
        manifest,
        latencyMs: Date.now() - started,
      };
    },
    { retries: 1 },
  );
}

// Lightweight Git-like Update Checker (zero heavy payload transfer)
apiRouter.get('/db/sync/check', async (req: Request, res: Response) => {
  try {
    const force = req.query.force === 'true';
    const data = await evaluateCloudSyncStatus(force);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بررسی نسخه پایگاه داده آنلاین',
    });
  }
});

// Explicit Push: Laptop / Current Machine -> Cloud (Online) DB (Single pure-Node pg connection)
apiRouter.post('/db/sync/push', async (req: Request, res: Response) => {
  try {
    const cfg = readDualDbStoredConfig();
    if (!isValidPostgresUrlSyntax(cfg.cloudDbUrl)) {
      return res.status(400).json({
        success: false,
        error: 'لینک پایگاه داده آنلاین (Cloud DB) هنوز تنظیم نشده است. لطفاً ابتدا آن را در تنظیمات وارد و ذخیره کنید.',
      });
    }

    const customDeviceLabel =
      typeof req.body?.deviceLabel === 'string' && req.body.deviceLabel.trim()
        ? req.body.deviceLabel.trim().slice(0, 48)
        : cfg.deviceLabel || getDefaultDeviceLabel();

    // Refresh in-memory stores from active PostgreSQL relational tables first so Push uploads authoritative data
    await refreshInMemoryStoresFromActivePostgres();

    // Ensure all cross-module references reflect the latest part catalog before snapshotting & pushing
    const healedBeforePush = reconcileAllPartReferencesFromCatalog();
    if (healedBeforePush.totalUpdated > 0) {
      await persistInventoryAppState();
      await persistProductionWipState();
    }

    const localInfo = computeLocalSyncSnapshotInfo();
    writeInventoryDiskSnapshot(localInfo.inventoryPayload);

    const writeRes = await writeFullSnapshotBundleToPgUrl(
      cfg.cloudDbUrl,
      localInfo.inventoryPayload,
      localInfo.wipPayload,
      remoteManifest => {
        const nextRevision =
          Math.max(
            remoteManifest?.revision || 0,
            cfg.lastSyncedCloudRevision || 0,
            cfg.lastLocalRevision || 0,
          ) + 1;
        return {
          schemaVersion: 1,
          revision: nextRevision,
          contentHash: localInfo.hash,
          updatedAt: new Date().toISOString(),
          deviceLabel: customDeviceLabel,
          counts: localInfo.counts,
        };
      },
      true,
    );

    // Also synchronize full relational tables (operations, machines, dies, routings, BOMs, contracts, etc.) to Cloud DB
    let cloudRelationalSync: RelationalSyncSummary | null = null;
    let cloudRelationalSyncWarning: string | undefined;
    try {
      const activeDbStatus = await checkDatabaseConnection(false);
      if (activeDbStatus.dualLinks?.resolvedTarget === 'CLOUD' && isDatabaseUrlConfigured()) {
        cloudRelationalSync = await syncSnapshotBundleToRelationalPostgres(
          getPrismaClient(),
          localInfo.inventoryPayload,
          localInfo.wipPayload,
        );
      } else {
        const tempCloudPrisma = new PrismaClient({
          datasources: { db: { url: enrichPoolerParameters(cfg.cloudDbUrl) } },
        });
        try {
          cloudRelationalSync = await syncSnapshotBundleToRelationalPostgres(
            tempCloudPrisma,
            localInfo.inventoryPayload,
            localInfo.wipPayload,
          );
        } finally {
          await tempCloudPrisma.$disconnect().catch(() => {});
        }
      }
      if (cloudRelationalSync?.warnings?.length) {
        cloudRelationalSyncWarning = cloudRelationalSync.warnings.slice(0, 3).join(' | ');
      }
    } catch (relPushErr) {
      cloudRelationalSyncWarning =
        relPushErr instanceof Error ? relPushErr.message : String(relPushErr);
      console.warn('[KPIMS Cloud Push] Relational entity sync warning:', cloudRelationalSyncWarning);
    }

    const deactivatedNote =
      writeRes.deactivatedPartsCount > 0 ? `، ${writeRes.deactivatedPartsCount} قطعه حذف‌شده غیرفعال شد` : '';
    const relDetailsNote = cloudRelationalSync
      ? ` + جداول رابطه‌ای (${cloudRelationalSync.contractsSynced} قرارداد، ${cloudRelationalSync.bomsSynced} BOM، ${cloudRelationalSync.routingsSynced} مسیر، ${cloudRelationalSync.operationsSynced} عملیات، ${cloudRelationalSync.manufacturingOrdersSynced} دستور کار)`
      : '';
    const combinedWarning = [writeRes.relationalSyncWarning, cloudRelationalSyncWarning]
      .filter(Boolean)
      .join(' | ');
    const warningNote = combinedWarning ? ` [هشدار جدول رابطه‌ای: ${combinedWarning}]` : '';
    const summary = `آپلود کامل (Push #${writeRes.manifest.revision}) از «${customDeviceLabel}» به دیتابیس آنلاین انجام شد (${localInfo.counts.parts} قطعه، ${localInfo.counts.manufacturingOrders} دستور تولید، ${localInfo.counts.inventoryDocs} سند انبار${deactivatedNote}${relDetailsNote}).${warningNote}`;
    recordCloudSyncCompleted(writeRes.manifest, localInfo.hash, summary);
    setCloudManifestCache(cfg.cloudDbUrl, writeRes.manifest, writeRes.latencyMs);

    const checkResult = await evaluateCloudSyncStatus(false, { skipPgRefresh: true });
    res.json({
      success: true,
      message: summary,
      manifest: writeRes.manifest,
      relationalPartsSynced: writeRes.relationalPartsSynced,
      deactivatedPartsCount: writeRes.deactivatedPartsCount,
      relationalSync: cloudRelationalSync,
      relationalSyncWarning: combinedWarning || undefined,
      checkResult,
      status: await checkDatabaseConnection(false),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در آپلود داده‌ها به پایگاه داده آنلاین (Push)',
    });
  }
});

// Explicit Pull: Cloud (Online) DB -> Current Machine (Memory + Disk + Active Relational PostgreSQL)
apiRouter.post('/db/sync/pull', async (_req: Request, res: Response) => {
  try {
    const cfg = readDualDbStoredConfig();
    if (!isValidPostgresUrlSyntax(cfg.cloudDbUrl)) {
      return res.status(400).json({
        success: false,
        error: 'لینک پایگاه داده آنلاین (Cloud DB) هنوز تنظیم نشده است.',
      });
    }

    const started = Date.now();
    const pulled = await withNodePgClient(
      cfg.cloudDbUrl,
      45_000,
      async pgClient => {
        const regRes = await pgClient.query(
          `SELECT to_regclass('public.inventory_app_state_snapshots')::text AS snap, to_regclass('public.wip_state_snapshots')::text AS wip`,
        );
        const regRow = regRes.rows?.[0] as { snap: string | null; wip: string | null } | undefined;
        if (!regRow?.snap) {
          return null;
        }

        const invRes = await pgClient.query(
          `SELECT "payload", "updatedAt" FROM "inventory_app_state_snapshots" WHERE "id" = $1 LIMIT 1`,
          [INVENTORY_APP_SNAPSHOT_ID],
        );
        const manifestRes = await pgClient.query(
          `SELECT "payload", "updatedAt" FROM "inventory_app_state_snapshots" WHERE "id" = $1 LIMIT 1`,
          [CLOUD_SYNC_MANIFEST_ID],
        );

        let wipRows: Array<{ payload: any; version: number }> = [];
        if (regRow.wip) {
          const wipRes = await pgClient.query(
            `SELECT "payload", "version" FROM "wip_state_snapshots" WHERE "id" = $1 LIMIT 1`,
            ['production-wip-state'],
          );
          wipRows = (wipRes.rows || []) as Array<{ payload: any; version: number }>;
        }

        const parseJson = (val: any) => (typeof val === 'string' ? JSON.parse(val) : val);
        const invRow = invRes.rows?.[0] as { payload: any; updatedAt: Date | string } | undefined;
        const manifestRow = manifestRes.rows?.[0] as { payload: any; updatedAt: Date | string } | undefined;

        const invPayload = invRow?.payload ? parseJson(invRow.payload) : null;
        const wipPayload = wipRows?.[0]?.payload ? parseJson(wipRows[0].payload) : null;
        const manifestPayload = manifestRow?.payload ? (parseJson(manifestRow.payload) as CloudSyncManifest) : null;

        return {
          invPayload,
          invUpdatedAt: invRow?.updatedAt ? new Date(invRow.updatedAt).toISOString() : undefined,
          wipPayload,
          wipVersion: wipRows?.[0]?.version,
          manifestPayload,
        };
      },
      { retries: 1 },
    );
    const pullLatencyMs = Date.now() - started;

    if (!pulled || (!pulled.invPayload && !pulled.wipPayload)) {
      return res.status(404).json({
        success: false,
        error: 'در پایگاه داده آنلاین هنوز نسخه‌ای برای دریافت (Pull) آپلود نشده است.',
      });
    }

    if (pulled.invPayload) {
      applyHydratedInventoryPayload(pulled.invPayload);
    }
    if (pulled.wipPayload) {
      replaceProductionWipStateFromSync(pulled.wipPayload, pulled.wipVersion);
    }
    const healedOnPull = reconcileAllPartReferencesFromCatalog();
    lastLocalPartMutationMs = Date.now();

    const activeStatusBeforeSync = await checkDatabaseConnection(false);
    const activeIsCloud = activeStatusBeforeSync.dualLinks?.resolvedTarget === 'CLOUD';

    if (activeIsCloud) {
      // Active DB IS the Cloud DB we just pulled from — persist to local disk without re-uploading snapshot back to Cloud
      writeInventoryDiskSnapshot(buildInventoryAppStatePayload());
    } else {
      if (pulled.invPayload || healedOnPull.totalUpdated > 0) {
        await persistInventoryAppState();
      }
      if (healedOnPull.totalUpdated > 0 || pulled.wipPayload) {
        await persistProductionWipState();
      }
    }

    const postPullInfo = computeLocalSyncSnapshotInfo();
    const resolvedManifest: CloudSyncManifest = pulled.manifestPayload || {
      schemaVersion: 1,
      revision: (cfg.lastSyncedCloudRevision || 0) + 1,
      contentHash: postPullInfo.hash,
      updatedAt: pulled.invUpdatedAt || new Date().toISOString(),
      deviceLabel: 'سرور آنلاین',
      counts: postPullInfo.counts,
    };

    // Synchronize pulled snapshot entities (contracts, BOMs, routings, operations, machines, dies, etc.)
    // into the active Local PostgreSQL relational tables so all PostgreSQL-backed endpoints immediately serve the pulled data.
    // When activeIsCloud is true, we already pulled from Cloud DB so we avoid redundantly writing back to Cloud DB.
    let activeRelationalSync: RelationalSyncSummary | null = null;
    let activeRelationalWarning: string | undefined;
    if (!activeIsCloud && isDatabaseUrlConfigured()) {
      try {
        await syncPartsToPostgres(partsStore, undefined, { deactivateMissing: true });
        activeRelationalSync = await syncSnapshotBundleToRelationalPostgres(
          getPrismaClient(),
          pulled.invPayload || postPullInfo.inventoryPayload,
          pulled.wipPayload || postPullInfo.wipPayload,
        );
        if (activeRelationalSync.warnings.length > 0) {
          activeRelationalWarning = activeRelationalSync.warnings.slice(0, 3).join(' | ');
        }
      } catch (relErr) {
        activeRelationalWarning = relErr instanceof Error ? relErr.message : String(relErr);
        console.warn('[KPIMS Cloud Pull] Active PostgreSQL relational sync warning:', activeRelationalWarning);
      }
    }

    // If a Local PostgreSQL URL is configured and reachable on this PC, push the pulled state & relational rows into it too!
    let localPgUpdated = false;
    let localPgWarning: string | undefined;
    let localRelationalSynced = 0;
    let localDeactivatedCount = 0;
    let localRelationalSync: RelationalSyncSummary | null = null;
    if (isValidPostgresUrlSyntax(cfg.localDbUrl)) {
      try {
        const localWriteRes = await writeFullSnapshotBundleToPgUrl(
          cfg.localDbUrl,
          postPullInfo.inventoryPayload,
          postPullInfo.wipPayload,
          resolvedManifest,
          true,
        );
        localPgUpdated = true;
        localRelationalSynced = localWriteRes.relationalPartsSynced;
        localDeactivatedCount = localWriteRes.deactivatedPartsCount;
        if (localWriteRes.relationalSyncWarning) {
          localPgWarning = localWriteRes.relationalSyncWarning;
        }
        // Run relational sync against Local PostgreSQL whenever active DB is Cloud or active relational sync didn't run
        // (e.g. HYBRID_DISK fallback mode), so Local PostgreSQL relational tables always match the pulled data.
        if (activeIsCloud || !activeRelationalSync) {
          const tempLocalPrisma = new PrismaClient({
            datasources: { db: { url: enrichPoolerParameters(cfg.localDbUrl) } },
          });
          try {
            localRelationalSync = await syncSnapshotBundleToRelationalPostgres(
              tempLocalPrisma,
              pulled.invPayload || postPullInfo.inventoryPayload,
              pulled.wipPayload || postPullInfo.wipPayload,
            );
            if (localRelationalSync.warnings.length > 0) {
              const relWarn = localRelationalSync.warnings.slice(0, 3).join(' | ');
              localPgWarning = [localPgWarning, relWarn].filter(Boolean).join(' | ');
            }
          } finally {
            await tempLocalPrisma.$disconnect().catch(() => {});
          }
        }
      } catch (localErr) {
        localPgWarning = localErr instanceof Error ? localErr.message : String(localErr);
      }
    }

    const effectiveRelationalSync = activeRelationalSync || localRelationalSync;
    const hasRelationalSyncSucceeded = Boolean(
      (activeRelationalSync && !activeRelationalWarning) ||
      (localPgUpdated && !localPgWarning),
    );
    // Protect freshly-pulled snapshot from being overwritten by un-updated local relational "parts" rows if sync had warnings
    skipDbPartsMergeAfterPull = !activeIsCloud && !hasRelationalSyncSucceeded;

    const deactivatedNote = localDeactivatedCount > 0 ? `، ${localDeactivatedCount} قطعه حذف‌شده پاکسازی شد` : '';
    const relSyncNote = effectiveRelationalSync
      ? ` + به‌روزرسانی جداول رابطه‌ای (${effectiveRelationalSync.contractsSynced} قرارداد، ${effectiveRelationalSync.bomsSynced} BOM، ${effectiveRelationalSync.routingsSynced} مسیر، ${effectiveRelationalSync.operationsSynced} عملیات، ${effectiveRelationalSync.manufacturingOrdersSynced} دستور کار)`
      : '';
    const combinedPullWarning = [activeRelationalWarning, localPgWarning].filter(Boolean).join(' | ') || undefined;
    const summary = `به‌روزرسانی محلی (Pull #${resolvedManifest.revision}) از «${resolvedManifest.deviceLabel}» با موفقیت انجام شد (${postPullInfo.counts.parts} قطعه، ${postPullInfo.counts.manufacturingOrders} دستور تولید${relSyncNote}${localPgUpdated ? ` + ذخیره در PostgreSQL محلی${deactivatedNote}` : ''}).`;
    recordCloudSyncCompleted(resolvedManifest, postPullInfo.hash, summary);
    setCloudManifestCache(cfg.cloudDbUrl, resolvedManifest, pullLatencyMs);

    const checkResult = await evaluateCloudSyncStatus(false, { skipPgRefresh: true });
    res.json({
      success: true,
      message: summary,
      manifest: resolvedManifest,
      localPgUpdated,
      localRelationalSynced,
      localDeactivatedCount,
      localPgWarning: combinedPullWarning,
      relationalSync: effectiveRelationalSync,
      counts: postPullInfo.counts,
      checkResult,
      status: await checkDatabaseConnection(false),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در به‌روزرسانی دیتابیس محلی از آنلاین (Pull)',
    });
  }
});

apiRouter.post('/db/sync', async (_req: Request, res: Response) => {
  try {
    skipDbPartsMergeAfterPull = false;
    lastLocalPartMutationMs = Date.now();
    await persistInventoryAppState();
    await persistProductionWipState();
    const status = await checkDatabaseConnection(false);

    if (!isDatabaseUrlConfigured()) {
      const summary = `همگام‌سازی کامل روی دیسک پایدار انجام شد (${partsStore.length} قطعه، ${physicalCoilsStore.length} کلاف، ${manufacturingOrdersStore.length} دستور کار). PostgreSQL در این لحظه متصل نیست.`;
      recordDualDbSyncResult(summary);
      return res.json({
        success: true,
        target: 'HYBRID_DISK',
        postgresSynced: false,
        message: summary,
        counts: {
          parts: partsStore.length,
          contracts: contractsStore.length,
          coils: physicalCoilsStore.length,
          orders: customerOrdersStore.length,
          manufacturingOrders: manufacturingOrdersStore.length,
          inventoryDocs: inventoryDocsStore.length,
        },
        status: await checkDatabaseConnection(false),
      });
    }

    reconcileAllPartReferencesFromCatalog();
    const uRes = await syncUnitsToPostgres(unitsStore);
    const wRes = await syncWarehousesToPostgres(warehousesStore);
    const cuRes = await syncCustomersToPostgres(customersStore);
    const pRes = await syncPartsToPostgres(partsStore, undefined, { deactivateMissing: true });
    const cRes = await syncContractsToPostgres(contractsStore);
    const coilRes = await syncCoilsToPostgres(physicalCoilsStore);

    // Also sync full relational tables (operations, machines, dies, routings, BOMs, contracts, etc.)
    const currentLocalInfo = computeLocalSyncSnapshotInfo();
    let relationalSync: RelationalSyncSummary | null = null;
    try {
      relationalSync = await syncSnapshotBundleToRelationalPostgres(
        getPrismaClient(),
        currentLocalInfo.inventoryPayload,
        currentLocalInfo.wipPayload,
      );
    } catch (relErr) {
      console.warn('[KPIMS Sync] Relational bundle sync warning:', relErr);
    }

    await persistInventoryAppState();
    await persistProductionWipState();

    // Update Cloud sync manifest if active DB is CLOUD so Git checker recognizes it immediately
    const localInfo = computeLocalSyncSnapshotInfo();
    const cfg = readDualDbStoredConfig();
    if (status.dualLinks?.resolvedTarget === 'CLOUD' && isValidPostgresUrlSyntax(cfg.cloudDbUrl)) {
      const manifest: CloudSyncManifest = {
        schemaVersion: 1,
        revision: Math.max(cfg.lastSyncedCloudRevision || 0, cfg.lastLocalRevision || 0) + 1,
        contentHash: localInfo.hash,
        updatedAt: new Date().toISOString(),
        deviceLabel: cfg.deviceLabel || getDefaultDeviceLabel(),
        counts: localInfo.counts,
      };
      try {
        await getPrismaClient().inventoryAppStateSnapshot.upsert({
          where: { id: CLOUD_SYNC_MANIFEST_ID },
          create: { id: CLOUD_SYNC_MANIFEST_ID, payload: manifest as any },
          update: { payload: manifest as any },
        });
        recordCloudSyncCompleted(manifest, localInfo.hash, `همگام‌سازی مستقیم با Cloud DB (#${manifest.revision})`);
      } catch {
        // non-fatal
      }
    }

    const relSummaryNote = relationalSync
      ? `، ${relationalSync.bomsSynced} BOM، ${relationalSync.routingsSynced} مسیر تولید، ${relationalSync.operationsSynced} عملیات و ${relationalSync.manufacturingOrdersSynced} دستور کار`
      : '';
    const summary = `همگام‌سازی کامل با PostgreSQL (${status.dualLinks?.resolvedTarget || 'PG'}): ${pRes.syncedCount} قطعه، ${Math.max(cRes.syncedCount, relationalSync?.contractsSynced || 0)} قرارداد، ${coilRes.syncedCount} کلاف${relSummaryNote} و Snapshot تولید/انبار ثبت شد.`;
    recordDualDbSyncResult(summary);

    res.json({
      success: true,
      target: status.dualLinks?.resolvedTarget || 'POSTGRESQL',
      postgresSynced: true,
      message: summary,
      relationalSync,
      counts: {
        units: uRes.syncedCount,
        warehouses: wRes.syncedCount,
        customers: cuRes.syncedCount,
        parts: pRes.syncedCount,
        contracts: Math.max(cRes.syncedCount, relationalSync?.contractsSynced || 0),
        coils: coilRes.syncedCount,
        boms: relationalSync?.bomsSynced || 0,
        routings: relationalSync?.routingsSynced || 0,
        operations: relationalSync?.operationsSynced || 0,
        orders: customerOrdersStore.length,
        manufacturingOrders: manufacturingOrdersStore.length,
      },
      status: await checkDatabaseConnection(false),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در همگام‌سازی داده‌ها',
    });
  }
});

/**
 * 14. Production Planning Endpoints
 */
apiRouter.get('/planning', (_req: Request, res: Response) => {
  res.json({ success: true, count: plansStore.length, data: plansStore });
});

apiRouter.post('/planning', async (req: Request, res: Response) => {
  const parseResult = CreateProductionPlanSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({
      success: false,
      error: 'خطای اعتبارسنجی برنامه تولید (Zod Validation)',
      details: parseResult.error.issues.map((e: any) => e.message).join(' | '),
    });
  }

  const payload = parseResult.data;
  const part = partsStore.find(p => p.id === payload.partId);
  if (!part) {
    return res.status(400).json({ success: false, error: 'قطعه مشخص شده یافت نشد.' });
  }

  const newPlan: ProductionPlan = {
    id: `PLN-${Date.now()}`,
    planNumber: `PLN-${Date.now().toString().slice(-6)}`,
    title: payload.title,
    partId: part.id,
    partCode: part.code,
    partName: part.name,
    plannedQty: payload.plannedQty,
    producedQty: 0,
    startDate: payload.startDate,
    endDate: payload.endDate,
    priority: payload.priority as 1 | 2 | 3,
    status: 'CONFIRMED',
    notes: payload.notes,
    isDemo: false,
    createdAt: new Date().toISOString(),
  };

  plansStore.unshift(newPlan);
  await persistInventoryAppState();
  res.status(201).json({ success: true, message: 'برنامه تولید جدید با موفقیت ثبت گردید.', data: newPlan });
});

/**
 * 15. SAPCO Raw Material Coils & Quota Endpoints
 */
apiRouter.get('/sapco/coils', async (_req: Request, res: Response) => {
  try {
    const unified: SapcoCoilReceipt[] = [];
    const seenKeys = new Set<string>();
    const norm = (v?: string | null) => String(v || '').trim().toUpperCase();

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const [rows, receiptLines] = await Promise.all([
        prisma.physicalCoil.findMany({
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
            material: { select: { grade: true } },
            warehouse: { select: { id: true, code: true, name: true } },
            warehouseLocation: { select: { code: true } },
            contractAllocations: {
              include: { contract: { select: { id: true, contractNumber: true } } },
              orderBy: { createdAt: 'asc' },
            },
          },
          orderBy: { receiptDate: 'desc' },
        }),
        prisma.inventoryDocumentLine
          .findMany({
            where: {
              physicalCoilId: { not: null },
              document: { documentType: 'RECEIPT' },
            },
            select: {
              physicalCoilId: true,
              document: { select: { documentNumber: true } },
            },
          })
          .catch(() => []),
      ]);

      const receiptDocByCoilId = new Map<string, string>();
      for (const rl of receiptLines as any[]) {
        if (rl.physicalCoilId && rl.document?.documentNumber) {
          receiptDocByCoilId.set(String(rl.physicalCoilId), String(rl.document.documentNumber));
        }
      }

      for (const row of rows as any[]) {
        const appPart = partsStore.find(p => p.id === row.partId || p.code === row.part?.partNumber);
        const origKg = Number(row.originalWeightKg || 0);
        const remKg = Math.max(0, Number(row.remainingWeightKg || 0));
        const consumedKg = Math.max(0, Number((origKg - remKg).toFixed(3)));
        const coilSerial = String(row.coilPackNumber || row.coilId || row.id);
        const mappedStatus: SapcoCoilReceipt['status'] =
          remKg <= 0.01
            ? 'DEPLETED'
            : consumedKg > 0.01 || row.physicalStatus === 'IN_SLITTING' || row.physicalStatus === 'ISSUED_TO_PRESS'
              ? 'IN_CUTTING'
              : 'IN_STOCK';

        unified.push({
          id: String(row.id),
          receiptNumber: receiptDocByCoilId.get(String(row.id)) || String(row.coilId || coilSerial),
          coilNumber: coilSerial,
          partId: appPart?.id || String(row.partId || ''),
          partCode: row.part?.partNumber || appPart?.code || '',
          partName: row.part?.name || appPart?.name || '',
          materialGrade: row.material?.grade || appPart?.materialGrade || 'DC01A',
          thicknessMm: Number(row.thicknessMm || appPart?.thicknessMm || 0),
          widthMm: Number(row.widthMm || 0),
          receivedWeightKg: origKg,
          consumedWeightKg: consumedKg,
          heatNumber: row.heatNumber || '',
          receiptDate: row.receiptDate ? row.receiptDate.toISOString() : new Date().toISOString(),
          status: mappedStatus,
          isDemo: false,
        });

        seenKeys.add(norm(row.id));
        seenKeys.add(norm(row.coilId));
        seenKeys.add(norm(row.coilPackNumber));
      }
    } else {
      for (const pc of physicalCoilsStore) {
        const origKg = Number(pc.originalWeightKg || 0);
        const remKg = Math.max(0, Number(pc.remainingWeightKg || 0));
        const consumedKg = Math.max(0, Number((origKg - remKg).toFixed(3)));
        const coilSerial = String(pc.coilPackNumber || pc.coilId || pc.id);
        unified.push({
          id: pc.id,
          receiptNumber: pc.coilId || coilSerial,
          coilNumber: coilSerial,
          partId: pc.partId || '',
          partCode: pc.partCode || '',
          partName: pc.partName || '',
          materialGrade: pc.materialGrade || 'DC01A',
          thicknessMm: Number(pc.thicknessMm || 0),
          widthMm: Number(pc.widthMm || 0),
          receivedWeightKg: origKg,
          consumedWeightKg: consumedKg,
          heatNumber: pc.heatNumber || '',
          receiptDate: pc.receiptDate || new Date().toISOString(),
          status: remKg <= 0.01 ? 'DEPLETED' : consumedKg > 0.01 ? 'IN_CUTTING' : 'IN_STOCK',
          isDemo: false,
        });
        seenKeys.add(norm(pc.id));
        seenKeys.add(norm(pc.coilId));
        seenKeys.add(norm(pc.coilPackNumber));
      }
    }

    // Merge any standalone legacy coilsStore entries not yet represented in physical_coils
    for (const legacy of coilsStore) {
      if (seenKeys.has(norm(legacy.id)) || seenKeys.has(norm(legacy.coilNumber))) continue;
      unified.push(legacy);
    }

    res.json({ success: true, count: unified.length, data: unified });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'خطا در خواندن کلاف‌های انبار و ساپکو',
    });
  }
});

apiRouter.post('/sapco/coils', async (req: Request, res: Response) => {
  const parseResult = CreateSapcoReceiptSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({
      success: false,
      error: 'خطای اعتبارسنجی رسید کلاف ساپکو',
      details: parseResult.error.issues.map((e: any) => e.message).join(' | '),
    });
  }

  const payload = parseResult.data;
  const part = partsStore.find(p => p.id === payload.partId);
  if (!part) {
    return res.status(400).json({ success: false, error: 'ماده اولیه مرتبط یافت نشد.' });
  }

  const newCoil: SapcoCoilReceipt = {
    id: `COIL-${Date.now()}`,
    receiptNumber: payload.receiptNumber,
    coilNumber: payload.coilNumber,
    partId: part.id,
    partCode: part.code,
    partName: part.name,
    materialGrade: payload.materialGrade,
    thicknessMm: payload.thicknessMm,
    widthMm: payload.widthMm,
    receivedWeightKg: payload.receivedWeightKg,
    consumedWeightKg: 0,
    heatNumber: payload.heatNumber,
    receiptDate: new Date().toISOString(),
    status: 'IN_STOCK',
    isDemo: false,
  };

  coilsStore.unshift(newCoil);

  // Automatically register a corresponding goods receipt transaction for the raw material store
  const receiptTx: InventoryTransaction = {
    id: `TX-${Date.now()}`,
    voucherNumber: generateVoucherNumber('RECEIPT'),
    voucherType: 'RECEIPT',
    partId: part.id,
    partCode: part.code,
    partName: part.name,
    stageId: 'STAGE_RAW_STORE',
    stageName: 'انبار مواد اولیه ساپکو',
    quantity: payload.receivedWeightKg,
    unit: 'KG',
    quantityKg: payload.receivedWeightKg,
    referenceDoc: `رسید کویل ${payload.coilNumber} - شماره رسید ${payload.receiptNumber}`,
    operatorName: 'انباردار مواد اولیه',
    shift: 'MORNING',
    status: 'CONFIRMED',
    notes: `ورق گرید ${payload.materialGrade} با شماره ذوب ${payload.heatNumber || '—'}`,
    createdByUid: 'USR-ADMIN',
    createdByName: 'مدیر انبار',
    isDemo: false,
    createdAt: new Date().toISOString(),
  };

  transactionsStore.unshift(receiptTx);
  await persistInventoryAppState();
  invalidateAllApiReadCache();

  res.status(201).json({
    success: true,
    message: `کلاف ساپکو به شماره سریال ${newCoil.coilNumber} با وزن ${newCoil.receivedWeightKg} کیلوگرم با موفقیت ثبت شد و به موجودی انبار مواد افزوده گردید.`,
    data: newCoil,
  });
});

// =========================================================================
// 16. ADVANCED INVENTORY MANAGEMENT MODULE ENDPOINTS
// =========================================================================

/**
 * 16.1. Inventory Dashboard Metrics
 */
apiRouter.get('/inventory/dashboard-metrics', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const [{ metrics }, { contracts }] = await Promise.all([
        queryDetailedStockBalancesFromDb(prisma, partsStore),
        queryContractsAndSapcoAccountFromDb(prisma),
      ]);
      metrics.activeContractsCount = contracts.filter(c => c.status === 'ACTIVE').length;
      return res.json({
        success: true,
        source: 'POSTGRESQL_STOCK_BALANCES',
        data: metrics,
        contracts,
        warehouses: WAREHOUSES_LIST,
      });
    }

    const { metrics } = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);
    metrics.activeContractsCount = contractsStore.filter(c => c.status === 'ACTIVE').length;

    res.json({
      success: true,
      data: metrics,
      contracts: contractsStore,
      warehouses: WAREHOUSES_LIST,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه شاخص‌های داشبورد انبار',
    });
  }
});

/**
 * 16.2. Warehouses List & Locations
 */
apiRouter.get('/inventory/warehouses', (_req: Request, res: Response) => {
  res.json({ success: true, data: WAREHOUSES_LIST });
});

/**
 * 16.3. Inventory Documents List & Search
 */
apiRouter.get('/inventory/documents', async (req: Request, res: Response) => {
  try {
    const { type, postingStatus, warehouseId, search, offset, limit } = req.query;

    let result: InventoryDocument[] = isDatabaseUrlConfigured()
      ? await queryInventoryDocumentsFromDb(getPrismaClient(), mapDbDocumentToInventoryDocument)
      : [...inventoryDocsStore];

    if (type && typeof type === 'string' && type !== 'ALL') {
      result = result.filter(d => d.documentType === type);
    }
    if (postingStatus && typeof postingStatus === 'string' && postingStatus !== 'ALL') {
      result = result.filter(d => d.postingStatus === postingStatus);
    }
    if (warehouseId && typeof warehouseId === 'string' && warehouseId !== 'ALL') {
      result = result.filter(d => d.warehouseId === warehouseId || d.targetWarehouseId === warehouseId);
    }
    if (search && typeof search === 'string' && search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(
        d =>
          d.documentNumber.toLowerCase().includes(q) ||
          (d.referenceNumber && d.referenceNumber.toLowerCase().includes(q)) ||
          (d.adjustmentReason && d.adjustmentReason.toLowerCase().includes(q)) ||
          d.warehouseName.toLowerCase().includes(q) ||
          d.lines.some(l => l.partName.toLowerCase().includes(q) || l.partCode.toLowerCase().includes(q) || (l.lotNumber && l.lotNumber.toLowerCase().includes(q)))
      );
    }

    // Sort descending by date
    result.sort((a, b) => new Date(b.documentDate).getTime() - new Date(a.documentDate).getTime());

    const total = result.length;
    const start = offset ? parseInt(offset as string, 10) : 0;
    const count = limit ? parseInt(limit as string, 10) : 100;
    const paged = result.slice(start, start + count).map(doc => {
      const mType =
        doc.movementType ||
        resolveSapMovementType(doc.documentType, {
          totalQuantity: doc.totalQuantity,
          qmTarget: doc.qmStatusTarget,
        });
      return {
        ...doc,
        movementType: mType,
        movementLabel: doc.movementLabel || SAP_MOVEMENT_CATALOG[mType]?.labelFa,
      };
    });

    res.json({
      success: true,
      total,
      data: paged,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست اسناد انبار',
    });
  }
});

/**
 * 16.4. Single Document Details
 */
apiRouter.get('/inventory/documents/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const doc = isDatabaseUrlConfigured()
      ? await querySingleInventoryDocumentFromDb(getPrismaClient(), id, mapDbDocumentToInventoryDocument)
      : inventoryDocsStore.find(d => d.id === id || d.documentNumber === id);
    if (!doc) {
      return res.status(404).json({ success: false, error: 'سند انبار یافت نشد.' });
    }
    res.json({ success: true, data: doc });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت جزئیات سند انبار',
    });
  }
});

/**
 * Synchronize posted inventory documents with physical coils, SAPCO coils ledger,
 * and open Customer Order fulfillment progress (both on auto-post and draft->post).
 */
function applyPostedDocumentSideEffects(doc: InventoryDocument): void {
  const now = doc.postedAt || doc.documentDate || new Date().toISOString();
  if (doc.documentType === 'RECEIPT_RAW_MATERIAL' || doc.documentType === 'OPENING_BALANCE') {
    for (const line of doc.lines) {
      const partObj = partsStore.find(p => p.id === line.partId || p.code === line.partCode);
      // Only track physical sheet-metal coils/rolls in PhysicalCoil register;
      // fasteners (nuts, bolts, washers) and rubber parts remain ledger-tracked without fake coil rows.
      if (!isSheetMetalCoilLine(partObj, line)) continue;

      const coilCode = line.coilId || line.lotNumber || `COIL-${doc.documentNumber}-${line.lineNumber}`;
      const packNumber = line.coilPackNumber || line.lotNumber || doc.referenceNumber || coilCode;
      const existingCoil = physicalCoilsStore.find(
        c =>
          (line.physicalCoilId && c.id === line.physicalCoilId) ||
          c.coilId === coilCode ||
          c.coilPackNumber === packNumber ||
          (line.lotNumber && (c.coilId === line.lotNumber || c.coilPackNumber === line.lotNumber))
      );
      const weightKg = Number(line.quantityKg || line.quantity || 0);

      if (existingCoil) {
        existingCoil.remainingWeightKg = Number((existingCoil.remainingWeightKg + weightKg).toFixed(3));
        existingCoil.originalWeightKg = Math.max(
          existingCoil.originalWeightKg,
          existingCoil.remainingWeightKg
        );
        existingCoil.physicalStatus =
          existingCoil.remainingWeightKg >= existingCoil.originalWeightKg - 0.01
            ? 'AVAILABLE'
            : 'PARTIALLY_ISSUED';
        existingCoil.updatedAt = now;
      } else {
        const contractObj = contractsStore.find(
          c => c.id === line.contractId || c.contractNumber === line.contractNumber
        );
        const allocations =
          line.contractAllocations && line.contractAllocations.length > 0
            ? line.contractAllocations.map((a, idx) => ({
                id: `ALLOC-${Date.now()}-${line.lineNumber}-${idx}`,
                coilId: coilCode,
                contractId: a.contractId,
                contractNumber: a.contractNumber || a.contractId,
                allocatedWeightKg: Number(a.allocatedWeightKg),
              }))
            : line.contractId || line.contractNumber
              ? [
                  {
                    id: `ALLOC-${Date.now()}-${line.lineNumber}`,
                    coilId: coilCode,
                    contractId: line.contractId || line.contractNumber || '',
                    contractNumber: line.contractNumber || contractObj?.contractNumber || '',
                    allocatedWeightKg: weightKg,
                  },
                ]
              : [];

        physicalCoilsStore.unshift({
          id: line.physicalCoilId || `COIL-DOC-${Date.now()}-${line.lineNumber}`,
          coilId: coilCode,
          coilPackNumber: packNumber,
          partId: line.partId,
          partCode: line.partCode,
          partName: line.partName,
          materialGrade: line.materialGrade || partObj?.materialGrade || 'DC01A',
          heatNumber: line.heatNumber || `HT-${Math.floor(1000 + Math.random() * 9000)}`,
          thicknessMm: line.thicknessMm || partObj?.thicknessMm || 2.0,
          widthMm: line.widthMm || 1140,
          originalWeightKg: weightKg,
          remainingWeightKg: weightKg,
          warehouseId: doc.warehouseId || 'WH-RAW',
          warehouseName: doc.warehouseName || 'انبار مرکزی رول و ورق ساپکو',
          warehouseLocationCode: line.locationCode || 'LOC-RAW-A1',
          ownership: line.ownership || doc.ownership || 'SAPCO_SUPPLIER_OWNED',
          qualityStatus: line.qualityStatus || 'AVAILABLE',
          physicalStatus: 'AVAILABLE',
          supplierName: line.supplierName || contractObj?.customerName || 'ساپکو',
          receiptDate: doc.documentDate || now,
          allocations: allocations as any,
        });
      }

      const sapcoCoil = coilsStore.find(
        c => c.coilNumber === coilCode || c.coilNumber === packNumber || (line.heatNumber && c.heatNumber === line.heatNumber)
      );
      if (sapcoCoil) {
        sapcoCoil.receivedWeightKg = Number((sapcoCoil.receivedWeightKg + weightKg).toFixed(2));
        sapcoCoil.status = 'IN_STOCK';
      }
    }
  } else if (doc.documentType === 'ISSUE_RAW_MATERIAL') {
    for (const line of doc.lines) {
      if (!line.lotNumber && !line.coilId && !line.physicalCoilId) continue;
      const issuedKg = Number(line.quantityKg || line.quantity || 0);
      const existingCoil = physicalCoilsStore.find(
        c =>
          (line.physicalCoilId && c.id === line.physicalCoilId) ||
          (line.coilId && c.coilId === line.coilId) ||
          (line.lotNumber && (c.coilId === line.lotNumber || c.coilPackNumber === line.lotNumber))
      );
      if (existingCoil) {
        existingCoil.remainingWeightKg = Math.max(0, Number((existingCoil.remainingWeightKg - issuedKg).toFixed(6)));
        existingCoil.physicalStatus =
          existingCoil.remainingWeightKg <= 0.000001 ? 'CONSUMED' : 'PARTIALLY_ISSUED';
        existingCoil.updatedAt = now;
      }
      const sapcoCoil = coilsStore.find(
        c =>
          (line.coilId && c.coilNumber === line.coilId) ||
          (line.lotNumber && c.coilNumber === line.lotNumber) ||
          (line.heatNumber && c.heatNumber === line.heatNumber)
      );
      if (sapcoCoil) {
        sapcoCoil.consumedWeightKg = Number((sapcoCoil.consumedWeightKg + issuedKg).toFixed(2));
        sapcoCoil.status = sapcoCoil.consumedWeightKg >= sapcoCoil.receivedWeightKg - 0.01 ? 'DEPLETED' : 'IN_CUTTING';
      }
    }
  } else if (doc.documentType === 'TRANSFER') {
    const targetWh = warehousesStore.find(w => w.id === doc.targetWarehouseId);
    for (const line of doc.lines) {
      const existingCoil = findPhysicalCoilForLine(line);
      if (existingCoil && doc.targetWarehouseId) {
        existingCoil.warehouseId = doc.targetWarehouseId;
        existingCoil.warehouseName = targetWh?.name || doc.targetWarehouseName || existingCoil.warehouseName;
        if (line.targetLocationCode) {
          existingCoil.warehouseLocationCode = line.targetLocationCode;
        }
        existingCoil.updatedAt = now;
      }
    }
  } else if (doc.documentType === 'ADJUSTMENT') {
    for (const line of doc.lines) {
      const existingCoil = findPhysicalCoilForLine(line);
      if (existingCoil) {
        const deltaKg = Number(line.quantityKg || line.quantity || 0);
        existingCoil.remainingWeightKg = Math.max(0, Number((existingCoil.remainingWeightKg + deltaKg).toFixed(3)));
        if (existingCoil.remainingWeightKg > existingCoil.originalWeightKg) {
          existingCoil.originalWeightKg = existingCoil.remainingWeightKg;
        }
        existingCoil.physicalStatus =
          existingCoil.remainingWeightKg <= 0.001
            ? 'CONSUMED'
            : existingCoil.remainingWeightKg >= existingCoil.originalWeightKg - 0.01
              ? 'AVAILABLE'
              : 'PARTIALLY_ISSUED';
        existingCoil.updatedAt = now;
      }
    }
  } else if (doc.documentType === 'DELIVERY_CUSTOMER' || doc.documentType === 'SHIPMENT_CUSTOMER') {
    for (const line of doc.lines) {
      let remainingToAllocate = Number(line.quantity || 0);
      if (remainingToAllocate <= 0) continue;

      const candidateOrders = customerOrdersStore.filter(
        ord =>
          ord.status !== 'CANCELLED' &&
          ord.status !== 'TERMINATED' &&
          (!doc.referenceNumber ||
            ord.orderNumber === doc.referenceNumber ||
            ord.id === doc.referenceNumber ||
            ord.contractNumber === doc.contractNumber)
      );

      for (const ord of candidateOrders) {
        if (remainingToAllocate <= 0) break;
        for (const oLine of ord.lines) {
          if (remainingToAllocate <= 0) break;
          if (oLine.partId !== line.partId && oLine.partCode !== line.partCode) continue;
          if (oLine.remainingQuantity <= 0) continue;

          const deliverQty = Math.min(oLine.remainingQuantity, remainingToAllocate);
          oLine.deliveredQuantity = Number((oLine.deliveredQuantity + deliverQty).toFixed(3));
          oLine.remainingQuantity = Math.max(0, Number((oLine.orderedQuantity - oLine.deliveredQuantity).toFixed(3)));
          remainingToAllocate = Number((remainingToAllocate - deliverQty).toFixed(3));
        }

        const allFulfilled = ord.lines.every(l => l.remainingQuantity <= 0.001);
        const anyDelivered = ord.lines.some(l => l.deliveredQuantity > 0);
        if (allFulfilled) ord.status = 'FULFILLED';
        else if (anyDelivered) ord.status = 'PARTIALLY_FULFILLED';
      }
    }
  }
}

function findPhysicalCoilForLine(line: InventoryDocumentLine, fallbackLotCode?: string): PhysicalCoil | undefined {
  const partObj = partsStore.find(p => p.id === line.partId || p.code === line.partCode);
  if (partObj && partObj.category !== 'RAW_MATERIAL') {
    return undefined;
  }
  return physicalCoilsStore.find(
    c =>
      (line.physicalCoilId && c.id === line.physicalCoilId) ||
      (line.coilId && (c.coilId === line.coilId || c.id === line.coilId)) ||
      (line.lotNumber && (c.coilId === line.lotNumber || c.coilPackNumber === line.lotNumber)) ||
      (fallbackLotCode && (c.coilId === fallbackLotCode || c.coilPackNumber === fallbackLotCode))
  );
}

function reverseDocumentSideEffects(targetDoc: InventoryDocument): void {
  if (targetDoc.documentType === 'ISSUE_RAW_MATERIAL') {
    for (const line of targetDoc.lines) {
      const restoredKg = Number(line.quantityKg || line.quantity || 0);
      const coil = findPhysicalCoilForLine(line);
      if (coil) {
        coil.remainingWeightKg = Number((coil.remainingWeightKg + restoredKg).toFixed(3));
        coil.physicalStatus =
          coil.remainingWeightKg >= coil.originalWeightKg - 0.01 ? 'AVAILABLE' : 'PARTIALLY_ISSUED';
      }
      if (line.lotNumber || line.heatNumber) {
        const sapcoCoil = coilsStore.find(
          c =>
            (line.lotNumber && c.coilNumber === line.lotNumber) ||
            (line.heatNumber && c.heatNumber === line.heatNumber)
        );
        if (sapcoCoil) {
          sapcoCoil.consumedWeightKg = Number((sapcoCoil.consumedWeightKg - restoredKg).toFixed(2));
          sapcoCoil.status = sapcoCoil.consumedWeightKg > 0 ? 'IN_CUTTING' : 'IN_STOCK';
        }
      }
    }
  } else if (targetDoc.documentType === 'RECEIPT_RAW_MATERIAL' || targetDoc.documentType === 'OPENING_BALANCE') {
    for (const line of targetDoc.lines) {
      const lotCode = line.lotNumber || `COIL-${targetDoc.documentNumber}-${line.lineNumber}`;
      const deductedKg = Number(line.quantityKg || line.quantity || 0);
      const coil = findPhysicalCoilForLine(line, lotCode);
      if (coil) {
        coil.remainingWeightKg = Number((coil.remainingWeightKg - deductedKg).toFixed(3));
        coil.physicalStatus = coil.remainingWeightKg <= 0.01 ? 'CONSUMED' : 'PARTIALLY_ISSUED';
      }
      const sapcoCoil = coilsStore.find(c => c.coilNumber === lotCode);
      if (sapcoCoil) {
        sapcoCoil.receivedWeightKg = Number((sapcoCoil.receivedWeightKg - deductedKg).toFixed(2));
      }
    }
  } else if (targetDoc.documentType === 'TRANSFER') {
    for (const line of targetDoc.lines) {
      const coil = findPhysicalCoilForLine(line);
      if (coil) {
        coil.warehouseId = targetDoc.warehouseId;
        coil.warehouseName = targetDoc.warehouseName || coil.warehouseName;
        if (line.locationCode) {
          coil.warehouseLocationCode = line.locationCode;
        }
      }
    }
  } else if (targetDoc.documentType === 'STOCK_STATUS_TRANSFER') {
    for (const line of targetDoc.lines) {
      const coil = findPhysicalCoilForLine(line);
      if (coil) {
        const restoredQuality: StockQualityStatus =
          line.sourceQualityStatus ||
          (targetDoc.movementType === '321' ? 'QUARANTINE' : 'AVAILABLE');
        coil.qualityStatus = restoredQuality;
        coil.physicalStatus =
          restoredQuality === 'AVAILABLE'
            ? coil.remainingWeightKg <= 0.01
              ? 'CONSUMED'
              : coil.remainingWeightKg >= coil.originalWeightKg - 0.01
                ? 'AVAILABLE'
                : 'PARTIALLY_ISSUED'
            : 'BLOCKED';
      }
    }
  } else if (targetDoc.documentType === 'DELIVERY_CUSTOMER' || targetDoc.documentType === 'SHIPMENT_CUSTOMER') {
    for (const line of targetDoc.lines) {
      let qtyToRestore = Number(line.quantity || 0);
      if (qtyToRestore <= 0) continue;

      const candidateOrders = customerOrdersStore.filter(
        ord =>
          ord.status !== 'CANCELLED' &&
          (!targetDoc.referenceNumber ||
            ord.orderNumber === targetDoc.referenceNumber ||
            ord.id === targetDoc.referenceNumber ||
            ord.contractNumber === targetDoc.contractNumber)
      );

      for (const ord of candidateOrders) {
        if (qtyToRestore <= 0) break;
        for (const oLine of ord.lines) {
          if (qtyToRestore <= 0) break;
          if (oLine.partId !== line.partId && oLine.partCode !== line.partCode) continue;
          if (oLine.deliveredQuantity <= 0) continue;

          const revQty = Math.min(oLine.deliveredQuantity, qtyToRestore);
          oLine.deliveredQuantity = Number((oLine.deliveredQuantity - revQty).toFixed(3));
          oLine.remainingQuantity = Number((oLine.orderedQuantity - oLine.deliveredQuantity).toFixed(3));
          qtyToRestore = Number((qtyToRestore - revQty).toFixed(3));
        }

        const anyDelivered = ord.lines.some(l => l.deliveredQuantity > 0);
        ord.status = anyDelivered ? 'PARTIALLY_FULFILLED' : 'OPEN';
      }
    }
  }
}

function mapDbDocumentToInventoryDocument(
  dbDoc: any,
  auditPostedDoc?: Partial<InventoryDocument> | null
): InventoryDocument {
  const semantics = inferDbDocumentSemantics(dbDoc, auditPostedDoc);
  const txMoByLineId = new Map<string, string>();
  let docMoIdFromTx: string | undefined;
  if (Array.isArray(dbDoc.transactions)) {
    for (const trx of dbDoc.transactions) {
      if (trx?.manufacturingOrderId) {
        if (!docMoIdFromTx) docMoIdFromTx = String(trx.manufacturingOrderId);
        if (trx.documentLineId) {
          txMoByLineId.set(String(trx.documentLineId), String(trx.manufacturingOrderId));
        }
      }
    }
  }

  const auditLinesByLineNumber = new Map<number, Partial<InventoryDocumentLine>>();
  if (Array.isArray(auditPostedDoc?.lines)) {
    for (const al of auditPostedDoc.lines) {
      if (al && typeof al.lineNumber === 'number') {
        auditLinesByLineNumber.set(al.lineNumber, al);
      }
    }
  }

  const mappedLines: InventoryDocumentLine[] = (dbDoc.lines || []).map((l: any, idx: number) => {
    const lineNum = l.lineNumber || idx + 1;
    const auditLine = auditLinesByLineNumber.get(lineNum);
    return {
      id: l.id,
      documentId: dbDoc.id,
      lineNumber: lineNum,
      partId: l.partId,
      partCode: l.part?.partNumber || l.partId,
      partName: l.part?.name || l.part?.partNumber || l.partId,
      materialLotId: l.materialLotId || undefined,
      physicalCoilId: l.physicalCoilId || undefined,
      coilId: l.physicalCoil?.coilId || undefined,
      coilPackNumber: l.physicalCoil?.coilPackNumber || undefined,
      lotNumber: l.materialLot?.lotNumber || l.physicalCoil?.coilPackNumber || undefined,
      heatNumber: l.materialLot?.heatNumber || l.physicalCoil?.heatNumber || undefined,
      ownership: (l.ownership || 'COMPANY_OWNED') as StockOwnership,
      contractId: l.contractId || undefined,
      contractNumber: l.contractNumber || undefined,
      locationCode: l.location?.code || undefined,
      targetLocationCode: l.targetLocation?.code || undefined,
      quantity: Number(l.quantity || 0),
      unit: l.unit?.code || 'PCS',
      quantityKg: Number(l.weightKg || 0),
      qualityStatus: (l.qualityStatus || 'AVAILABLE') as StockQualityStatus,
      sourceQualityStatus: semantics.sourceQualityStatus,
      targetQualityStatus: semantics.targetQualityStatus,
      movementType: semantics.movementType,
      qmStatusTarget: semantics.qmStatusTarget,
      unitCost: l.unitCost !== null && l.unitCost !== undefined ? Number(l.unitCost) : undefined,
      manufacturingOrderId: txMoByLineId.get(String(l.id)) || auditLine?.manufacturingOrderId || undefined,
      notes: l.notes || undefined,
    };
  });
  const totalQuantity = mappedLines.reduce((s, l) => s + Number(l.quantity || 0), 0);
  const totalWeightKg = mappedLines.reduce((s, l) => s + Number(l.quantityKg || 0), 0);
  const resolvedRefType =
    auditPostedDoc?.referenceType ||
    (dbDoc.referenceType ? String(dbDoc.referenceType) : undefined);
  const resolvedReversalDocNum =
    auditPostedDoc?.reversalOfDocNumber || auditPostedDoc?.reversalOfDocumentNumber || undefined;

  return {
    id: dbDoc.id,
    documentNumber: dbDoc.documentNumber,
    documentType: semantics.documentType,
    movementType: semantics.movementType,
    qmStatusTarget: semantics.qmStatusTarget,
    idempotencyKey: dbDoc.idempotencyKey || undefined,
    reversalOfDocumentId: dbDoc.reversalOfId || auditPostedDoc?.reversalOfDocumentId || undefined,
    reversalOfDocNumber: resolvedReversalDocNum,
    reversalOfDocumentNumber: resolvedReversalDocNum,
    reversalDisposition: auditPostedDoc?.reversalDisposition || undefined,
    documentDate: (dbDoc.documentDate instanceof Date ? dbDoc.documentDate : new Date()).toISOString(),
    documentStatus: dbDoc.documentStatus || 'DRAFT',
    postingStatus: dbDoc.postingStatus || 'UNPOSTED',
    warehouseId: dbDoc.warehouse?.code || dbDoc.warehouseId,
    warehouseName: dbDoc.warehouse?.name || dbDoc.warehouseId,
    targetWarehouseId: dbDoc.targetWarehouse?.code || dbDoc.targetWarehouseId || undefined,
    targetWarehouseName: dbDoc.targetWarehouse?.name || undefined,
    ownership: (mappedLines[0]?.ownership || 'COMPANY_OWNED') as StockOwnership,
    contractId: mappedLines[0]?.contractId,
    contractNumber: mappedLines[0]?.contractNumber,
    referenceType: resolvedRefType,
    referenceNumber: dbDoc.referenceNumber || undefined,
    manufacturingOrderId: docMoIdFromTx || auditPostedDoc?.manufacturingOrderId || undefined,
    adjustmentReason: auditPostedDoc?.adjustmentReason || undefined,
    auditNote: dbDoc.notes || undefined,
    lines: mappedLines,
    totalQuantity: Math.round(totalQuantity * 1000) / 1000,
    totalWeightKg: Math.round(totalWeightKg * 1000) / 1000,
    createdByUid: dbDoc.createdByUserId || 'USR-SYSTEM',
    createdByName: 'کاربر سیستم',
    postedAt: dbDoc.postedAt ? new Date(dbDoc.postedAt).toISOString() : undefined,
    createdAt: (dbDoc.createdAt instanceof Date ? dbDoc.createdAt : new Date()).toISOString(),
    updatedAt: (dbDoc.updatedAt instanceof Date ? dbDoc.updatedAt : new Date()).toISOString(),
  };
}

/**
 * 16.5. Create Inventory Document (Draft or Auto-post)
 */
apiRouter.post('/inventory/documents', async (req: Request, res: Response) => {
  try {
    const payload = req.body;
    const autoPost = payload.autoPost === true;
    const idempotencyKey =
      String(req.header('idempotency-key') || payload.idempotencyKey || '').trim() || undefined;

    if (!payload.documentType || !payload.warehouseId) {
      return res.status(400).json({ success: false, error: 'نوع سند و انبار مبدا الزامی هستند.' });
    }

    if (!payload.lines || payload.lines.length === 0) {
      return res.status(400).json({ success: false, error: 'حداقل یک ردیف کالا در سند الزامی است.' });
    }

    const warehouse = warehousesStore.find(w => w.id === payload.warehouseId);
    const targetWarehouse = payload.targetWarehouseId ? warehousesStore.find(w => w.id === payload.targetWarehouseId) : undefined;

    // Generate Document Number if not supplied, and enforce uniqueness (SAP MM MIGO duplicate guard)
    const prefixMap: Record<string, string> = {
      OPENING_BALANCE: 'OB',
      RECEIPT_RAW_MATERIAL: 'REC-MAT',
      RECEIPT_FINISHED_GOODS: 'REC-FIN',
      ISSUE_RAW_MATERIAL: 'ISS-MAT',
      ISSUE_FINISHED_GOODS: 'OUT-FIN',
      DELIVERY_CUSTOMER: 'SHP-CUS',
      SHIPMENT_CUSTOMER: 'SHP-OEM',
      TRANSFER: 'TRF',
      STOCK_STATUS_TRANSFER: 'QM-TRF',
      ADJUSTMENT: 'ADJ',
      REVERSAL: 'REV',
      RETURN: 'RET',
      SCRAP: 'SCRP',
    };
    if (!Object.prototype.hasOwnProperty.call(prefixMap, String(payload.documentType))) {
      return res.status(400).json({
        success: false,
        error: `نوع سند انبار نامعتبر است: «${String(payload.documentType)}».`,
      });
    }
    const prefix = prefixMap[payload.documentType];
    const rand = Math.floor(1000 + Math.random() * 9000);
    const dateStr = new Date().toISOString().slice(2, 10).replace(/-/g, '');
    const isServerGeneratedDocNumber = !payload.documentNumber || !String(payload.documentNumber).trim();
    const docNumber = isServerGeneratedDocNumber
      ? `${prefix}-1403-${dateStr}-${rand}`
      : String(payload.documentNumber).trim();

    // When autoPost and an idempotencyKey is supplied, let the idempotency layer
    // distinguish safe replay from payload mismatch; otherwise enforce duplicate number guard here.
    if (!(autoPost && idempotencyKey)) {
      const duplicateDoc = inventoryDocsStore.find(
        d => d.documentNumber === docNumber && d.documentStatus !== 'CANCELLED'
      );
      if (duplicateDoc) {
        return res.status(409).json({
          success: false,
          error: `شماره سند «${docNumber}» تکراری است و قبلاً در سیستم ثبت شده است.`,
        });
      }
    }

    const now = new Date().toISOString();
    let totalQty = 0;
    let totalWeightKg = 0;

    const lines: InventoryDocumentLine[] = payload.lines.map((l: any, idx: number) => {
      const part = partsStore.find(p => p.id === l.partId || p.code === l.partCode);
      const qty = Number(l.quantity) || 0;
      const weightPerUnit = part?.weightPerUnitKg || 1;
      const weightKg =
        l.quantityKg !== undefined && l.quantityKg !== null && Number.isFinite(Number(l.quantityKg))
          ? Number(l.quantityKg)
          : part?.unit === 'KG' || l.unit === 'KG'
            ? qty
            : Number((qty * weightPerUnit).toFixed(3));

      totalQty += qty;
      totalWeightKg += weightKg;

      return {
        id: `LINE-${Date.now()}-${idx}`,
        documentId: `DOC-${docNumber}`,
        lineNumber: idx + 1,
        partId: part ? part.id : l.partId,
        partCode: part ? part.code : l.partCode || 'CODE',
        partName: part ? part.name : l.partName || 'قطعه',
        materialLotId: l.materialLotId,
        physicalCoilId: l.physicalCoilId,
        coilId: l.coilId ? String(l.coilId).trim() : undefined,
        coilPackNumber: l.coilPackNumber ? String(l.coilPackNumber).trim() : undefined,
        lotNumber: l.lotNumber ? String(l.lotNumber).trim() : undefined,
        heatNumber: l.heatNumber ? String(l.heatNumber).trim() : undefined,
        materialGrade: l.materialGrade,
        thicknessMm: l.thicknessMm !== undefined ? Number(l.thicknessMm) : undefined,
        widthMm: l.widthMm !== undefined ? Number(l.widthMm) : undefined,
        supplierName: l.supplierName,
        contractAllocations: Array.isArray(l.contractAllocations)
          ? l.contractAllocations
              .filter((a: any) => a && a.contractId && Number(a.allocatedWeightKg) > 0)
              .map((a: any) => ({
                contractId: String(a.contractId),
                contractNumber: a.contractNumber ? String(a.contractNumber) : undefined,
                allocatedWeightKg: Number(a.allocatedWeightKg),
              }))
          : undefined,
        ownership: l.ownership || payload.ownership || 'COMPANY_OWNED',
        contractId: l.contractId || payload.contractId,
        contractNumber: l.contractNumber || payload.contractNumber,
        locationCode: l.locationCode || undefined,
        targetLocationCode: l.targetLocationCode,
        quantity: qty,
        unit: part ? part.unit : l.unit || 'PCS',
        quantityKg: weightKg,
        qualityStatus: l.qualityStatus || 'AVAILABLE',
        sourceQualityStatus: l.sourceQualityStatus,
        targetQualityStatus: l.targetQualityStatus,
        purchaseRequisitionLineId: l.purchaseRequisitionLineId
          ? String(l.purchaseRequisitionLineId).trim()
          : undefined,
        prNumber: l.prNumber ? String(l.prNumber).trim() : undefined,
        prLineNumber:
          l.prLineNumber !== undefined && l.prLineNumber !== null && l.prLineNumber !== ''
            ? Number(l.prLineNumber)
            : undefined,
        allowPrOverReceipt: l.allowPrOverReceipt === true,
        returnOfDocumentLineId: l.returnOfDocumentLineId
          ? String(l.returnOfDocumentLineId).trim()
          : undefined,
        returnOfReceiptLinkId: l.returnOfReceiptLinkId
          ? String(l.returnOfReceiptLinkId).trim()
          : undefined,
        unitCost: l.unitCost ? Number(l.unitCost) : undefined,
        notes: l.notes,
      };
    });

    if (
      [
        'OPENING_BALANCE',
        'RECEIPT_RAW_MATERIAL',
        'RECEIPT_FINISHED_GOODS',
        'ISSUE_RAW_MATERIAL',
        'ISSUE_FINISHED_GOODS',
        'DELIVERY_CUSTOMER',
        'SHIPMENT_CUSTOMER',
        'TRANSFER',
        'STOCK_STATUS_TRANSFER',
        'RETURN',
        'SCRAP',
      ].includes(payload.documentType)
    ) {
      const invalidLine = lines.find(l => !Number.isFinite(l.quantity) || l.quantity <= 0);
      if (invalidLine) {
        return res.status(400).json({
          success: false,
          error: `خطای اعتبارسنجی مقداری: مقدار ردیف «${invalidLine.lineNumber}» قطعه «${invalidLine.partCode}» باید بزرگتر از صفر باشد.`,
        });
      }
    }

    if (payload.documentType === 'TRANSFER') {
      if (!payload.targetWarehouseId) {
        return res.status(400).json({
          success: false,
          error: 'برای ثبت سند انتقال بین‌انباری، انتخاب انبار مقصد الزامی است.',
        });
      }
      if (
        payload.warehouseId === payload.targetWarehouseId &&
        lines.every(l => !l.targetLocationCode || l.targetLocationCode === l.locationCode)
      ) {
        return res.status(400).json({
          success: false,
          error: 'انبار و موقعیت مبدأ و مقصد انتقال نمی‌توانند یکسان باشند.',
        });
      }
    }

    const resolvedMovementType = resolveSapMovementType(payload.documentType, {
      explicitMovementType: payload.movementType,
      totalQuantity: totalQty,
      qmTarget: payload.qmStatusTarget,
    });

    const newDoc: InventoryDocument = {
      id: `DOC-${Date.now()}`,
      documentNumber: docNumber,
      documentType: payload.documentType,
      movementType: resolvedMovementType,
      movementLabel: SAP_MOVEMENT_CATALOG[resolvedMovementType]?.labelFa,
      qmStatusTarget: payload.qmStatusTarget,
      idempotencyKey,
      documentDate: payload.documentDate || now,
      documentStatus: 'DRAFT',
      postingStatus: 'UNPOSTED',
      warehouseId: payload.warehouseId,
      warehouseName: warehouse ? warehouse.name : payload.warehouseName || payload.warehouseId,
      targetWarehouseId: payload.targetWarehouseId,
      targetWarehouseName: targetWarehouse ? targetWarehouse.name : payload.targetWarehouseName,
      ownership: payload.ownership || 'COMPANY_OWNED',
      contractId: payload.contractId,
      contractNumber: payload.contractNumber,
      referenceType: payload.referenceType,
      referenceNumber: payload.referenceNumber,
      allowPrOverReceipt: payload.allowPrOverReceipt === true,
      adjustmentReason: payload.adjustmentReason,
      auditNote: payload.auditNote,
      lines,
      totalQuantity: Math.round(totalQty * 1000) / 1000,
      totalWeightKg: Math.round(totalWeightKg * 1000) / 1000,
      createdByUid: payload.user?.uid || payload.createdByUid || 'USR-OP-01',
      createdByName: payload.user?.displayName || payload.createdByName || 'کاربر سیستم',
      createdAt: now,
      updatedAt: now,
    };

    if (autoPost) {
      const user = {
        uid: payload.user?.uid || payload.createdByUid || 'USR-OP-01',
        displayName: payload.user?.displayName || payload.createdByName || 'کاربر سیستم',
      };

      if (isDatabaseUrlConfigured()) {
        const dbResult = await postDocumentInDbTransaction(newDoc, user, {
          idempotencyKey,
          excludeDocumentNumberFromFingerprint: isServerGeneratedDocNumber,
        });
        if (!dbResult.success) {
          return res.status(dbResult.statusCode || 409).json({
            success: false,
            error: dbResult.error || 'ثبت قطعی در PostgreSQL ناموفق بود.',
            code: dbResult.errorCode,
          });
        }

        if (dbResult.idempotentReplay) {
          const replayedDoc = dbResult.postedDocument || newDoc;
          const committedDocNum = dbResult.dbDocumentNumber || replayedDoc.documentNumber;
          return res.status(200).json({
            success: true,
            idempotentReplay: true,
            message: `درخواست تکراری برای سند «${committedDocNum}» به صورت ایمن بازپخش شد (بدون ثبت مجدد).`,
            data: replayedDoc,
          });
        }

        if (dbResult.dbDocumentId) {
          newDoc.id = dbResult.dbDocumentId;
        }
        if (dbResult.dbDocumentNumber) {
          newDoc.documentNumber = dbResult.dbDocumentNumber;
        }
        inventoryDocsStore.unshift(newDoc);
        auditLogsStore.unshift({
          id: `AUD-${Date.now()}`,
          action: 'DOCUMENT_POST',
          entityName: 'InventoryDocument',
          entityId: newDoc.id,
          user,
          details: `ثبت قطعی سند ${newDoc.documentNumber} (${newDoc.documentType}) در PostgreSQL`,
          timestamp: now,
        });

        applyPostedDocumentSideEffects(newDoc);
        if (newDoc.documentType === 'ISSUE_RAW_MATERIAL' || newDoc.referenceNumber) {
          await syncWipReadCacheFromPostgres().catch(err => {
            console.warn('WIP cache sync warning after document post:', err?.message || err);
          });
        }
        await persistInventoryAppState().catch(err => {
          console.warn('Inventory app-state snapshot warning after committed ledger post:', err?.message || err);
        });

        return res.status(201).json({
          success: true,
          message: `سند شماره «${newDoc.documentNumber}» با موفقیت صادر و ثبت قطعی گردید.`,
          data: newDoc,
        });
      }

      const fallbackIdem = resolveFallbackDocumentIdempotency(idempotencyKey, newDoc, {
        includeDocumentNumber: !isServerGeneratedDocNumber,
      });
      if (fallbackIdem.matched) {
        if (fallbackIdem.conflict) {
          return res.status(409).json({
            success: false,
            error: fallbackIdem.error,
            code: 'IDEMPOTENCY_KEY_CONFLICT',
          });
        }
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          message: `درخواست تکراری برای سند «${fallbackIdem.document.documentNumber}» به صورت ایمن بازپخش شد (بدون ثبت مجدد).`,
          data: fallbackIdem.document,
        });
      }

      if (
        !isServerGeneratedDocNumber &&
        inventoryDocsStore.some(
          d => d.documentNumber === docNumber && d.documentStatus !== 'CANCELLED'
        )
      ) {
        return res.status(409).json({
          success: false,
          error: `شماره سند «${docNumber}» تکراری است و قبلاً در سیستم ثبت شده است.`,
        });
      }

      const previousReservations = JSON.parse(JSON.stringify(reservationsStore)) as InventoryReservation[];
      const postResult = atomicPostDocument(
        newDoc,
        inventoryDocsStore,
        reservationsStore,
        partsStore,
        user,
        serverQcHoldStore
      );

      if (!postResult.success) {
        reservationsStore.splice(0, reservationsStore.length, ...previousReservations);
        return res.status(400).json({ success: false, error: postResult.error });
      }

      inventoryDocsStore.unshift(newDoc);
      recordFallbackDocumentIdempotency(idempotencyKey, fallbackIdem.fingerprint, newDoc);
      if (postResult.auditRecord) {
        auditLogsStore.unshift(postResult.auditRecord);
      }

      applyPostedDocumentSideEffects(newDoc);

      await persistInventoryAppState();

      return res.status(201).json({
        success: true,
        idempotentReplay: false,
        message: `سند شماره «${newDoc.documentNumber}» با موفقیت صادر و ثبت قطعی گردید.`,
        data: newDoc,
      });
    }

    if (isDatabaseUrlConfigured()) {
      const draftUser = {
        uid: payload.user?.uid || payload.createdByUid || 'USR-OP-01',
        displayName: payload.user?.displayName || payload.createdByName || 'کاربر سیستم',
      };
      const dbDraftResult = await saveDraftDocumentInDbTransaction(newDoc, draftUser, {
        idempotencyKey,
        excludeDocumentNumberFromFingerprint: isServerGeneratedDocNumber,
      });
      if (!dbDraftResult.success) {
        return res.status(dbDraftResult.statusCode || 409).json({
          success: false,
          error: dbDraftResult.error || 'ذخیره پیش‌نویس در PostgreSQL ناموفق بود.',
          code: dbDraftResult.errorCode,
        });
      }
      if (dbDraftResult.idempotentReplay) {
        const replayedDraft = dbDraftResult.postedDocument || newDoc;
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          message: `درخواست تکراری پیش‌نویس سند «${dbDraftResult.dbDocumentNumber || replayedDraft.documentNumber}» به صورت ایمن بازپخش شد.`,
          data: replayedDraft,
        });
      }
      if (dbDraftResult.dbDocumentId) {
        newDoc.id = dbDraftResult.dbDocumentId;
      }
      if (dbDraftResult.dbDocumentNumber) {
        newDoc.documentNumber = dbDraftResult.dbDocumentNumber;
      }
    }

    inventoryDocsStore.unshift(newDoc);
    await persistInventoryAppState().catch(err => {
      console.warn('Inventory app-state snapshot warning after draft save:', err?.message || err);
    });
    res.status(201).json({
      success: true,
      message: `پیش‌نویس سند شماره «${newDoc.documentNumber}» ثبت شد. توجه: پیش‌نویس تا زمان ثبت قطعی در کاردکس اثر ندارد.`,
      data: newDoc,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت سند انبار',
    });
  }
});

/**
 * 16.6. Atomic Post Document
 */
apiRouter.post('/inventory/documents/:id/post', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { user } = req.body || {};
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;

    const postUser = {
      uid: user?.uid || 'USR-ADMIN',
      displayName: user?.displayName || 'مدیر انبار',
    };

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const dbDoc = await prisma.inventoryDocument.findFirst({
        where: { OR: [{ id }, { documentNumber: id }] },
        include: {
          warehouse: true,
          targetWarehouse: true,
          lines: {
            orderBy: { lineNumber: 'asc' },
            include: {
              part: true,
              unit: true,
              location: true,
              targetLocation: true,
              materialLot: true,
              physicalCoil: true,
            },
          },
          transactions: true,
        },
      });

      const memIndex = inventoryDocsStore.findIndex(
        d => d.id === id || d.documentNumber === id || (d as any).sourceDraftId === id
      );
      const memDoc = memIndex >= 0 ? inventoryDocsStore[memIndex] : null;

      const resolved = await resolveDbDocumentPostIdempotency(prisma, {
        id,
        idempotencyKey,
        memDoc,
        dbDoc,
        mapDbDocFn: mapDbDocumentToInventoryDocument,
        postUser,
      });

      if (resolved.status === 'NOT_FOUND') {
        return res.status(404).json({ success: false, error: 'سند انبار یافت نشد.' });
      }
      if (resolved.status === 'CONFLICT') {
        return res.status(resolved.statusCode || 409).json({
          success: false,
          error: resolved.error,
          code: resolved.errorCode,
        });
      }
      if (resolved.status === 'REPLAY') {
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          message: `درخواست تکراری ثبت قطعی سند «${resolved.dbDocumentNumber || resolved.postedDocument.documentNumber}» به صورت ایمن بازپخش شد.`,
          data: resolved.postedDocument,
        });
      }

      const { docToPost, sourceDraftId, excludeDocumentNumberFromFingerprint } = resolved;
      const dbResult = await postDocumentInDbTransaction(docToPost, postUser, {
        idempotencyKey,
        sourceDraftId,
        excludeDocumentNumberFromFingerprint,
      });
      if (!dbResult.success) {
        return res.status(dbResult.statusCode || 409).json({
          success: false,
          error: dbResult.error || 'ثبت سند در PostgreSQL انجام نشد؛ وضعیت سند تغییر نکرد.',
          code: dbResult.errorCode,
        });
      }

      if (dbResult.idempotentReplay) {
        const replayed = dbResult.postedDocument || docToPost;
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          message: `درخواست تکراری ثبت قطعی سند «${dbResult.dbDocumentNumber || replayed.documentNumber}» به صورت ایمن بازپخش شد.`,
          data: replayed,
        });
      }

      if (sourceDraftId) {
        (docToPost as any).sourceDraftId = sourceDraftId;
      }
      if (memIndex >= 0) {
        inventoryDocsStore[memIndex] = docToPost;
      } else {
        inventoryDocsStore.unshift(docToPost);
      }

      applyPostedDocumentSideEffects(docToPost);
      if (docToPost.documentType === 'ISSUE_RAW_MATERIAL' || docToPost.referenceNumber) {
        await syncWipReadCacheFromPostgres().catch(err => {
          console.warn('WIP cache sync warning after draft post:', err?.message || err);
        });
      }
      auditLogsStore.unshift({
        id: `AUD-${Date.now()}`,
        action: 'DOCUMENT_POST',
        entityName: 'InventoryDocument',
        entityId: dbResult.dbDocumentId || docToPost.id,
        user: postUser,
        details: `ثبت قطعی سند ${docToPost.documentNumber} در PostgreSQL`,
        timestamp: new Date().toISOString(),
      });
      await persistInventoryAppState().catch(err => {
        console.warn('Inventory app-state snapshot warning after committed ledger post:', err?.message || err);
      });

      return res.json({
        success: true,
        message: `سند شماره «${docToPost.documentNumber}» با موفقیت در کاردکس و موجودی رسمی ثبت قطعی گردید.`,
        data: docToPost,
      });
    }

    const docIndex = inventoryDocsStore.findIndex(d => d.id === id || d.documentNumber === id);
    if (docIndex === -1) {
      return res.status(404).json({ success: false, error: 'سند انبار یافت نشد.' });
    }

    const doc = inventoryDocsStore[docIndex];
    const postResult = atomicPostDocument(
      doc,
      inventoryDocsStore,
      reservationsStore,
      partsStore,
      postUser,
      serverQcHoldStore
    );

    if (!postResult.success) {
      return res.status(400).json({ success: false, error: postResult.error });
    }

    applyPostedDocumentSideEffects(doc);

    if (postResult.auditRecord) {
      auditLogsStore.unshift(postResult.auditRecord);
    }
    await persistInventoryAppState().catch(err => {
      console.warn('Inventory app-state snapshot warning after committed ledger post:', err?.message || err);
    });

    return res.json({
      success: true,
      message: `سند شماره «${doc.documentNumber}» با موفقیت در کاردکس و موجودی رسمی ثبت قطعی گردید.`,
      data: doc,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت قطعی سند',
    });
  }
});

/**
 * 16.7. Reversal Document (Document Correction)
 */
apiRouter.post('/inventory/documents/:id/reverse', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'WAREHOUSE_KEEPER', 'PRODUCTION_MANAGER'], 'ابطال سند قطعی انبار')) {
      return;
    }
    const { id } = req.params;
    const { reason, user, reversedByUid, reversedByName, reversalDisposition: rawDisposition } = req.body || {};
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;

    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ success: false, error: 'ذکر دلیل ابطال و اصلاح سند الزامی است.' });
    }

    const ALLOWED_DISPOSITIONS: ReadonlySet<ReversalPhysicalDisposition> = new Set([
      'PENDING_RERECEIPT',
      'REJECTED_OR_SCRAP',
      'PHYSICAL_REVERSAL',
    ]);
    let reversalDisposition: ReversalPhysicalDisposition = 'PHYSICAL_REVERSAL';
    if (rawDisposition !== undefined && rawDisposition !== null && String(rawDisposition).trim() !== '') {
      const normalizedDisp = String(rawDisposition).trim().toUpperCase() as ReversalPhysicalDisposition;
      if (!ALLOWED_DISPOSITIONS.has(normalizedDisp)) {
        return res.status(400).json({
          success: false,
          error: `وضعیت فیزیکی ابطال نامعتبر است؛ مقادیر مجاز: PENDING_RERECEIPT، REJECTED_OR_SCRAP، PHYSICAL_REVERSAL.`,
        });
      }
      reversalDisposition = normalizedDisp;
    }

    const trimmedReason = String(reason).trim();
    const revUser = {
      uid: user?.uid || reversedByUid || 'USR-ADMIN',
      displayName: user?.displayName || reversedByName || 'مدیر سیستم',
    };

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const dbTargetDoc = await prisma.inventoryDocument.findFirst({
        where: { OR: [{ id }, { documentNumber: id }] },
        include: {
          warehouse: true,
          targetWarehouse: true,
          lines: {
            orderBy: { lineNumber: 'asc' },
            include: {
              part: true,
              unit: true,
              location: true,
              targetLocation: true,
              materialLot: true,
              physicalCoil: true,
            },
          },
          transactions: true,
        },
      });

      if (!dbTargetDoc) {
        return res.status(404).json({ success: false, error: 'سند انبار جهت ابطال در PostgreSQL یافت نشد.' });
      }

      const targetAudit =
        typeof (prisma as any).auditLog?.findFirst === 'function'
          ? await prisma.auditLog.findFirst({
              where: {
                entityName: 'InventoryDocument',
                entityId: dbTargetDoc.id,
                action: 'DOCUMENT_POST',
              },
              orderBy: { timestamp: 'desc' },
            })
          : null;
      const auditPostedDoc = (targetAudit?.newValues as any)?.postedDocument as
        | InventoryDocument
        | undefined;
      const mappedTargetDoc = mapDbDocumentToInventoryDocument(dbTargetDoc, auditPostedDoc);
      const nowIso = new Date().toISOString();
      const reversalReqDoc: InventoryDocument = {
        id: `REV-${dbTargetDoc.id}`,
        documentNumber: `REV-${dbTargetDoc.documentNumber}`,
        documentType: 'REVERSAL',
        idempotencyKey,
        documentDate: nowIso,
        documentStatus: 'DRAFT',
        postingStatus: 'UNPOSTED',
        warehouseId: dbTargetDoc.warehouse?.code || dbTargetDoc.warehouseId,
        warehouseName: dbTargetDoc.warehouse?.name || dbTargetDoc.warehouseId,
        targetWarehouseId: dbTargetDoc.targetWarehouse?.code || dbTargetDoc.targetWarehouseId || undefined,
        targetWarehouseName: dbTargetDoc.targetWarehouse?.name || undefined,
        ownership: mappedTargetDoc.ownership,
        contractId: mappedTargetDoc.contractId,
        contractNumber: mappedTargetDoc.contractNumber,
        referenceType: 'DOCUMENT_REVERSAL',
        referenceNumber: dbTargetDoc.documentNumber,
        reversalOfDocumentId: dbTargetDoc.id,
        reversalOfDocumentNumber: dbTargetDoc.documentNumber,
        reversalOfDocNumber: dbTargetDoc.documentNumber,
        reversalDisposition,
        adjustmentReason: trimmedReason,
        auditNote: `ابطال و اصلاح سند ${dbTargetDoc.documentNumber} — دلیل: ${trimmedReason}`,
        lines: mappedTargetDoc.lines.map(l => ({
          ...l,
          quantity: -Math.abs(l.quantity),
          quantityKg: -Math.abs(l.quantityKg),
        })),
        totalQuantity: -Math.abs(mappedTargetDoc.totalQuantity),
        totalWeightKg: -Math.abs(mappedTargetDoc.totalWeightKg),
        createdByUid: revUser.uid,
        createdByName: revUser.displayName,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      // Execute reversal authoritatively in PostgreSQL FIRST so retries with idempotencyKey
      // return 200 idempotent replay BEFORE checking whether the source document is already REVERSED.
      const dbResult = await postDocumentInDbTransaction(reversalReqDoc, revUser, {
        idempotencyKey,
      });
      if (!dbResult.success) {
        return res.status(dbResult.statusCode || 409).json({
          success: false,
          error: dbResult.error || 'ثبت سند اصلاحی در PostgreSQL ناموفق بود؛ وضعیت سند به حالت قبل بازگردانده شد.',
          code: dbResult.errorCode,
        });
      }

      const memIndex = inventoryDocsStore.findIndex(
        d => d.id === dbTargetDoc.id || d.documentNumber === dbTargetDoc.documentNumber
      );

      if (dbResult.idempotentReplay) {
        const replayedRev = dbResult.postedDocument || reversalReqDoc;
        const targetOut = memIndex >= 0 ? inventoryDocsStore[memIndex] : { ...mappedTargetDoc, postingStatus: 'REVERSED' as const };
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          message: `درخواست تکراری ابطال سند «${dbTargetDoc.documentNumber}» به صورت ایمن بازپخش شد.`,
          reversedDoc: targetOut,
          reversalDoc: replayedRev,
        });
      }

      if (dbResult.dbDocumentId) {
        reversalReqDoc.id = dbResult.dbDocumentId;
      }
      if (dbResult.dbDocumentNumber) {
        reversalReqDoc.documentNumber = dbResult.dbDocumentNumber;
      }

      mappedTargetDoc.postingStatus = 'REVERSED';
      mappedTargetDoc.updatedAt = nowIso;
      if (memIndex >= 0) {
        inventoryDocsStore[memIndex].postingStatus = 'REVERSED';
        inventoryDocsStore[memIndex].updatedAt = nowIso;
        reverseDocumentSideEffects(inventoryDocsStore[memIndex]);
      } else {
        reverseDocumentSideEffects(mappedTargetDoc);
      }

      inventoryDocsStore.unshift(reversalReqDoc);
      auditLogsStore.unshift({
        id: `AUD-${Date.now()}`,
        action: 'DOCUMENT_REVERSE',
        entityName: 'InventoryDocument',
        entityId: reversalReqDoc.id,
        user: revUser,
        details: `ابطال سند ${dbTargetDoc.documentNumber} با سند معکوس ${reversalReqDoc.documentNumber} در PostgreSQL`,
        timestamp: nowIso,
      });
      await persistInventoryAppState().catch(err => {
        console.warn('Inventory app-state snapshot warning after committed ledger reversal:', err?.message || err);
      });

      return res.json({
        success: true,
        message: `سند «${dbTargetDoc.documentNumber}» ابطال شد و سند جبرانی «${reversalReqDoc.documentNumber}» با موفقیت صادر گردید.`,
        reversedDoc: memIndex >= 0 ? inventoryDocsStore[memIndex] : mappedTargetDoc,
        reversalDoc: reversalReqDoc,
      });
    }

    const docIndex = inventoryDocsStore.findIndex(d => d.id === id || d.documentNumber === id);
    if (docIndex === -1) {
      return res.status(404).json({ success: false, error: 'سند انبار جهت ابطال یافت نشد.' });
    }

    const targetDoc = inventoryDocsStore[docIndex];
    const { balances } = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);
    const reversalResult = createReversalDocument(targetDoc, trimmedReason, revUser, balances, {
      reversalDisposition,
    });
    if (!reversalResult.success || !reversalResult.reversalDocument) {
      return res.status(400).json({ success: false, error: reversalResult.error });
    }

    // Reconcile physical coil weights & customer orders when reversing
    reverseDocumentSideEffects(targetDoc);

    inventoryDocsStore.unshift(reversalResult.reversalDocument);
    if (reversalResult.auditRecord) {
      auditLogsStore.unshift(reversalResult.auditRecord);
    }
    await persistInventoryAppState();

    res.json({
      success: true,
      message: `سند «${targetDoc.documentNumber}» ابطال شد و سند جبرانی «${reversalResult.reversalDocument.documentNumber}» با موفقیت صادر گردید.`,
      reversedDoc: targetDoc,
      reversalDoc: reversalResult.reversalDocument,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در صدور سند اصلاحی و ابطال',
    });
  }
});

/**
 * 16.7b. 30-Day Historical Stock Level Trends for Selected Parts (D3 Inventory Dashboard Chart)
 */
apiRouter.get('/inventory/stock-trends', async (req: Request, res: Response) => {
  try {
    const rawDays = Number(req.query.days ?? 30);
    const days = Number.isFinite(rawDays) ? Math.min(Math.max(Math.round(rawDays), 7), 90) : 30;
    const rawPartIds = typeof req.query.partIds === 'string' ? req.query.partIds : '';
    const requestedPartIds = Array.from(
      new Set(
        rawPartIds
          .split(',')
          .map(s => s.trim())
          .filter(Boolean),
      ),
    ).slice(0, 8);
    const warehouseFilter = typeof req.query.warehouseId === 'string' ? req.query.warehouseId.trim() : '';

    const today = new Date();
    const dateKeys: string[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
      dateKeys.push(d.toISOString().slice(0, 10));
    }
    const windowStart = new Date(`${dateKeys[0]}T00:00:00.000Z`);

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const targetParts = requestedPartIds.length > 0
        ? await prisma.part.findMany({
            where: {
              OR: [
                { id: { in: requestedPartIds } },
                { partNumber: { in: requestedPartIds } },
              ],
            },
            include: { unit: { select: { code: true } } },
            take: 8,
          })
        : await prisma.part.findMany({
            where: { active: true },
            include: { unit: { select: { code: true } } },
            orderBy: [{ minSafetyStock: 'desc' }, { updatedAt: 'desc' }],
            take: 4,
          });

      const partIds = targetParts.map((p: any) => p.id);
      if (partIds.length === 0) {
        return res.json({ success: true, source: 'postgresql', days, dateKeys, series: [] });
      }

      const [balances, transactions] = await Promise.all([
        prisma.stockBalance.findMany({
          where: {
            partId: { in: partIds },
            ...(warehouseFilter && warehouseFilter !== 'ALL' ? { warehouseId: warehouseFilter } : {}),
          },
          select: {
            partId: true,
            quantityOnHand: true,
            quantityAvailable: true,
            weightKgOnHand: true,
          },
        }),
        prisma.inventoryTransaction.findMany({
          where: {
            partId: { in: partIds },
            postingStatus: 'POSTED',
            transactionDate: { gte: windowStart },
            ...(warehouseFilter && warehouseFilter !== 'ALL' ? { warehouseId: warehouseFilter } : {}),
          },
          select: {
            partId: true,
            transactionDate: true,
            quantitySigned: true,
            quantity: true,
            transactionType: true,
          },
          orderBy: { transactionDate: 'asc' },
        }),
      ]);

      const series = targetParts.map((part: any) => {
        const partBalances = balances.filter((b: any) => b.partId === part.id);
        const currentStock = Math.round(
          partBalances.reduce((s: number, b: any) => s + Number(b.quantityOnHand || 0), 0) * 100,
        ) / 100;
        const currentAvailable = Math.round(
          partBalances.reduce((s: number, b: any) => s + Number(b.quantityAvailable || 0), 0) * 100,
        ) / 100;

        const dailyNet = new Map<string, number>();
        const dailyInbound = new Map<string, number>();
        const dailyOutbound = new Map<string, number>();

        for (const tx of transactions.filter((t: any) => t.partId === part.id)) {
          const dayKey = new Date(tx.transactionDate).toISOString().slice(0, 10);
          const signed = Number(tx.quantitySigned ?? 0);
          dailyNet.set(dayKey, (dailyNet.get(dayKey) || 0) + signed);
          if (signed >= 0) {
            dailyInbound.set(dayKey, (dailyInbound.get(dayKey) || 0) + signed);
          } else {
            dailyOutbound.set(dayKey, (dailyOutbound.get(dayKey) || 0) + Math.abs(signed));
          }
        }

        // Walk backward from today's live balance so the last point always equals live stock
        const pointsReversed: Array<{
          date: string;
          stockQty: number;
          inboundQty: number;
          outboundQty: number;
          netChange: number;
        }> = [];
        let runningBalance = currentStock;
        for (let idx = dateKeys.length - 1; idx >= 0; idx--) {
          const key = dateKeys[idx];
          const net = Math.round((dailyNet.get(key) || 0) * 100) / 100;
          const inQty = Math.round((dailyInbound.get(key) || 0) * 100) / 100;
          const outQty = Math.round((dailyOutbound.get(key) || 0) * 100) / 100;
          pointsReversed.push({
            date: key,
            stockQty: Math.max(0, Math.round(runningBalance * 100) / 100),
            inboundQty: inQty,
            outboundQty: outQty,
            netChange: net,
          });
          runningBalance = runningBalance - net;
        }
        const points = pointsReversed.reverse();
        const totalOutbound = points.reduce((s, pt) => s + pt.outboundQty, 0);
        const avgDailyConsumption = Math.round((totalOutbound / days) * 100) / 100;
        const safetyStock = Number(part.minSafetyStock || 0);
        const leadTimeDays = Math.max(1, Number(part.leadTimeDays || 1));
        const reorderPoint =
          safetyStock > 0
            ? safetyStock
            : avgDailyConsumption > 0
              ? Math.round(avgDailyConsumption * leadTimeDays * 100) / 100
              : 0;
        const estimatedDaysToReorder =
          avgDailyConsumption > 0
            ? Math.max(0, Math.round(((currentStock - reorderPoint) / avgDailyConsumption) * 10) / 10)
            : null;

        return {
          partId: part.id,
          partCode: part.partNumber,
          partName: part.name,
          unit: part.unit?.code || 'PCS',
          currentStock,
          currentAvailable,
          reorderPoint,
          safetyStock,
          avgDailyConsumption,
          estimatedDaysToReorder,
          belowReorderPoint: reorderPoint > 0 && currentStock <= reorderPoint,
          points,
        };
      });

      return res.json({
        success: true,
        source: 'postgresql',
        days,
        dateKeys,
        series,
      });
    }

    // In-memory fallback parity
    const ledger = calculateInventoryLedger(transactionsStore, partsStore);
    const candidateParts = requestedPartIds.length > 0
      ? partsStore.filter(p => requestedPartIds.includes(p.id) || requestedPartIds.includes(p.code))
      : partsStore.slice(0, 4);

    const series = candidateParts.map(part => {
      const partEntry = ledger.partStockMap[part.id] || ledger.partStockMap[part.code];
      const currentStock = Math.round(Number(partEntry?.totalQty || 0) * 100) / 100;
      const dailyNet = new Map<string, number>();
      const dailyInbound = new Map<string, number>();
      const dailyOutbound = new Map<string, number>();

      for (const doc of inventoryDocsStore) {
        if (doc.postingStatus !== 'POSTED') continue;
        const dayKey = String(doc.documentDate || doc.createdAt || '').slice(0, 10);
        if (!dayKey || dayKey < dateKeys[0]) continue;
        for (const line of doc.lines || []) {
          if (line.partId !== part.id && line.partCode !== part.code) continue;
          const qty = Number(line.quantity || 0);
          const isInbound =
            doc.documentType === 'RECEIPT_RAW_MATERIAL' ||
            doc.documentType === 'RECEIPT_FINISHED_GOODS' ||
            doc.documentType === 'RETURN' ||
            doc.documentType === 'OPENING_BALANCE' ||
            (doc.documentType === 'ADJUSTMENT' && qty >= 0);
          const isOutbound =
            doc.documentType === 'ISSUE_RAW_MATERIAL' ||
            doc.documentType === 'ISSUE_FINISHED_GOODS' ||
            doc.documentType === 'DELIVERY_CUSTOMER' ||
            doc.documentType === 'SHIPMENT_CUSTOMER' ||
            doc.documentType === 'SCRAP' ||
            (doc.documentType === 'ADJUSTMENT' && qty < 0);
          const signed = isInbound ? Math.abs(qty) : isOutbound ? -Math.abs(qty) : 0;
          if (signed === 0) continue;
          dailyNet.set(dayKey, (dailyNet.get(dayKey) || 0) + signed);
          if (signed > 0) dailyInbound.set(dayKey, (dailyInbound.get(dayKey) || 0) + signed);
          else dailyOutbound.set(dayKey, (dailyOutbound.get(dayKey) || 0) + Math.abs(signed));
        }
      }

      const pointsReversed: Array<{
        date: string;
        stockQty: number;
        inboundQty: number;
        outboundQty: number;
        netChange: number;
      }> = [];
      let runningBalance = currentStock;
      for (let idx = dateKeys.length - 1; idx >= 0; idx--) {
        const key = dateKeys[idx];
        const net = Math.round((dailyNet.get(key) || 0) * 100) / 100;
        pointsReversed.push({
          date: key,
          stockQty: Math.max(0, Math.round(runningBalance * 100) / 100),
          inboundQty: Math.round((dailyInbound.get(key) || 0) * 100) / 100,
          outboundQty: Math.round((dailyOutbound.get(key) || 0) * 100) / 100,
          netChange: net,
        });
        runningBalance = runningBalance - net;
      }
      const points = pointsReversed.reverse();
      const totalOutbound = points.reduce((s, pt) => s + pt.outboundQty, 0);
      const avgDailyConsumption = Math.round((totalOutbound / days) * 100) / 100;
      const reorderPoint = Number((part as any).reorderPoint || (part as any).minStockLevel || 0);
      const safetyStock = Number((part as any).safetyStock || 0);

      return {
        partId: part.id,
        partCode: part.code,
        partName: part.name,
        unit: part.unit || 'PCS',
        currentStock,
        currentAvailable: currentStock,
        reorderPoint,
        safetyStock,
        avgDailyConsumption,
        estimatedDaysToReorder:
          avgDailyConsumption > 0
            ? Math.max(0, Math.round(((currentStock - reorderPoint) / avgDailyConsumption) * 10) / 10)
            : null,
        belowReorderPoint: reorderPoint > 0 && currentStock <= reorderPoint,
        points,
      };
    });

    return res.json({
      success: true,
      source: 'IN_MEMORY_FALLBACK',
      days,
      dateKeys,
      series,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه روند موجودی ۳۰ روزه قطعات',
    });
  }
});

/**
 * 16.8. Stock Inquiry by Part, Material, Warehouse, Location, Ownership & Status
 */
apiRouter.get('/inventory/stock-inquiry', async (req: Request, res: Response) => {
  try {
    const {
      partId,
      materialGrade,
      thicknessMm,
      thickness,
      coilPackNumber,
      coilPack,
      lotNumber,
      warehouseId,
      locationCode,
      ownership,
      contractId,
      contractNumber,
      materialFamily,
      stockStatus,
      search,
    } = req.query;

    const { balances, qcHolds } = isDatabaseUrlConfigured()
      ? await queryDetailedStockBalancesFromDb(getPrismaClient(), partsStore)
      : {
          ...calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore),
          qcHolds: serverQcHoldStore,
        };

    let filtered = balances.map(b => ({
      ...b,
      materialFamily: classifyMaterialFamily({
        category: b.category,
        partCode: b.partCode,
        partName: b.partName,
        unit: b.unit,
        materialGrade: b.materialGrade,
        thicknessMm: b.thicknessMm,
      }),
    }));

    if (partId && typeof partId === 'string' && partId !== 'ALL') {
      filtered = filtered.filter(b => b.partId === partId || b.partCode === partId);
    }
    if (materialGrade && typeof materialGrade === 'string' && materialGrade !== 'ALL') {
      filtered = filtered.filter(b => b.materialGrade === materialGrade);
    }
    const rawThickness = typeof thicknessMm === 'string' ? thicknessMm : typeof thickness === 'string' ? thickness : undefined;
    if (rawThickness && rawThickness !== 'ALL') {
      const targetThick = Number(rawThickness);
      if (Number.isFinite(targetThick)) {
        filtered = filtered.filter(b => b.thicknessMm !== undefined && Math.abs(Number(b.thicknessMm) - targetThick) < 0.001);
      }
    }
    const rawPack =
      typeof coilPackNumber === 'string'
        ? coilPackNumber
        : typeof coilPack === 'string'
          ? coilPack
          : typeof lotNumber === 'string'
            ? lotNumber
            : undefined;
    if (rawPack && rawPack !== 'ALL' && rawPack.trim()) {
      const packQuery = rawPack.trim().toLowerCase();
      filtered = filtered.filter(b => b.lotNumber && b.lotNumber.toLowerCase().includes(packQuery));
    }
    if (warehouseId && typeof warehouseId === 'string' && warehouseId !== 'ALL') {
      filtered = filtered.filter(b => b.warehouseId === warehouseId);
    }
    if (locationCode && typeof locationCode === 'string' && locationCode !== 'ALL') {
      filtered = filtered.filter(b => b.locationCode === locationCode);
    }
    if (ownership && typeof ownership === 'string' && ownership !== 'ALL') {
      filtered = filtered.filter(b => b.ownership === ownership);
    }
    if (contractId && typeof contractId === 'string' && contractId !== 'ALL') {
      filtered = filtered.filter(b => b.contractId === contractId || b.contractNumber === contractId);
    }
    if (contractNumber && typeof contractNumber === 'string' && contractNumber !== 'ALL') {
      const cntQuery = contractNumber.trim().toLowerCase();
      filtered = filtered.filter(b => b.contractNumber && b.contractNumber.toLowerCase().includes(cntQuery));
    }
    if (materialFamily && typeof materialFamily === 'string' && materialFamily !== 'ALL') {
      const targetFam = materialFamily.toUpperCase();
      filtered = filtered.filter(b => b.materialFamily === targetFam);
    }
    if (stockStatus && typeof stockStatus === 'string' && stockStatus !== 'ALL') {
      const st = stockStatus.toUpperCase();
      if (st === 'AVAILABLE') {
        filtered = filtered.filter(b => b.availableQty > 0);
      } else if (st === 'RESERVED') {
        filtered = filtered.filter(b => b.reservedQty > 0);
      } else if (st === 'QUALITY_HOLD' || st === 'QI' || st === 'BLOCKED') {
        filtered = filtered.filter(b => (b.qualityInspectionQty || 0) + (b.blockedQty || 0) > 0);
      }
    }
    if (search && typeof search === 'string' && search.trim()) {
      const q = search.toLowerCase();
      filtered = filtered.filter(
        b =>
          b.partName.toLowerCase().includes(q) ||
          b.partCode.toLowerCase().includes(q) ||
          (b.lotNumber && b.lotNumber.toLowerCase().includes(q)) ||
          (b.heatNumber && b.heatNumber.toLowerCase().includes(q)) ||
          (b.contractNumber && b.contractNumber.toLowerCase().includes(q)) ||
          (b.materialGrade && b.materialGrade.toLowerCase().includes(q)) ||
          b.warehouseName.toLowerCase().includes(q)
      );
    }

    // Keep zero-stock catalog parts when searching, when explicitly asked, or by default unless onlyAvailable is true
    const isSearching = !!(search && typeof search === 'string' && search.trim()) || (partId && partId !== 'ALL');
    const filterOutZero = req.query.onlyAvailable === 'true' || req.query.onlyNonZero === 'true';

    if (filterOutZero && !isSearching) {
      filtered = filtered.filter(b => b.physicalQty > 0 || b.reservedQty > 0 || b.qualityBlockedQty > 0);
    }

    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    const byContractMap = new Map<
      string,
      {
        contractId?: string;
        contractNumber: string;
        ownership: StockOwnership;
        physicalKg: number;
        availableKg: number;
        reservedKg: number;
        qualityHoldKg: number;
        rowCount: number;
      }
    >();
    let totalPhysicalQty = 0;
    let totalUnrestrictedQty = 0;
    let totalAvailableQty = 0;
    let totalReservedQty = 0;
    let totalQualityHoldQty = 0;
    let totalPhysicalKg = 0;
    let totalUnrestrictedKg = 0;
    let totalAvailableKg = 0;
    let totalReservedKg = 0;
    let totalQualityInspectionKg = 0;
    let totalBlockedKg = 0;

    for (const b of filtered) {
      const qiQty = Number(b.qualityInspectionQty || 0);
      const blkQty = Number(b.blockedQty || 0);
      const qiKg = Number(b.qualityInspectionKg || 0);
      const blkKg = Number(b.blockedKg || 0);
      totalPhysicalQty += Number(b.physicalQty || 0);
      totalUnrestrictedQty += Number(b.unrestrictedQty || 0);
      totalAvailableQty += Number(b.availableQty || 0);
      totalReservedQty += Number(b.reservedQty || 0);
      totalQualityHoldQty += qiQty + blkQty;
      totalPhysicalKg += Number(b.physicalKg || 0);
      totalUnrestrictedKg += Number(b.unrestrictedKg || 0);
      totalAvailableKg += Number(b.availableKg || 0);
      totalReservedKg += Number(b.reservedKg || 0);
      totalQualityInspectionKg += qiKg;
      totalBlockedKg += blkKg;

      if (b.contractNumber || b.contractId) {
        const key = b.contractNumber || b.contractId || 'UNASSIGNED';
        const existing = byContractMap.get(key) || {
          contractId: b.contractId,
          contractNumber: b.contractNumber || b.contractId || key,
          ownership: b.ownership,
          physicalKg: 0,
          availableKg: 0,
          reservedKg: 0,
          qualityHoldKg: 0,
          rowCount: 0,
        };
        existing.physicalKg = r3(existing.physicalKg + Number(b.physicalKg || 0));
        existing.availableKg = r3(existing.availableKg + Number(b.availableKg || 0));
        existing.reservedKg = r3(existing.reservedKg + Number(b.reservedKg || 0));
        existing.qualityHoldKg = r3(existing.qualityHoldKg + qiKg + blkKg);
        existing.rowCount += 1;
        byContractMap.set(key, existing);
      }
    }

    res.json({
      success: true,
      count: filtered.length,
      data: filtered,
      summary: {
        totalPhysicalQty: r3(totalPhysicalQty),
        totalUnrestrictedQty: r3(totalUnrestrictedQty),
        totalAvailableQty: r3(totalAvailableQty),
        totalReservedQty: r3(totalReservedQty),
        totalQualityHoldQty: r3(totalQualityHoldQty),
        totalPhysicalKg: r3(totalPhysicalKg),
        totalUnrestrictedKg: r3(totalUnrestrictedKg),
        totalAvailableKg: r3(totalAvailableKg),
        totalReservedKg: r3(totalReservedKg),
        totalQualityInspectionKg: r3(totalQualityInspectionKg),
        totalBlockedKg: r3(totalBlockedKg),
        totalQualityHoldKg: r3(totalQualityInspectionKg + totalBlockedKg),
        byContract: Array.from(byContractMap.values()),
      },
      qcHolds: { ...serverQcHoldStore, ...qcHolds },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در استعلام موجودی انبار',
    });
  }
});

/**
 * 16.8.1 Toggle QC Hold (قرنطینه کیفی) or Post Explicit QM Status Transfer (321 / 322 / 344)
 */
async function executeQmStatusTransfer(params: {
  key?: string;
  partId?: string;
  partCode?: string;
  materialGrade?: string;
  warehouseId?: string;
  locationCode?: string;
  lotNumber?: string;
  physicalCoilId?: string;
  ownership?: StockOwnership;
  contractId?: string;
  isHeld: boolean;
  holdType?: 'QUALITY_INSPECTION' | 'BLOCKED';
  movementType?: SapMovementType;
  heldQty?: number;
  heldWeightKg?: number;
  reasonFa?: string;
  idempotencyKey?: string;
  user?: { uid?: string; displayName?: string };
}) {
  const movementType: SapMovementType =
    params.movementType ||
    (params.isHeld ? (params.holdType === 'BLOCKED' ? '344' : '322') : '321');
  const qmTarget =
    movementType === '344'
      ? 'BLOCKED'
      : movementType === '322'
      ? 'QUALITY_INSPECTION'
      : 'UNRESTRICTED';
  const targetQualityStatus: StockQualityStatus =
    movementType === '344'
      ? 'QUALITY_BLOCKED'
      : movementType === '322'
      ? 'QUARANTINE'
      : 'AVAILABLE';

  const qmUser = {
    uid: params.user?.uid || 'USR-QC',
    displayName: params.user?.displayName || 'بازرس کنترل کیفیت (QM)',
  };
  const nowIso = new Date().toISOString();

  // Authoritative PostgreSQL path: route QM status transfers (321/322/344) and QC-hold toggles
  // through postDocumentInDbTransaction without consulting or injecting in-memory balances.
  if (isDatabaseUrlConfigured()) {
    const prisma = getPrismaClient();

    // Check for an idempotent QM retry BEFORE querying `stock_balances` for available source quantity
    // (which is already 0 after a full QM transfer committed on the first attempt).
    if (params.idempotencyKey) {
      const retryCheck = await prepareQmTransferRetryInDb(prisma, {
        key: params.key,
        partId: params.partId,
        partCode: params.partCode,
        warehouseId: params.warehouseId,
        locationCode: params.locationCode,
        lotNumber: params.lotNumber,
        physicalCoilId: params.physicalCoilId,
        ownership: params.ownership,
        contractId: params.contractId,
        movementType,
        targetQualityStatus,
        heldQty: params.heldQty,
        heldWeightKg: params.heldWeightKg,
        reasonFa: params.reasonFa,
        idempotencyKey: params.idempotencyKey,
        user: qmUser,
      });

      if (retryCheck.matched) {
        if ('errorResult' in retryCheck) {
          return retryCheck.errorResult;
        }
        const replayResult = await postDocumentInDbTransaction(retryCheck.replayDocument, qmUser, {
          idempotencyKey: params.idempotencyKey,
          excludeDocumentNumberFromFingerprint: true,
        });
        if (!replayResult.success) {
          return {
            success: false,
            statusCode: replayResult.statusCode || 409,
            errorCode: replayResult.errorCode,
            error: replayResult.error || 'خطا در بررسی تکرار درخواست انتقال وضعیت کیفی.',
          };
        }
        const updatedState = await queryDetailedStockBalancesFromDb(prisma, partsStore);
        return {
          success: true,
          idempotentReplay: true,
          document:
            replayResult.postedDocument ||
            retryCheck.committedDocument ||
            retryCheck.replayDocument,
          movementType,
          balances: updatedState.balances,
          metrics: updatedState.metrics,
          qcHolds: { ...serverQcHoldStore, ...updatedState.qcHolds },
        };
      }
    }

    const builtQm = await buildQmStatusTransferDocumentFromDb(prisma, {
      key: params.key,
      partId: params.partId,
      partCode: params.partCode,
      materialGrade: params.materialGrade,
      warehouseId: params.warehouseId,
      locationCode: params.locationCode,
      lotNumber: params.lotNumber,
      physicalCoilId: params.physicalCoilId,
      ownership: params.ownership,
      contractId: params.contractId,
      movementType,
      targetQualityStatus,
      qmTarget,
      heldQty: params.heldQty,
      heldWeightKg: params.heldWeightKg,
      reasonFa: params.reasonFa,
      idempotencyKey: params.idempotencyKey,
      user: qmUser,
    });

    if (!builtQm.success) {
      return {
        success: false,
        statusCode: builtQm.statusCode,
        errorCode: builtQm.errorCode,
        error: builtQm.error,
      };
    }

    const { qmDoc, primaryBalance: dbBalance, requestedQty, weightKg } = builtQm;

    const dbResult = await postDocumentInDbTransaction(qmDoc, qmUser, {
      idempotencyKey: params.idempotencyKey,
      excludeDocumentNumberFromFingerprint: true,
    });
    if (!dbResult.success) {
      return {
        success: false,
        statusCode: dbResult.statusCode || 409,
        errorCode: dbResult.errorCode,
        error: dbResult.error || 'ثبت انتقال وضعیت کیفی در PostgreSQL ناموفق بود.',
      };
    }

    if (dbResult.idempotentReplay) {
      const updatedState = await queryDetailedStockBalancesFromDb(prisma, partsStore);
      return {
        success: true,
        idempotentReplay: true,
        document: dbResult.postedDocument || qmDoc,
        movementType,
        balances: updatedState.balances,
        metrics: updatedState.metrics,
        qcHolds: { ...serverQcHoldStore, ...updatedState.qcHolds },
      };
    }

    inventoryDocsStore.unshift(qmDoc);
    auditLogsStore.unshift({
      id: `AUD-${Date.now()}`,
      action: 'DOCUMENT_POST',
      entityName: 'InventoryDocument',
      entityId: qmDoc.id,
      user: qmUser,
      details: `انتقال وضعیت کیفی [${movementType}] سند ${qmDoc.documentNumber} در PostgreSQL`,
      timestamp: nowIso,
    });

    const holdKey = params.key || dbBalance.id;
    if (movementType === '322' || movementType === '344') {
      serverQcHoldStore[holdKey] = {
        key: holdKey,
        partId: dbBalance.partId,
        partCode: dbBalance.part?.partNumber,
        materialGrade: params.materialGrade,
        lotNumber: dbBalance.materialLot?.lotNumber || dbBalance.physicalCoil?.coilPackNumber,
        isHeld: true,
        heldQty: requestedQty,
        heldWeightKg: weightKg,
        holdType: movementType === '344' ? 'BLOCKED' : 'QUALITY_INSPECTION',
        backedByDocumentNumber: qmDoc.documentNumber,
        reasonFa: params.reasonFa || 'قرنطینه کیفی توسط واحد کنترل کیفیت (QC Hold)',
        updatedAt: nowIso,
      } as any;
    } else {
      delete serverQcHoldStore[holdKey];
      if (dbBalance.materialLot?.lotNumber) delete serverQcHoldStore[dbBalance.materialLot.lotNumber];
    }

    // Mirror derived coil status from PostgreSQL (never overwrite partial QM transfers blindly)
    if (dbBalance.physicalCoilId) {
      const refreshedCoil = await prisma.physicalCoil.findUnique({ where: { id: dbBalance.physicalCoilId } });
      const targetCoil = physicalCoilsStore.find(
        c => c.id === dbBalance.physicalCoilId || (refreshedCoil && c.coilId === refreshedCoil.coilId)
      );
      if (refreshedCoil && targetCoil) {
        targetCoil.qualityStatus = refreshedCoil.qualityStatus as StockQualityStatus;
        targetCoil.physicalStatus = refreshedCoil.physicalStatus as any;
      }
    }

    const updatedState = await queryDetailedStockBalancesFromDb(prisma, partsStore);
    await persistInventoryAppState().catch(err => {
      console.warn('Inventory app-state snapshot warning after committed QM transfer:', err?.message || err);
    });

    return {
      success: true,
      idempotentReplay: false,
      document: qmDoc,
      movementType,
      balances: updatedState.balances,
      metrics: updatedState.metrics,
      qcHolds: { ...serverQcHoldStore, ...updatedState.qcHolds },
    };
  }

  const { balances: currentBalances } = calculateDetailedStockBalances(
    inventoryDocsStore,
    reservationsStore,
    partsStore,
    serverQcHoldStore
  );
  const hasExplicitFieldFilter = Boolean(
    params.partId || params.partCode || params.warehouseId || params.lotNumber
  );
  const matchedBalance = currentBalances.find(
    b =>
      (params.key && b.id === params.key) ||
      (hasExplicitFieldFilter &&
        (params.partId ? b.partId === params.partId : true) &&
        (params.partCode ? b.partCode === params.partCode : true) &&
        (params.warehouseId ? b.warehouseId === params.warehouseId : true) &&
        (params.lotNumber ? b.lotNumber === params.lotNumber : true) &&
        b.physicalQty > 0)
  );

  let postedDoc: InventoryDocument | undefined;
  if (matchedBalance) {
    const part = partsStore.find(p => p.id === matchedBalance.partId || p.code === matchedBalance.partCode);
    const requestedQty = Number(
      params.heldQty ||
        (matchedBalance.unit === 'KG' ? params.heldWeightKg : 0) ||
        (movementType === '321'
          ? matchedBalance.qualityInspectionQty + matchedBalance.blockedQty
          : movementType === '344'
          ? matchedBalance.availableQty + matchedBalance.qualityInspectionQty
          : matchedBalance.availableQty) ||
        0
    );

    if (requestedQty > 0) {
      const weightKg =
        matchedBalance.unit === 'KG'
          ? requestedQty
          : Number((requestedQty * (part?.weightPerUnitKg || 1)).toFixed(3));
      const docNumber = `QM-${movementType}-${Date.now().toString().slice(-6)}`;
      const sourceQualStatus: StockQualityStatus =
        movementType === '321'
          ? matchedBalance.qualityInspectionQty > 0
            ? 'QUARANTINE'
            : 'QUALITY_BLOCKED'
          : movementType === '344' && matchedBalance.qualityInspectionQty > 0
          ? 'QUARANTINE'
          : 'AVAILABLE';
      const qmDoc: InventoryDocument = {
        id: `DOC-QM-${Date.now()}-${Math.floor(10 + Math.random() * 90)}`,
        documentNumber: docNumber,
        documentType: 'STOCK_STATUS_TRANSFER',
        movementType,
        movementLabel: SAP_MOVEMENT_CATALOG[movementType]?.labelFa,
        qmStatusTarget: qmTarget,
        documentDate: nowIso,
        documentStatus: 'DRAFT',
        postingStatus: 'UNPOSTED',
        warehouseId: matchedBalance.warehouseId,
        warehouseName: matchedBalance.warehouseName,
        ownership: matchedBalance.ownership || params.ownership || 'COMPANY_OWNED',
        contractId: matchedBalance.contractId,
        contractNumber: matchedBalance.contractNumber,
        referenceType: 'QM_INSPECTION',
        referenceNumber: matchedBalance.lotNumber || matchedBalance.partCode,
        adjustmentReason: params.reasonFa || SAP_MOVEMENT_CATALOG[movementType]?.labelFa,
        auditNote: `انتقال وضعیت کیفی [کد حرکت ${movementType}]: ${params.reasonFa || SAP_MOVEMENT_CATALOG[movementType]?.shortFa}`,
        lines: [
          {
            id: `LN-QM-${Date.now()}-${Math.floor(10 + Math.random() * 90)}`,
            documentId: `DOC-${docNumber}`,
            lineNumber: 1,
            partId: matchedBalance.partId,
            partCode: matchedBalance.partCode,
            partName: matchedBalance.partName,
            physicalCoilId: params.physicalCoilId,
            lotNumber: matchedBalance.lotNumber,
            heatNumber: matchedBalance.heatNumber,
            ownership: matchedBalance.ownership || 'COMPANY_OWNED',
            contractId: matchedBalance.contractId,
            contractNumber: matchedBalance.contractNumber,
            locationCode: matchedBalance.locationCode,
            quantity: requestedQty,
            unit: matchedBalance.unit,
            quantityKg: weightKg,
            qualityStatus: targetQualityStatus,
            sourceQualityStatus: sourceQualStatus,
            targetQualityStatus,
            movementType,
            qmStatusTarget: qmTarget,
            notes: params.reasonFa || SAP_MOVEMENT_CATALOG[movementType]?.labelFa,
          },
        ],
        totalQuantity: requestedQty,
        totalWeightKg: weightKg,
        createdByUid: qmUser.uid,
        createdByName: qmUser.displayName,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const postRes = atomicPostDocument(
        qmDoc,
        inventoryDocsStore,
        reservationsStore,
        partsStore,
        qmUser,
        serverQcHoldStore
      );
      if (!postRes.success) {
        return { success: false, error: postRes.error, statusCode: 400 as const };
      }
      postedDoc = qmDoc;
      inventoryDocsStore.unshift(qmDoc);
      if (postRes.auditRecord) auditLogsStore.unshift(postRes.auditRecord);
    }
  }

  const postCheckState = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);
  const refreshedBalance = matchedBalance
    ? postCheckState.balances.find(b => b.id === matchedBalance.id)
    : undefined;
  const remainingHeldQty = refreshedBalance
    ? Number(refreshedBalance.qualityInspectionQty || 0) + Number(refreshedBalance.blockedQty || 0)
    : 0;

  const holdKey = params.key || matchedBalance?.id || params.lotNumber || `${params.partId}-${params.warehouseId}`;
  if (movementType === '322' || movementType === '344') {
    serverQcHoldStore[holdKey] = {
      key: holdKey,
      partId: params.partId || matchedBalance?.partId,
      partCode: params.partCode || matchedBalance?.partCode,
      materialGrade: params.materialGrade || matchedBalance?.materialGrade,
      lotNumber: params.lotNumber || matchedBalance?.lotNumber,
      isHeld: true,
      heldQty: Number(remainingHeldQty || params.heldQty || postedDoc?.totalQuantity || 0),
      heldWeightKg: Number(params.heldWeightKg || postedDoc?.totalWeightKg || params.heldQty || 0),
      holdType: movementType === '344' ? 'BLOCKED' : 'QUALITY_INSPECTION',
      backedByDocumentNumber: postedDoc?.documentNumber,
      reasonFa: params.reasonFa || 'قرنطینه کیفی توسط واحد کنترل کیفیت (QC Hold)',
      updatedAt: nowIso,
    } as any;
  } else if (remainingHeldQty <= 0.001) {
    delete serverQcHoldStore[holdKey];
    if (matchedBalance?.lotNumber) delete serverQcHoldStore[matchedBalance.lotNumber];
  } else if (serverQcHoldStore[holdKey]) {
    serverQcHoldStore[holdKey].heldQty = remainingHeldQty;
    serverQcHoldStore[holdKey].updatedAt = nowIso;
  }

  const targetCoil = physicalCoilsStore.find(
    c =>
      (params.physicalCoilId && c.id === params.physicalCoilId) ||
      c.id === params.key ||
      c.coilId === params.key ||
      (params.lotNumber && (c.coilId === params.lotNumber || c.coilPackNumber === params.lotNumber))
  );
  if (targetCoil) {
    if (movementType === '321') {
      if (remainingHeldQty <= 0.001) {
        targetCoil.qualityStatus = 'AVAILABLE';
        targetCoil.physicalStatus = targetCoil.remainingWeightKg > 0 ? 'AVAILABLE' : 'CONSUMED';
      }
    } else {
      targetCoil.qualityStatus = targetQualityStatus;
      targetCoil.physicalStatus = 'BLOCKED';
    }
  }

  const updatedState = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);
  await persistInventoryAppState();

  return {
    success: true,
    document: postedDoc,
    movementType,
    balances: updatedState.balances,
    metrics: updatedState.metrics,
    qcHolds: serverQcHoldStore,
  };
}

apiRouter.post('/inventory/qm-transfer', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'QC_INSPECTOR', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'], 'انتقال وضعیت کیفی موجودی (SAP QM)')) {
      return;
    }
    const {
      key,
      partId,
      partCode,
      materialGrade,
      warehouseId,
      locationCode,
      lotNumber,
      physicalCoilId,
      ownership,
      contractId,
      movementType,
      quantity,
      reasonFa,
      user,
      balanceId,
    } = req.body || {};
    const resolvedKey = key || balanceId;
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;

    if (!['321', '322', '344'].includes(movementType)) {
      return res.status(400).json({ success: false, error: 'کد حرکت کنترل کیفی باید یکی از مقادیر ۳۲۱، ۳۲۲ یا ۳۴۴ باشد.' });
    }
    const result = await executeQmStatusTransfer({
      key: resolvedKey,
      partId,
      partCode,
      materialGrade,
      warehouseId,
      locationCode,
      lotNumber,
      physicalCoilId,
      ownership,
      contractId,
      isHeld: movementType !== '321',
      holdType: movementType === '344' ? 'BLOCKED' : 'QUALITY_INSPECTION',
      movementType,
      heldQty: Number(quantity) || undefined,
      heldWeightKg: Number(quantity) || undefined,
      reasonFa,
      idempotencyKey,
      user,
    });
    if (!result.success) {
      return res.status(result.statusCode || 400).json({
        success: false,
        error: result.error,
        code: (result as any).errorCode,
      });
    }
    return res.json({
      success: true,
      idempotentReplay: Boolean((result as any).idempotentReplay),
      message: `سند انتقال کیفی [کد ${movementType}] با شماره «${result.document?.documentNumber || 'QM'}» با موفقیت در کاردکس ثبت قطعی شد.`,
      data: result.document,
      balances: result.balances,
      metrics: result.metrics,
      qcHolds: result.qcHolds,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت انتقال وضعیت کیفی',
    });
  }
});

apiRouter.post('/inventory/qc-hold', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'QC_INSPECTOR', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'], 'ثبت یا رفع قرنطینه کیفی (QC Hold)')) {
      return;
    }
    const {
      key,
      partId,
      partCode,
      materialGrade,
      warehouseId,
      locationCode,
      lotNumber,
      physicalCoilId,
      ownership,
      contractId,
      isHeld,
      heldQty,
      heldWeightKg,
      reasonFa,
      holdType,
      user,
    } = req.body || {};
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;

    if (!key) {
      return res.status(400).json({ success: false, error: 'شناسه ردیف موجودی یا کلاف الزامی است.' });
    }

    const result = await executeQmStatusTransfer({
      key,
      partId,
      partCode,
      materialGrade,
      warehouseId,
      locationCode,
      lotNumber,
      physicalCoilId,
      ownership,
      contractId,
      isHeld: Boolean(isHeld),
      holdType: holdType === 'BLOCKED' ? 'BLOCKED' : 'QUALITY_INSPECTION',
      heldQty,
      heldWeightKg,
      reasonFa,
      idempotencyKey,
      user,
    });

    if (!result.success) {
      return res.status(result.statusCode || 400).json({
        success: false,
        error: result.error,
        code: (result as any).errorCode,
      });
    }

    res.json({
      success: true,
      idempotentReplay: Boolean((result as any).idempotentReplay),
      message: isHeld
        ? `موجودی با کد حرکت «${result.movementType}» در وضعیت قرنطینه/مسدود کیفی قرار گرفت و از موجودی آزاد (Unrestricted) کسر شد.`
        : 'آزادسازی کیفی (کد حرکت ۳۲۱) ثبت شد و موجودی به چرخه آزاد (Unrestricted) بازگشت.',
      data: serverQcHoldStore[key] || { key, isHeld: false },
      document: result.document,
      balances: result.balances,
      metrics: result.metrics,
      qcHolds: result.qcHolds,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت وضعیت قرنطینه کیفی',
    });
  }
});

// =========================================================================
// 16.8.2. KPIMS P6: Quality Management & Product Quality Control Endpoints
// =========================================================================
async function loadQualityCoilsForRead(): Promise<PhysicalCoil[]> {
  if (!isDatabaseUrlConfigured()) return physicalCoilsStore;
  try {
    const prisma = getPrismaClient();
    const dbCoils = await prisma.physicalCoil.findMany({
      include: {
        part: true,
        material: true,
        warehouse: true,
        warehouseLocation: true,
        contractAllocations: { include: { contract: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!Array.isArray(dbCoils) || dbCoils.length === 0) return physicalCoilsStore;
    return dbCoils.map(c => ({
      id: c.id,
      coilId: c.coilId,
      coilPackNumber: c.coilPackNumber,
      partId: c.partId || '',
      partCode: c.part?.partNumber || '',
      partName: c.part?.name || '',
      materialGrade: c.material?.grade || '',
      heatNumber: c.heatNumber || undefined,
      thicknessMm: Number(c.thicknessMm || 0),
      widthMm: Number(c.widthMm || 0),
      originalWeightKg: Number(c.originalWeightKg || 0),
      remainingWeightKg: Number(c.remainingWeightKg || 0),
      warehouseId: c.warehouseId,
      warehouseName: c.warehouse?.name || c.warehouseId,
      warehouseLocationCode: c.warehouseLocation?.code || undefined,
      ownership: (c.ownership as StockOwnership) || 'SAPCO_SUPPLIER_OWNED',
      qualityStatus: (c.qualityStatus as StockQualityStatus) || 'AVAILABLE',
      physicalStatus: (c.physicalStatus as PhysicalCoil['physicalStatus']) || 'AVAILABLE',
      parentCoilId: c.parentCoilId || undefined,
      supplierName: c.supplierName || undefined,
      receiptDate: c.receiptDate instanceof Date ? c.receiptDate.toISOString() : String(c.receiptDate),
      allocations: (c.contractAllocations || []).map(a => ({
        coilId: c.id,
        contractId: a.contractId,
        contractNumber: a.contract?.contractNumber || a.contractId,
        allocatedWeightKg: Number(a.allocatedWeightKg || 0),
        ownership: (a.ownership as StockOwnership) || 'SAPCO_SUPPLIER_OWNED',
        notes: a.notes || undefined,
      })),
    }));
  } catch {
    return physicalCoilsStore;
  }
}

async function loadQualityManufacturingOrdersForBridge() {
  if (!isDatabaseUrlConfigured()) {
    return manufacturingOrdersStore.map(m => ({
      id: m.id,
      moNumber: m.moNumber,
      partId: m.partId,
      partCode: m.partCode,
      partName: m.partName,
      status: m.status,
    }));
  }
  try {
    const prisma = getPrismaClient();
    const dbMos = await prisma.manufacturingOrder.findMany({
      include: { part: true },
      orderBy: { createdAt: 'desc' },
    });
    if (Array.isArray(dbMos) && dbMos.length > 0) {
      return dbMos.map(m => ({
        id: m.id,
        moNumber: m.moNumber,
        partId: m.partId,
        partCode: m.part?.partNumber || '',
        partName: m.part?.name || '',
        status: m.status,
      }));
    }
  } catch {
    // fallback below
  }
  return manufacturingOrdersStore.map(m => ({
    id: m.id,
    moNumber: m.moNumber,
    partId: m.partId,
    partCode: m.partCode,
    partName: m.partName,
    status: m.status,
  }));
}

async function buildQualityInventoryBridge(): Promise<QualityInventoryBridge> {
  const [stockResult, coils, mos] = await Promise.all([
    isDatabaseUrlConfigured()
      ? queryDetailedStockBalancesFromDb(getPrismaClient(), partsStore)
      : Promise.resolve(calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore)),
    loadQualityCoilsForRead(),
    loadQualityManufacturingOrdersForBridge(),
  ]);

  return {
    parts: partsStore,
    warehouses: warehousesStore,
    coils,
    balances: stockResult.balances,
    manufacturingOrders: mos,
    executeQmTransfer: async params => {
      const res = await executeQmStatusTransfer(params);
      return {
        success: res.success,
        error: res.error,
        statusCode: res.statusCode,
        document: res.document,
      };
    },
    postQualityAdjustment: async params => {
      const part = partsStore.find(p => p.id === params.partId || p.code === params.partId);
      const warehouse = warehousesStore.find(w => w.id === params.warehouseId || w.code === params.warehouseId);
      if (!part || !warehouse) {
        return { success: false, statusCode: 404, error: 'قطعه یا انبار جهت ثبت سند تعدیل کیفی یافت نشد.' };
      }
      const weightPerUnit = part.unit === 'KG' ? 1 : Number(part.weightPerUnitKg || 1);
      const weightDeltaKg = Math.round(params.quantityDelta * weightPerUnit * 1000) / 1000;
      const now = new Date().toISOString();
      const docNumber = `QM-ADJ-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 90)}`;
      const movementType = params.quantityDelta < 0 ? '702' : '701';
      const matchedCoil = params.physicalCoilId
        ? physicalCoilsStore.find(c => c.id === params.physicalCoilId)
        : undefined;

      const adjDoc: InventoryDocument = {
        id: `DOC-${docNumber}`,
        documentNumber: docNumber,
        documentType: 'ADJUSTMENT',
        movementType,
        movementLabel: params.referenceType === 'SUPPLIER_RETURN' ? 'مرجوعی کیفی به تأمین‌کننده' : 'اسقاط و ضایعات کیفی (QM Scrap)',
        idempotencyKey: params.idempotencyKey,
        documentDate: now,
        documentStatus: 'DRAFT',
        postingStatus: 'UNPOSTED',
        warehouseId: warehouse.id,
        warehouseName: warehouse.name,
        ownership: params.ownership || 'COMPANY_OWNED',
        contractId: params.contractId,
        contractNumber: params.contractNumber,
        referenceType: params.referenceType,
        referenceNumber: params.referenceNumber,
        adjustmentReason: params.reasonFa,
        auditNote: `سند تعدیل کیفی (${params.referenceType}) — ${params.reasonFa}`,
        lines: [
          {
            id: `LN-${docNumber}-1`,
            documentId: `DOC-${docNumber}`,
            lineNumber: 1,
            partId: part.id,
            partCode: part.code,
            partName: part.name,
            physicalCoilId: matchedCoil?.id,
            coilId: matchedCoil?.coilId,
            coilPackNumber: matchedCoil?.coilPackNumber,
            lotNumber: params.lotNumber,
            heatNumber: matchedCoil?.heatNumber,
            ownership: params.ownership || 'COMPANY_OWNED',
            contractId: params.contractId,
            contractNumber: params.contractNumber,
            locationCode: params.locationCode || warehouse.locations?.[0] || 'LOC-01',
            quantity: params.quantityDelta,
            unit: part.unit,
            quantityKg: weightDeltaKg,
            qualityStatus: params.qualityStatus,
            movementType,
            notes: params.reasonFa,
          },
        ],
        totalQuantity: params.quantityDelta,
        totalWeightKg: weightDeltaKg,
        createdByUid: params.user.uid,
        createdByName: params.user.displayName,
        createdAt: now,
        updatedAt: now,
      };

      if (isDatabaseUrlConfigured()) {
        const dbRes = await postDocumentInDbTransaction(adjDoc, params.user, {
          idempotencyKey: params.idempotencyKey,
          excludeDocumentNumberFromFingerprint: true,
        });
        if (!dbRes.success) {
          return { success: false, statusCode: dbRes.statusCode || 409, error: dbRes.error };
        }
        inventoryDocsStore.unshift(adjDoc);
        applyPostedDocumentSideEffects(adjDoc);
      } else {
        const postRes = atomicPostDocument(
          adjDoc,
          inventoryDocsStore,
          reservationsStore,
          partsStore,
          params.user,
          serverQcHoldStore
        );
        if (!postRes.success) {
          return { success: false, statusCode: 400, error: postRes.error };
        }
        inventoryDocsStore.unshift(adjDoc);
        if (postRes.auditRecord) auditLogsStore.unshift(postRes.auditRecord);
        applyPostedDocumentSideEffects(adjDoc);
      }

      if (matchedCoil && params.markCoilReturned && matchedCoil.remainingWeightKg <= 0.01) {
        matchedCoil.physicalStatus = 'RETURNED';
        matchedCoil.qualityStatus = 'REJECTED';
      }

      if (params.quantityDelta < 0) {
        const writtenOff = Math.abs(params.quantityDelta);
        for (const [holdKey, holdRec] of Object.entries(serverQcHoldStore)) {
          if (
            holdRec &&
            holdRec.isHeld &&
            holdRec.partId === part.id &&
            (!holdKey.includes(':::') || holdKey.includes(`:::${warehouse.id}:::`)) &&
            (!params.lotNumber || !holdRec.lotNumber || holdRec.lotNumber === params.lotNumber)
          ) {
            const remainingHold = Math.max(0, Math.round((Number(holdRec.heldQty || 0) - writtenOff) * 1000) / 1000);
            if (remainingHold <= 0.001) {
              delete serverQcHoldStore[holdKey];
            } else {
              serverQcHoldStore[holdKey] = {
                ...holdRec,
                heldQty: remainingHold,
                heldWeightKg: Math.round(remainingHold * weightPerUnit * 1000) / 1000,
              };
            }
          }
        }
      }

      // Optionally log positive scrap weight into WH-SCRAP for full physical mass traceability
      if (params.creditScrapWarehouse && params.quantityDelta < 0) {
        const scrapWh = warehousesStore.find(w => w.id === 'WH-SCRAP');
        if (scrapWh) {
          const scrapQty = Math.abs(params.quantityDelta);
          const scrapKg = Math.abs(weightDeltaKg);
          const scrapDocNum = `SCRAP-IN-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 90)}`;
          const scrapDoc: InventoryDocument = {
            id: `DOC-${scrapDocNum}`,
            documentNumber: scrapDocNum,
            documentType: 'ADJUSTMENT',
            movementType: '701',
            movementLabel: 'ورود ضایعات کیفی به انبار ضایعات (WH-SCRAP)',
            documentDate: now,
            documentStatus: 'DRAFT',
            postingStatus: 'UNPOSTED',
            warehouseId: scrapWh.id,
            warehouseName: scrapWh.name,
            ownership: params.ownership || 'COMPANY_OWNED',
            contractId: params.contractId,
            contractNumber: params.contractNumber,
            referenceType: 'QUALITY_SCRAP',
            referenceNumber: params.referenceNumber,
            adjustmentReason: `انتقال ضایعات کیفی از ${warehouse.name} — ${params.reasonFa}`,
            lines: [
              {
                id: `LN-${scrapDocNum}-1`,
                documentId: `DOC-${scrapDocNum}`,
                lineNumber: 1,
                partId: part.id,
                partCode: part.code,
                partName: part.name,
                lotNumber: params.lotNumber,
                ownership: params.ownership || 'COMPANY_OWNED',
                contractId: params.contractId,
                contractNumber: params.contractNumber,
                locationCode: scrapWh.locations?.[0] || 'SCRAP-BIN-01',
                quantity: scrapQty,
                unit: part.unit,
                quantityKg: scrapKg,
                qualityStatus: 'REJECTED',
                movementType: '701',
                notes: params.reasonFa,
              },
            ],
            totalQuantity: scrapQty,
            totalWeightKg: scrapKg,
            createdByUid: params.user.uid,
            createdByName: params.user.displayName,
            createdAt: now,
            updatedAt: now,
          };
          if (!isDatabaseUrlConfigured()) {
            const sRes = atomicPostDocument(scrapDoc, inventoryDocsStore, reservationsStore, partsStore, params.user, serverQcHoldStore);
            if (sRes.success) inventoryDocsStore.unshift(scrapDoc);
          } else {
            const sRes = await postDocumentInDbTransaction(scrapDoc, params.user, { excludeDocumentNumberFromFingerprint: true });
            if (sRes.success) inventoryDocsStore.unshift(scrapDoc);
          }
        }
      }

      return { success: true, document: adjDoc };
    },
    recordAudit: entry => {
      auditLogsStore.unshift({
        id: `AUD-QM-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
        action: entry.action,
        entityName: entry.entityName,
        entityId: entry.entityId,
        user: entry.user,
        details: entry.details,
        timestamp: new Date().toISOString(),
      });
    },
    persist: async () => {
      await persistInventoryAppState().catch(() => {});
    },
  };
}

function resolveQualityActor(req: Request): { uid: string; displayName: string } {
  const bodyUser = req.body?.user;
  return {
    uid: String(bodyUser?.uid || req.header('x-user-id') || 'USR-QC-01'),
    displayName: String(bodyUser?.displayName || req.header('x-user-name') || 'بازرس کنترل کیفیت (QM)'),
  };
}

apiRouter.get('/quality/catalog', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      defectCodes: QUALITY_DEFECT_CATALOG,
      categoryLabels: NCR_CATEGORY_LABELS_FA,
      inspectionTypeLabels: INSPECTION_TYPE_LABELS_FA,
      checklists: {
        INCOMING_MATERIAL: getDefaultChecklistTemplate('INCOMING_MATERIAL'),
        IN_PROCESS: getDefaultChecklistTemplate('IN_PROCESS'),
        FINAL_PRODUCT: getDefaultChecklistTemplate('FINAL_PRODUCT'),
      },
    },
  });
});

apiRouter.get('/quality/inspections', async (req: Request, res: Response) => {
  try {
    const data = await listQualityInspectionsAsync({
      inspectionType: req.query.inspectionType as string | undefined,
      status: req.query.status as string | undefined,
      decision: req.query.decision as string | undefined,
      partId: req.query.partId as string | undefined,
      lotNumber: req.query.lotNumber as string | undefined,
      coilId: req.query.coilId as string | undefined,
      moNumber: req.query.moNumber as string | undefined,
      supplierName: req.query.supplierName as string | undefined,
      search: req.query.search as string | undefined,
    });
    res.json({ success: true, count: data.length, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست بازرسی‌های کیفی',
    });
  }
});

apiRouter.post('/quality/inspections', async (req: Request, res: Response) => {
  try {
    if (
      !assertAuthorizedRole(
        req,
        res,
        ['ADMIN', 'QC_INSPECTOR', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'],
        'ثبت برگه بازرسی کنترل کیفیت'
      )
    ) {
      return;
    }
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;
    const bridge = await buildQualityInventoryBridge();
    const result = await createQualityInspection(
      {
        ...(req.body || {}),
        idempotencyKey,
        user: resolveQualityActor(req),
      },
      bridge
    );
    if (!result.ok) {
      return res.status(result.statusCode).json({ success: false, error: result.error });
    }
    return res.status(result.statusCode).json({
      success: true,
      idempotentReplay: Boolean(result.idempotentReplay),
      data: result.inspection,
      ncr: result.ncr,
      qmDocument: result.qmDocument,
      message: result.idempotentReplay
        ? 'درخواست تکراری بازرسی کیفی به صورت ایمن بازپخش شد.'
        : `برگه بازرسی کیفی «${result.inspection?.inspectionNumber}» با موفقیت ثبت شد.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت برگه بازرسی کیفی',
    });
  }
});

apiRouter.post('/quality/inspections/:id/decide', async (req: Request, res: Response) => {
  try {
    if (
      !assertAuthorizedRole(
        req,
        res,
        ['ADMIN', 'QC_INSPECTOR', 'PRODUCTION_MANAGER'],
        'ثبت تصمیم بازرسی کیفی (Accept / Quarantine / Reject)'
      )
    ) {
      return;
    }
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;
    const bridge = await buildQualityInventoryBridge();
    const result = await decideQualityInspection(
      req.params.id,
      {
        ...(req.body || {}),
        idempotencyKey,
        user: resolveQualityActor(req),
      },
      bridge
    );
    if (!result.ok) {
      return res.status(result.statusCode).json({ success: false, error: result.error });
    }
    return res.status(result.statusCode).json({
      success: true,
      idempotentReplay: Boolean(result.idempotentReplay),
      data: result.inspection,
      ncr: result.ncr,
      qmDocument: result.qmDocument,
      message: result.idempotentReplay
        ? 'تصمیم کیفی تکراری به صورت ایمن بازپخش شد.'
        : `تصمیم بازرسی «${result.inspection?.inspectionNumber}» ثبت و وضعیت موجودی انبار به‌روزرسانی شد.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت تصمیم بازرسی کیفی',
    });
  }
});

apiRouter.get('/quality/ncrs', async (req: Request, res: Response) => {
  try {
    const data = await listNonconformancesAsync({
      status: req.query.status as string | undefined,
      severity: req.query.severity as string | undefined,
      category: req.query.category as string | undefined,
      disposition: req.query.disposition as string | undefined,
      partId: req.query.partId as string | undefined,
      lotNumber: req.query.lotNumber as string | undefined,
      coilId: req.query.coilId as string | undefined,
      moNumber: req.query.moNumber as string | undefined,
      supplierName: req.query.supplierName as string | undefined,
      search: req.query.search as string | undefined,
    });
    res.json({ success: true, count: data.length, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست عدم انطباق‌ها (NCR)',
    });
  }
});

apiRouter.post('/quality/ncrs', async (req: Request, res: Response) => {
  try {
    if (
      !assertAuthorizedRole(
        req,
        res,
        ['ADMIN', 'QC_INSPECTOR', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'],
        'ثبت گزارش عدم انطباق (NCR)'
      )
    ) {
      return;
    }
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;
    const bridge = await buildQualityInventoryBridge();
    const result = await createNonconformanceRecord(
      {
        ...(req.body || {}),
        idempotencyKey,
        user: resolveQualityActor(req),
      },
      bridge
    );
    if (!result.ok) {
      return res.status(result.statusCode).json({ success: false, error: result.error });
    }
    return res.status(result.statusCode).json({
      success: true,
      idempotentReplay: Boolean(result.idempotentReplay),
      data: result.ncr,
      qmDocument: result.qmDocument,
      message: result.idempotentReplay
        ? 'درخواست تکراری ثبت NCR به صورت ایمن بازپخش شد.'
        : `گزارش عدم انطباق «${result.ncr?.ncrNumber}» با موفقیت ثبت شد.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت گزارش عدم انطباق (NCR)',
    });
  }
});

apiRouter.post('/quality/ncrs/:id/contain', async (req: Request, res: Response) => {
  try {
    if (
      !assertAuthorizedRole(
        req,
        res,
        ['ADMIN', 'QC_INSPECTOR', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'],
        'مهار فوری و قرنطینه عدم انطباق (NCR Containment)'
      )
    ) {
      return;
    }
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;
    const bridge = await buildQualityInventoryBridge();
    const result = await containNonconformance(
      req.params.id,
      {
        ...(req.body || {}),
        idempotencyKey,
        user: resolveQualityActor(req),
      },
      bridge
    );
    if (!result.ok) {
      return res.status(result.statusCode).json({ success: false, error: result.error });
    }
    return res.status(result.statusCode).json({
      success: true,
      idempotentReplay: Boolean(result.idempotentReplay),
      data: result.ncr,
      qmDocument: result.qmDocument,
      message: `اقدام مهار فوری برای «${result.ncr?.ncrNumber}» ثبت و موجودی نامنطبق در انبار قفل شد.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای مهار فوری عدم انطباق',
    });
  }
});

apiRouter.post('/quality/ncrs/:id/disposition', async (req: Request, res: Response) => {
  try {
    if (
      !assertAuthorizedRole(
        req,
        res,
        ['ADMIN', 'QC_INSPECTOR', 'PRODUCTION_MANAGER'],
        'تعیین تکلیف عدم انطباق (NCR Disposition)'
      )
    ) {
      return;
    }
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;
    const bridge = await buildQualityInventoryBridge();
    const result = await dispositionNonconformance(
      req.params.id,
      {
        ...(req.body || {}),
        idempotencyKey,
        user: resolveQualityActor(req),
      },
      bridge
    );
    if (!result.ok) {
      return res.status(result.statusCode).json({ success: false, error: result.error });
    }
    return res.status(result.statusCode).json({
      success: true,
      idempotentReplay: Boolean(result.idempotentReplay),
      data: result.ncr,
      reworkOrder: result.reworkOrder,
      document: result.document,
      message: `تعیین تکلیف «${result.ncr?.disposition}» برای «${result.ncr?.ncrNumber}» با موفقیت ثبت شد.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تعیین تکلیف عدم انطباق',
    });
  }
});

apiRouter.get('/quality/rework-orders', async (req: Request, res: Response) => {
  try {
    const data = await listReworkOrdersAsync({
      status: req.query.status as string | undefined,
      ncrId: req.query.ncrId as string | undefined,
      moNumber: req.query.moNumber as string | undefined,
      partId: req.query.partId as string | undefined,
    });
    res.json({ success: true, count: data.length, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست دستورهای دوباره‌کاری',
    });
  }
});

apiRouter.post('/quality/rework-orders/:id/complete', async (req: Request, res: Response) => {
  try {
    if (
      !assertAuthorizedRole(
        req,
        res,
        ['ADMIN', 'QC_INSPECTOR', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR'],
        'ثبت نتیجه دوباره‌کاری و بازگشت به تولید'
      )
    ) {
      return;
    }
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;
    const bridge = await buildQualityInventoryBridge();
    const result = await completeReworkOrder(
      req.params.id,
      {
        ...(req.body || {}),
        idempotencyKey,
        user: resolveQualityActor(req),
      },
      bridge
    );
    if (!result.ok) {
      return res.status(result.statusCode).json({ success: false, error: result.error });
    }
    return res.status(result.statusCode).json({
      success: true,
      idempotentReplay: Boolean(result.idempotentReplay),
      data: result.reworkOrder,
      ncr: result.ncr,
      releaseDocument: result.releaseDocument,
      scrapDocument: result.scrapDocument,
      message: `نتیجه دوباره‌کاری «${result.reworkOrder?.reworkNumber}» ثبت و وضعیت موجودی انبار و NCR به‌روزرسانی شد.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت تکمیل دوباره‌کاری',
    });
  }
});

apiRouter.get('/quality/history', async (req: Request, res: Response) => {
  try {
    const [stockResult, activeDocs, activeCoils] = await Promise.all([
      isDatabaseUrlConfigured()
        ? queryDetailedStockBalancesFromDb(getPrismaClient(), partsStore)
        : Promise.resolve(calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore)),
      isDatabaseUrlConfigured()
        ? queryInventoryDocumentsFromDb(getPrismaClient(), mapDbDocumentToInventoryDocument)
        : Promise.resolve(inventoryDocsStore),
      loadQualityCoilsForRead(),
    ]);

    const history = await getQualityEntityHistoryAsync({
      lotNumber: req.query.lotNumber as string | undefined,
      coilId: req.query.coilId as string | undefined,
      moNumber: req.query.moNumber as string | undefined,
      partId: req.query.partId as string | undefined,
      partCode: req.query.partCode as string | undefined,
      balances: stockResult.balances,
      coils: activeCoils,
      documents: activeDocs,
    });

    res.json({ success: true, data: history });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بازیابی تاریخچه و وضعیت کیفی',
    });
  }
});

apiRouter.get('/quality/dashboard', async (req: Request, res: Response) => {
  try {
    const [stockResult, activeCoils] = await Promise.all([
      isDatabaseUrlConfigured()
        ? queryDetailedStockBalancesFromDb(getPrismaClient(), partsStore)
        : Promise.resolve(calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore)),
      loadQualityCoilsForRead(),
    ]);

    // Reuse existing shop-floor scrap totals without fabricating numbers
    let shopFloorScrapQtyTotal = 0;
    if (isDatabaseUrlConfigured()) {
      const agg = await getPrismaClient().productionReport.aggregate({ _sum: { scrapQuantity: true } }).catch(() => null);
      shopFloorScrapQtyTotal = Number(agg?._sum?.scrapQuantity || 0);
    } else {
      shopFloorScrapQtyTotal = transactionsStore
        .filter((t: any) => t.transactionType === 'SCRAP' || Number(t.scrapQty || 0) > 0)
        .reduce((s: number, t: any) => s + Number(t.scrapQty || t.quantity || 0), 0);
    }

    const analytics = await computeQualityDashboardAnalyticsAsync({
      balances: stockResult.balances,
      coils: activeCoils,
      shopFloorScrapQtyTotal,
      filters: {
        startDate: req.query.startDate as string | undefined,
        endDate: req.query.endDate as string | undefined,
        partId: req.query.partId as string | undefined,
        supplierName: req.query.supplierName as string | undefined,
        inspectionType: req.query.inspectionType as string | undefined,
      },
    });

    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const csvContent = buildQualityReportCsv(analytics);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="kpims-quality-report-${new Date().toISOString().slice(0, 10)}.csv"`);
      return res.send(Buffer.from(csvContent, 'utf8'));
    }

    res.json({ success: true, data: analytics });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه گزارش و داشبورد کنترل کیفیت',
    });
  }
});

/**
 * 16.9. Inventory Movement Ledger (Chronological Kardex)
 */
apiRouter.get('/inventory/ledger', async (req: Request, res: Response) => {
  try {
    const {
      partId,
      warehouseId,
      lotNumber,
      contractNumber,
      contractId,
      documentType,
      movementType,
      ownership,
      materialFamily,
      startDate,
      endDate,
      search,
      format,
      offset,
      limit,
    } = req.query;

    const sourceDocs = isDatabaseUrlConfigured()
      ? await queryInventoryDocumentsFromDb(getPrismaClient(), mapDbDocumentToInventoryDocument)
      : inventoryDocsStore;

    // Sort chronologically ascending first to compute accurate running balances per (partId, warehouseId)
    const chronologicalDocs = sourceDocs
      .filter(d => d.postingStatus === 'POSTED' || d.postingStatus === 'REVERSED')
      .sort((a, b) => new Date(a.postedAt || a.documentDate).getTime() - new Date(b.postedAt || b.documentDate).getTime());

    const runningQtyMap = new Map<string, number>();
    const runningKgMap = new Map<string, number>();
    const allEntries: any[] = [];

    const inboundTypes = new Set(['OPENING_BALANCE', 'RECEIPT_RAW_MATERIAL', 'RECEIPT_FINISHED_GOODS']);
    const outboundTypes = new Set(['ISSUE_RAW_MATERIAL', 'ISSUE_FINISHED_GOODS', 'DELIVERY_CUSTOMER', 'SHIPMENT_CUSTOMER']);

    for (const doc of chronologicalDocs) {
      const resolvedMov =
        doc.movementType ||
        resolveSapMovementType(doc.documentType, {
          totalQuantity: doc.totalQuantity,
          qmTarget: doc.qmStatusTarget,
        });
      const entryDate = doc.postedAt || doc.documentDate;

      for (const line of doc.lines) {
        const partObj = partsStore.find(p => p.id === line.partId || p.code === line.partCode);
        const fam = classifyMaterialFamily({
          category: partObj?.category || 'RAW_MATERIAL',
          partCode: line.partCode,
          partName: line.partName,
          unit: line.unit,
          materialGrade: line.materialGrade || partObj?.materialGrade,
          thicknessMm: line.thicknessMm ?? partObj?.thicknessMm,
        });
        const lineMov = line.movementType || resolvedMov;
        const qty = Number(line.quantity || 0);
        const kg = Number(line.quantityKg || 0);

        let signedQty = qty;
        let signedKg = kg;
        if (outboundTypes.has(doc.documentType)) {
          signedQty = -Math.abs(qty);
          signedKg = -Math.abs(kg);
        } else if (inboundTypes.has(doc.documentType)) {
          signedQty = Math.abs(qty);
          signedKg = Math.abs(kg);
        } else if (doc.documentType === 'TRANSFER') {
          if (warehouseId && doc.targetWarehouseId === warehouseId && doc.warehouseId !== warehouseId) {
            signedQty = Math.abs(qty);
            signedKg = Math.abs(kg);
          } else {
            signedQty = -Math.abs(qty);
            signedKg = -Math.abs(kg);
          }
        } else if (doc.documentType === 'STOCK_STATUS_TRANSFER') {
          signedQty = 0;
          signedKg = 0;
        }

        const runWhKey =
          doc.documentType === 'TRANSFER' && warehouseId && doc.targetWarehouseId === warehouseId
            ? doc.targetWarehouseId
            : doc.warehouseId;
        const runKey = `${line.partId}:::${runWhKey}`;
        const nextRunQty = Math.round(((runningQtyMap.get(runKey) || 0) + signedQty) * 1000) / 1000;
        const nextRunKg = Math.round(((runningKgMap.get(runKey) || 0) + signedKg) * 1000) / 1000;
        runningQtyMap.set(runKey, nextRunQty);
        runningKgMap.set(runKey, nextRunKg);

        // Also update destination warehouse running balance on transfers when not scoped to target only
        if (doc.documentType === 'TRANSFER' && doc.targetWarehouseId && doc.targetWarehouseId !== runWhKey) {
          const targetRunKey = `${line.partId}:::${doc.targetWarehouseId}`;
          runningQtyMap.set(targetRunKey, Math.round(((runningQtyMap.get(targetRunKey) || 0) + Math.abs(qty)) * 1000) / 1000);
          runningKgMap.set(targetRunKey, Math.round(((runningKgMap.get(targetRunKey) || 0) + Math.abs(kg)) * 1000) / 1000);
        }

        allEntries.push({
          id: `${doc.id}-${line.id}`,
          documentId: doc.id,
          documentNumber: doc.documentNumber,
          documentType: doc.documentType,
          movementType: lineMov,
          movementLabel: SAP_MOVEMENT_CATALOG[lineMov]?.labelFa || doc.movementLabel,
          postingStatus: doc.postingStatus,
          reversalOfDocNumber: doc.reversalOfDocNumber || doc.reversalOfDocumentNumber,
          date: entryDate,
          partId: line.partId,
          partCode: line.partCode,
          partName: line.partName,
          materialFamily: fam,
          warehouseId: doc.warehouseId,
          warehouseName: doc.warehouseName,
          targetWarehouseId: doc.targetWarehouseId,
          targetWarehouseName: doc.targetWarehouseName,
          locationCode: line.locationCode,
          lotNumber: line.lotNumber,
          heatNumber: line.heatNumber,
          ownership: line.ownership,
          contractId: line.contractId || doc.contractId,
          contractNumber: line.contractNumber || doc.contractNumber,
          quantity: qty,
          signedQuantity: signedQty,
          unit: line.unit,
          quantityKg: kg,
          signedQuantityKg: signedKg,
          runningBalanceQty: nextRunQty,
          runningBalanceKg: nextRunKg,
          qualityStatus: line.qualityStatus,
          referenceDoc: doc.referenceNumber,
          postedByName: doc.postedByName || doc.createdByName,
          notes: line.notes || doc.adjustmentReason,
        });
      }
    }

    // Filter and sort newest-first for ledger presentation
    let filtered = allEntries.filter(entry => {
      if (partId && typeof partId === 'string' && partId !== 'ALL' && entry.partId !== partId && entry.partCode !== partId) {
        return false;
      }
      if (
        warehouseId &&
        typeof warehouseId === 'string' &&
        warehouseId !== 'ALL' &&
        entry.warehouseId !== warehouseId &&
        entry.targetWarehouseId !== warehouseId
      ) {
        return false;
      }
      if (lotNumber && typeof lotNumber === 'string' && lotNumber.trim()) {
        if (!entry.lotNumber || !entry.lotNumber.toLowerCase().includes(lotNumber.trim().toLowerCase())) {
          return false;
        }
      }
      if (contractId && typeof contractId === 'string' && contractId !== 'ALL') {
        if (entry.contractId !== contractId && entry.contractNumber !== contractId) return false;
      }
      if (contractNumber && typeof contractNumber === 'string' && contractNumber !== 'ALL' && contractNumber.trim()) {
        if (!entry.contractNumber || !entry.contractNumber.toLowerCase().includes(contractNumber.trim().toLowerCase())) {
          return false;
        }
      }
      if (documentType && typeof documentType === 'string' && documentType !== 'ALL' && entry.documentType !== documentType) {
        return false;
      }
      if (movementType && typeof movementType === 'string' && movementType !== 'ALL' && entry.movementType !== movementType) {
        return false;
      }
      if (ownership && typeof ownership === 'string' && ownership !== 'ALL' && entry.ownership !== ownership) {
        return false;
      }
      if (materialFamily && typeof materialFamily === 'string' && materialFamily !== 'ALL' && entry.materialFamily !== materialFamily.toUpperCase()) {
        return false;
      }
      if (startDate && typeof startDate === 'string' && startDate.trim()) {
        const entryTs = new Date(entry.date).getTime();
        const startTs = new Date(startDate).getTime();
        if (Number.isFinite(startTs) && entryTs < startTs) return false;
      }
      if (endDate && typeof endDate === 'string' && endDate.trim()) {
        const entryTs = new Date(entry.date).getTime();
        const endTs = new Date(endDate).getTime();
        if (Number.isFinite(endTs) && entryTs > endTs + 86_400_000 - 1) return false;
      }
      if (search && typeof search === 'string' && search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = [
          entry.documentNumber,
          entry.partCode,
          entry.partName,
          entry.lotNumber,
          entry.heatNumber,
          entry.contractNumber,
          entry.referenceDoc,
          entry.warehouseName,
          entry.notes,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filtered = filtered.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    if (String(format || '').toLowerCase() === 'csv') {
      const csvCell = (val: unknown): string => {
        const raw = val === null || val === undefined ? '' : String(val);
        const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const headers = [
        'تاریخ',
        'شماره سند',
        'کد حرکت',
        'نوع سند',
        'کد کالا',
        'نام کالا',
        'گروه کالا',
        'انبار مبدا',
        'انبار مقصد',
        'کویل‌پک / بچ',
        'شماره قرارداد',
        'مالکیت',
        'مقدار',
        'واحد',
        'وزن (kg)',
        'مانده تجمعی',
        'وضعیت کیفی',
        'مرجع',
        'توضیحات',
      ];
      const lines = [
        headers.map(csvCell).join(','),
        ...filtered.map(e =>
          [
            e.date,
            e.documentNumber,
            e.movementType,
            e.documentType,
            e.partCode,
            e.partName,
            e.materialFamily,
            e.warehouseName,
            e.targetWarehouseName || '',
            e.lotNumber || '',
            e.contractNumber || '',
            e.ownership,
            e.signedQuantity,
            e.unit,
            e.signedQuantityKg,
            e.runningBalanceQty,
            e.qualityStatus,
            e.referenceDoc || '',
            e.notes || '',
          ]
            .map(csvCell)
            .join(',')
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="kpims-inventory-ledger.csv"');
      return res.send(`\uFEFF${lines.join('\r\n')}`);
    }

    const total = filtered.length;
    const start = offset ? Math.max(0, parseInt(offset as string, 10) || 0) : 0;
    const count = limit ? Math.min(500, Math.max(1, parseInt(limit as string, 10) || 100)) : 100;
    const paged = filtered.slice(start, start + count);

    res.json({
      success: true,
      total,
      data: paged,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت دفتر گردش موجودی',
    });
  }
});

/**
 * 16.9.1. 4-Way Inventory Reconciliation Report (Ledger, Balances, Physical Coils, SAPCO Contracts, Reservations)
 */
apiRouter.get('/inventory/reconciliation', async (_req: Request, res: Response) => {
  try {
    const report = isDatabaseUrlConfigured()
      ? await getRelationalInventoryReconciliation(getPrismaClient(), partsStore)
      : getFallbackFourWayInventoryReconciliation({
          documents: inventoryDocsStore,
          reservations: reservationsStore,
          parts: partsStore,
          qcHolds: serverQcHoldStore,
          coils: physicalCoilsStore,
          coilIssueRecords: coilIssueRecordsStore,
          contracts: contractsStore,
        });

    res.json({
      success: true,
      data: report,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای تطبیق و مغایرت‌گیری موجودی انبار',
    });
  }
});

/**
 * 16.9.1b. Repair Duplicate Ghost StockBalance Rows (Ledger-Authoritative Deduplication)
 * Safely removes zero-ledger duplicate StockBalance rows (e.g., LOC-DEFAULT / contractId=null rows
 * synthesized by legacy restore/sync when a real ledger-backed StockBalance already exists for the
 * exact same physicalCoilId), and synchronizes PhysicalCoil & MaterialLot remaining weights to match
 * the true posted StockBalance ledger.
 */
apiRouter.post('/inventory/reconciliation/repair-duplicates', async (req: Request, res: Response) => {
  try {
    if (
      !assertAuthorizedRole(
        req,
        res,
        ['ADMIN', 'WAREHOUSE_KEEPER', 'PRODUCTION_MANAGER'],
        'اصلاح ردیف‌های تکراری موجودی انبار'
      )
    ) {
      return;
    }

    if (!isDatabaseUrlConfigured()) {
      return res.json({
        success: true,
        message: 'در حالت غیرپایگاه‌داده‌ای نیازی به اصلاح ردیف‌های تکراری دیتابیس نیست.',
        data: { deletedGhostRows: [], reconciledCoils: [], beforeTotalKg: 0, afterTotalKg: 0 },
      });
    }

    const prisma = getPrismaClient();
    const result = await prisma.$transaction(async (tx: any) => {
      const [allBalances, allPostedTrxs] = await Promise.all([
        tx.stockBalance.findMany({
          include: {
            part: { select: { partNumber: true, name: true } },
            location: { select: { code: true } },
            physicalCoil: { select: { id: true, coilId: true, coilPackNumber: true, remainingWeightKg: true, materialLotId: true } },
          },
        }),
        tx.inventoryTransaction.findMany({
          where: { postingStatus: 'POSTED' },
          select: {
            partId: true,
            warehouseId: true,
            locationId: true,
            materialLotId: true,
            physicalCoilId: true,
            ownership: true,
            contractId: true,
            qualityStatus: true,
            quantitySigned: true,
            weightKgSigned: true,
          },
        }),
      ]);

      const makeBucketKey = (r: any) =>
        [
          r.partId || '',
          r.warehouseId || '',
          r.locationId || '',
          r.materialLotId || '',
          r.physicalCoilId || '',
          r.ownership || 'COMPANY_OWNED',
          r.contractId || '',
          r.qualityStatus || 'AVAILABLE',
        ].join(':::');

      const ledgerByKey = new Map<string, { qty: number; kg: number; txCount: number }>();
      for (const t of allPostedTrxs) {
        const k = makeBucketKey(t);
        const prev = ledgerByKey.get(k) || { qty: 0, kg: 0, txCount: 0 };
        prev.qty += Number(t.quantitySigned || 0);
        prev.kg += Number(t.weightKgSigned || 0);
        prev.txCount += 1;
        ledgerByKey.set(k, prev);
      }

      const beforeTotalKg = allBalances.reduce((s: number, b: any) => s + Number(b.weightKgOnHand || 0), 0);

      // Group balances by physicalCoilId (only for rows tied to a physical coil)
      const byCoilId = new Map<string, any[]>();
      for (const b of allBalances) {
        if (!b.physicalCoilId) continue;
        const arr = byCoilId.get(b.physicalCoilId) || [];
        arr.push(b);
        byCoilId.set(b.physicalCoilId, arr);
      }

      const deletedGhostRows: Array<{
        id: string;
        partCode: string;
        partName: string;
        coilId: string;
        locationCode: string;
        weightKg: number;
      }> = [];
      const deletedIds = new Set<string>();

      for (const [coilId, coilRows] of byCoilId.entries()) {
        if (coilRows.length <= 1) continue;
        const ledgerBackedRows = coilRows.filter(row => {
          const led = ledgerByKey.get(makeBucketKey(row));
          return Boolean(led && led.txCount > 0);
        });
        if (ledgerBackedRows.length === 0) continue;

        for (const row of coilRows) {
          const led = ledgerByKey.get(makeBucketKey(row));
          const hasLedger = Boolean(led && led.txCount > 0);
          if (!hasLedger) {
            await tx.stockBalance.delete({ where: { id: row.id } });
            deletedIds.add(row.id);
            deletedGhostRows.push({
              id: row.id,
              partCode: row.part?.partNumber || row.partId,
              partName: row.part?.name || '',
              coilId: row.physicalCoil?.coilId || coilId,
              locationCode: row.location?.code || 'LOC-DEFAULT',
              weightKg: Number(row.weightKgOnHand || 0),
            });
          }
        }
      }

      // Reconcile PhysicalCoil & MaterialLot remainingWeightKg against surviving StockBalances for affected coils
      const reconciledCoils: Array<{ coilId: string; previousKg: number; reconciledKg: number }> = [];
      for (const [coilId, coilRows] of byCoilId.entries()) {
        const surviving = coilRows.filter(r => !deletedIds.has(r.id));
        const coilMeta = coilRows[0]?.physicalCoil;
        if (!coilMeta) continue;
        const ledgerBacked = surviving.some(r => {
          const led = ledgerByKey.get(makeBucketKey(r));
          return Boolean(led && led.txCount > 0);
        });
        if (!ledgerBacked) continue;
        const trueRemainingKg = Math.max(
          0,
          Math.round(surviving.reduce((s: number, r: any) => s + Number(r.weightKgOnHand || 0), 0) * 1000) / 1000
        );
        const currentCoilKg = Number(coilMeta.remainingWeightKg || 0);
        if (Math.abs(currentCoilKg - trueRemainingKg) > 0.001) {
          await tx.physicalCoil.update({
            where: { id: coilId },
            data: {
              remainingWeightKg: trueRemainingKg,
              physicalStatus: trueRemainingKg <= 0.001 ? 'CONSUMED' : 'PARTIALLY_ISSUED',
              version: { increment: 1 },
            },
          });
          if (coilMeta.materialLotId) {
            await tx.materialLot.update({
              where: { id: coilMeta.materialLotId },
              data: { remainingWeightKg: trueRemainingKg },
            }).catch(() => {});
          }
          reconciledCoils.push({
            coilId: coilMeta.coilId || coilId,
            previousKg: currentCoilKg,
            reconciledKg: trueRemainingKg,
          });
        }
      }

      const remainingBalances = await tx.stockBalance.findMany({ select: { weightKgOnHand: true } });
      const afterTotalKg = remainingBalances.reduce((s: number, b: any) => s + Number(b.weightKgOnHand || 0), 0);

      return {
        deletedGhostRows,
        reconciledCoils,
        beforeTotalKg: Math.round(beforeTotalKg * 1000) / 1000,
        afterTotalKg: Math.round(afterTotalKg * 1000) / 1000,
      };
    });

    const assemblyRepair = await repairMisplacedAssemblyWipBalancesDb();

    invalidateAllApiReadCache();
    return res.json({
      success: true,
      message:
        result.deletedGhostRows.length > 0 || result.reconciledCoils.length > 0 || (assemblyRepair?.relocatedBalancesCount || 0) > 0
          ? `${result.deletedGhostRows.length} ردیف تکراری حذف، ${result.reconciledCoils.length} کلاف تطبیق و ${assemblyRepair?.relocatedBalancesCount || 0} ردیف پای‌کار مونتاژ به انبار WIP منتقل شد.`
          : 'هیچ ردیف تکراری یا مغایرتی در موجودی انبار یافت نشد.',
      data: { ...result, assemblyRepair },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اصلاح ردیف‌های تکراری موجودی انبار',
    });
  }
});

/**
 * 16.9.2. Physical Cycle-Count Reconciliation (Posts Transactional, Idempotent ADJUSTMENT 701/702)
 */
const cycleCountIdempotencyMap = new Map<string, { fingerprint: string; response: any }>();

apiRouter.post('/inventory/reconciliation/count', async (req: Request, res: Response) => {
  try {
    if (
      !assertAuthorizedRole(
        req,
        res,
        ['ADMIN', 'WAREHOUSE_KEEPER', 'PRODUCTION_MANAGER'],
        'ثبت صورتجلسه شمارش فیزیکی و تعدیل انبارگردانی'
      )
    ) {
      return;
    }

    const payload = req.body || {};
    const idempotencyKey =
      String(req.header('idempotency-key') || payload.idempotencyKey || '').trim() || undefined;
    const user = {
      uid: payload.user?.uid || payload.createdByUid || 'USR-WH-01',
      displayName: payload.user?.displayName || payload.createdByName || 'انباردار',
    };

    if (!payload.partId || !payload.warehouseId || payload.countedQty === undefined) {
      return res.status(400).json({
        success: false,
        error: 'شناسه کالا (partId)، انبار (warehouseId) و مقدار شمارش‌شده (countedQty) الزامی هستند.',
      });
    }

    const countFingerprint = JSON.stringify({
      partId: String(payload.partId),
      warehouseId: String(payload.warehouseId),
      locationCode: payload.locationCode ? String(payload.locationCode) : null,
      lotNumber: payload.lotNumber ? String(payload.lotNumber) : null,
      ownership: payload.ownership || null,
      contractId: payload.contractId ? String(payload.contractId) : null,
      countedQty: Number(payload.countedQty),
    });

    if (idempotencyKey && cycleCountIdempotencyMap.has(idempotencyKey)) {
      const prior = cycleCountIdempotencyMap.get(idempotencyKey)!;
      if (prior.fingerprint !== countFingerprint) {
        return res.status(409).json({
          success: false,
          code: 'IDEMPOTENCY_KEY_CONFLICT',
          error: `کلید یکتای شمارش فیزیکی (${idempotencyKey}) قبلاً برای اطلاعات متفاوتی ثبت شده است.`,
        });
      }
      return res.status(200).json({
        ...prior.response,
        idempotentReplay: true,
        message: `درخواست تکراری شمارش فیزیکی به صورت ایمن بازپخش شد (بدون ثبت مجدد).`,
      });
    }

    const currentStock = isDatabaseUrlConfigured()
      ? await queryDetailedStockBalancesFromDb(getPrismaClient(), partsStore)
      : calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);

    const plan = buildCycleCountAdjustmentPlan({
      partId: String(payload.partId),
      warehouseId: String(payload.warehouseId),
      locationCode: payload.locationCode ? String(payload.locationCode) : undefined,
      lotNumber: payload.lotNumber ? String(payload.lotNumber) : undefined,
      ownership: payload.ownership,
      contractId: payload.contractId ? String(payload.contractId) : undefined,
      contractNumber: payload.contractNumber ? String(payload.contractNumber) : undefined,
      countedQty: Number(payload.countedQty),
      countedWeightKg:
        payload.countedWeightKg !== undefined ? Number(payload.countedWeightKg) : undefined,
      reason: String(payload.reason || payload.adjustmentReason || ''),
      referenceNumber: payload.referenceNumber ? String(payload.referenceNumber) : undefined,
      idempotencyKey,
      user,
      balances: currentStock.balances,
      parts: partsStore,
      warehouses: warehousesStore,
      coils: physicalCoilsStore,
    });

    if (!plan.ok) {
      return res.status(plan.statusCode).json({
        success: false,
        error: plan.error,
      });
    }

    if (plan.noVariance) {
      const noVarResp = {
        success: true,
        idempotentReplay: false,
        noVariance: true,
        bookPhysicalQty: plan.bookPhysicalQty,
        countedQty: plan.countedQty,
        varianceQty: 0,
        message: plan.message,
      };
      if (idempotencyKey) {
        cycleCountIdempotencyMap.set(idempotencyKey, { fingerprint: countFingerprint, response: noVarResp });
      }
      return res.status(200).json(noVarResp);
    }

    const adjDoc = plan.adjustmentDocument;

    if (isDatabaseUrlConfigured()) {
      const dbResult = await postDocumentInDbTransaction(adjDoc, user, {
        idempotencyKey,
        excludeDocumentNumberFromFingerprint: true,
      });
      if (!dbResult.success) {
        return res.status(dbResult.statusCode || 409).json({
          success: false,
          error: dbResult.error || 'ثبت سند تعدیل انبارگردانی در PostgreSQL ناموفق بود.',
          code: dbResult.errorCode,
        });
      }
      if (dbResult.idempotentReplay) {
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          noVariance: false,
          bookPhysicalQty: plan.bookPhysicalQty,
          countedQty: plan.countedQty,
          varianceQty: plan.varianceQty,
          data: dbResult.postedDocument || adjDoc,
          message: `درخواست تکراری تعدیل شمارش فیزیکی به صورت ایمن بازپخش شد.`,
        });
      }
      if (dbResult.dbDocumentId) adjDoc.id = dbResult.dbDocumentId;
      if (dbResult.dbDocumentNumber) adjDoc.documentNumber = dbResult.dbDocumentNumber;
      inventoryDocsStore.unshift(adjDoc);
      applyPostedDocumentSideEffects(adjDoc);
      await persistInventoryAppState().catch(() => {});
      const dbSuccessResp = {
        success: true,
        idempotentReplay: false,
        noVariance: false,
        bookPhysicalQty: plan.bookPhysicalQty,
        countedQty: plan.countedQty,
        varianceQty: plan.varianceQty,
        varianceWeightKg: plan.varianceWeightKg,
        data: adjDoc,
        message: `صورتجلسه شمارش فیزیکی ثبت شد و سند تعدیل «${adjDoc.documentNumber}» (${plan.varianceQty >= 0 ? '+' : ''}${plan.varianceQty}) در کاردکس قطعی گردید.`,
      };
      if (idempotencyKey) {
        cycleCountIdempotencyMap.set(idempotencyKey, { fingerprint: countFingerprint, response: dbSuccessResp });
      }
      return res.status(201).json(dbSuccessResp);
    }

    const prevReservations = JSON.parse(JSON.stringify(reservationsStore)) as InventoryReservation[];
    const postRes = atomicPostDocument(
      adjDoc,
      inventoryDocsStore,
      reservationsStore,
      partsStore,
      user,
      serverQcHoldStore
    );
    if (!postRes.success) {
      reservationsStore.splice(0, reservationsStore.length, ...prevReservations);
      return res.status(400).json({ success: false, error: postRes.error });
    }

    inventoryDocsStore.unshift(adjDoc);
    if (postRes.auditRecord) auditLogsStore.unshift(postRes.auditRecord);
    applyPostedDocumentSideEffects(adjDoc);
    await persistInventoryAppState();

    const fallbackSuccessResp = {
      success: true,
      idempotentReplay: false,
      noVariance: false,
      bookPhysicalQty: plan.bookPhysicalQty,
      countedQty: plan.countedQty,
      varianceQty: plan.varianceQty,
      varianceWeightKg: plan.varianceWeightKg,
      data: adjDoc,
      message: `صورتجلسه شمارش فیزیکی ثبت شد و سند تعدیل «${adjDoc.documentNumber}» (${plan.varianceQty >= 0 ? '+' : ''}${plan.varianceQty}) در کاردکس قطعی گردید.`,
    };
    if (idempotencyKey) {
      cycleCountIdempotencyMap.set(idempotencyKey, { fingerprint: countFingerprint, response: fallbackSuccessResp });
    }
    return res.status(201).json(fallbackSuccessResp);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت تعدیل شمارش فیزیکی',
    });
  }
});

/**
 * 16.10. Inventory Reservations
 */
apiRouter.get('/inventory/reservations', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const dbReservations = await queryReservationsFromDb(getPrismaClient());
      return res.json({
        success: true,
        source: 'POSTGRESQL_RESERVATIONS',
        count: dbReservations.length,
        data: dbReservations,
      });
    }
    res.json({ success: true, count: reservationsStore.length, data: reservationsStore });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست رزروهای موجودی',
    });
  }
});

apiRouter.post('/inventory/reservations', async (req: Request, res: Response) => {
  try {
    const payload = req.body || {};
    const idempotencyKey =
      String(req.header('idempotency-key') || payload.idempotencyKey || '').trim() || undefined;

    if (!payload.partId || !payload.warehouseId || !payload.quantity) {
      return res.status(400).json({ success: false, error: 'قطعه، انبار و مقدار رزرو الزامی هستند.' });
    }

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const dbRes = await createReservationInDbTransaction(prisma, {
        partId: payload.partId,
        partCode: payload.partCode,
        warehouseId: payload.warehouseId,
        locationCode: payload.locationCode,
        lotNumber: payload.lotNumber,
        physicalCoilId: payload.physicalCoilId,
        ownership: payload.ownership,
        contractId: payload.contractId,
        reservedFor: payload.reservedFor,
        referenceType: payload.referenceType,
        referenceNumber: payload.referenceNumber,
        quantity: Number(payload.quantity),
        validUntil: payload.validUntil,
        notes: payload.notes,
        idempotencyKey,
        user: payload.user,
      });

      if (!dbRes.success || !dbRes.reservation) {
        return res.status(dbRes.statusCode || 409).json({
          success: false,
          error: dbRes.error || 'ثبت رزرو موجودی در PostgreSQL ناموفق بود.',
          code: dbRes.errorCode,
        });
      }

      if (dbRes.idempotentReplay) {
        return res.status(200).json({
          success: true,
          idempotentReplay: true,
          message: 'درخواست تکراری رزرو موجودی به صورت ایمن بازپخش شد.',
          data: dbRes.reservation,
        });
      }

      reservationsStore.unshift(dbRes.reservation);
      await persistInventoryAppState().catch(err => {
        console.warn('Inventory app-state snapshot warning after reservation create:', err?.message || err);
      });
      return res.status(201).json({
        success: true,
        message: 'رزرو موجودی با موفقیت ثبت شد.',
        data: dbRes.reservation,
      });
    }

    const part = partsStore.find(p => p.id === payload.partId);
    if (!part) {
      return res.status(404).json({ success: false, error: 'قطعه مورد نظر یافت نشد.' });
    }

    const warehouse = warehousesStore.find(w => w.id === payload.warehouseId);
    const qty = Number(payload.quantity);
    const weightPerUnit = part.weightPerUnitKg || 1;
    const weightKg = part.unit === 'KG' ? qty : Number((qty * weightPerUnit).toFixed(3));

    // Verify stock availability before reserving (strictly honoring active QC holds)
    const { balances } = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);
    const matching = balances.filter(b => b.partId === part.id && b.warehouseId === payload.warehouseId);
    const available = matching.reduce((sum, b) => sum + b.availableQty, 0);

    if (qty > available) {
      return res.status(400).json({
        success: false,
        error: `موجودی آزاد جهت رزرو ناکافی است. موجودی آزاد: ${available} ${part.unit}، درخواست رزرو: ${qty} ${part.unit}`,
      });
    }

    const newRes: InventoryReservation = {
      id: `RES-${Date.now()}`,
      reservationNumber: `RES-1403-${Math.floor(100 + Math.random() * 900)}`,
      partId: part.id,
      partCode: part.code,
      partName: part.name,
      warehouseId: payload.warehouseId,
      warehouseName: warehouse ? warehouse.name : payload.warehouseId,
      lotNumber: payload.lotNumber,
      ownership: payload.ownership || 'SAPCO_SUPPLIER_OWNED',
      reservedFor: payload.reservedFor || 'تخصیص خط تولید',
      quantity: qty,
      quantityKg: weightKg,
      unit: part.unit,
      status: 'ACTIVE',
      validUntil: payload.validUntil,
      createdAt: new Date().toISOString(),
    };

    reservationsStore.unshift(newRes);
    await persistInventoryAppState();
    res.status(201).json({ success: true, message: 'رزرو موجودی با موفقیت ثبت شد.', data: newRes });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت رزرو موجودی',
    });
  }
});

apiRouter.post('/inventory/reservations/:id/release', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const dbRel = await releaseReservationInDbTransaction(prisma, id, {
        idempotencyKey,
        user: req.body?.user,
      });

      if (!dbRel.success || !dbRel.reservation) {
        return res.status(dbRel.statusCode || 409).json({
          success: false,
          error: dbRel.error || 'آزادسازی رزرو در PostgreSQL ناموفق بود.',
          code: dbRel.errorCode,
        });
      }

      const memIdx = reservationsStore.findIndex(
        r => r.id === id || r.reservationNumber === id || r.id === dbRel.reservation!.id
      );
      if (memIdx >= 0) {
        reservationsStore[memIdx].status = 'RELEASED';
      }

      await persistInventoryAppState().catch(err => {
        console.warn('Inventory app-state snapshot warning after reservation release:', err?.message || err);
      });

      return res.status(200).json({
        success: true,
        idempotentReplay: Boolean(dbRel.idempotentReplay),
        message: 'رزرو با موفقیت آزاد گردید و به موجودی قابل استفاده بازگشت.',
        data: dbRel.reservation,
      });
    }

    const resIndex = reservationsStore.findIndex(r => r.id === id);
    if (resIndex === -1) {
      return res.status(404).json({ success: false, error: 'سند رزرو یافت نشد.' });
    }

    reservationsStore[resIndex].status = 'RELEASED';
    await persistInventoryAppState();
    res.json({ success: true, message: 'رزرو با موفقیت آزاد گردید و به موجودی قابل استفاده بازگشت.', data: reservationsStore[resIndex] });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در آزادسازی رزرو موجودی',
    });
  }
});

/**
 * 16.11. SAPCO Account & Consignment Movement Ledger
 */
apiRouter.get('/inventory/sapco-account', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const { contracts, ledgerEntries } = await queryContractsAndSapcoAccountFromDb(getPrismaClient());
      return res.json({
        success: true,
        source: 'POSTGRESQL_CONTRACTS_AND_LEDGER',
        data: {
          contracts,
          ledger: ledgerEntries,
        },
        contracts,
        ledger: ledgerEntries,
      });
    }

    const { contractsWithBalances, ledgerEntries } = calculateSapcoContractLedger(contractsStore, inventoryDocsStore);
    res.json({
      success: true,
      data: {
        contracts: contractsWithBalances,
        ledger: ledgerEntries,
      },
      contracts: contractsWithBalances,
      ledger: ledgerEntries,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه حسابداری امانی ساپکو',
    });
  }
});

/**
 * 16.11.1. Contracts & Commitments Management (CRUD, Customer Materials & Product Delivery Commitments)
 */
apiRouter.get('/inventory/contracts', async (req: Request, res: Response) => {
  try {
    const { search, customerName, status, contractType } = req.query;

    let list: SapcoContract[];
    if (isDatabaseUrlConfigured()) {
      const { contracts } = await queryContractsAndSapcoAccountFromDb(getPrismaClient());
      list = contracts;
    } else {
      const { contractsWithBalances } = calculateSapcoContractLedger(contractsStore, inventoryDocsStore);
      list = contractsWithBalances.map(c => {
        const connectedCoils = physicalCoilsStore
          .filter(coil => (coil.allocations || []).some(a => a.contractId === c.id || a.contractNumber === c.contractNumber))
          .map(coil => {
            const alloc = (coil.allocations || []).find(a => a.contractId === c.id || a.contractNumber === c.contractNumber);
            return {
              coilId: coil.coilId,
              coilPackNumber: coil.coilPackNumber,
              allocatedWeightKg: alloc?.allocatedWeightKg || coil.remainingWeightKg,
              remainingWeightKg: coil.remainingWeightKg,
              thicknessMm: coil.thicknessMm,
              widthMm: coil.widthMm,
              materialGrade: coil.materialGrade,
              warehouseName: coil.warehouseName,
            };
          });

        return {
          ...c,
          coils: connectedCoils.length > 0 ? connectedCoils : (c.coils || []),
        };
      });
    }

    if (customerName && typeof customerName === 'string' && customerName !== 'ALL') {
      list = list.filter(c => c.customerName && c.customerName.includes(customerName));
    }
    if (status && typeof status === 'string' && status !== 'ALL') {
      list = list.filter(c => c.status === status);
    }
    if (contractType && typeof contractType === 'string' && contractType !== 'ALL') {
      list = list.filter(c => c.contractType === contractType);
    }
    if (search && typeof search === 'string' && search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(c =>
        c.contractNumber.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        (c.customerName && c.customerName.toLowerCase().includes(q)) ||
        (c.materialGrade && c.materialGrade.toLowerCase().includes(q)) ||
        (c.notes && c.notes.toLowerCase().includes(q))
      );
    }

    res.json({
      success: true,
      count: list.length,
      data: list,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست قراردادها',
    });
  }
});

apiRouter.post('/inventory/contracts', async (req: Request, res: Response) => {
  try {
    const payload = req.body;
    if (!payload.contractNumber || !payload.title) {
      return res.status(400).json({
        success: false,
        error: 'شماره قرارداد و عنوان قرارداد الزامی هستند.',
      });
    }

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const dbExists = await prisma.materialContract.findFirst({
        where: { contractNumber: payload.contractNumber.trim() },
      });
      if (dbExists) {
        return res.status(400).json({
          success: false,
          error: `قرارداد با شماره «${payload.contractNumber}» قبلاً در پایگاه داده ثبت شده است.`,
        });
      }
    } else {
      const exists = contractsStore.find(c => c.contractNumber.trim().toLowerCase() === payload.contractNumber.trim().toLowerCase());
      if (exists) {
        return res.status(400).json({
          success: false,
          error: `قرارداد با شماره «${payload.contractNumber}» قبلاً در سیستم ثبت شده است.`,
        });
      }
    }

    const newId = payload.id || `CNT-${Date.now()}`;
    const newContract: SapcoContract = {
      id: newId,
      contractNumber: payload.contractNumber.trim(),
      title: payload.title.trim(),
      customerName: payload.customerName || 'شرکت ساپکو',
      contractType: payload.contractType || 'HYBRID',
      ownership: payload.ownership || 'SAPCO_SUPPLIER_OWNED',
      materialGrade: payload.materialGrade || 'DC04',
      allocatedWeightKg: Number(payload.allocatedWeightKg) || 0,
      openingBalanceKg: Number(payload.openingBalanceKg) || 0,
      totalReceivedKg: 0,
      totalConsumedKg: 0,
      closingBalanceKg: Number(payload.openingBalanceKg) || 0,
      associatedPartCodes: Array.isArray(payload.associatedPartCodes) ? payload.associatedPartCodes : [],
      status: payload.status || 'ACTIVE',
      startDate: payload.startDate || new Date().toISOString(),
      endDate: payload.endDate || new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString(),
      notes: payload.notes || '',
      commercialLines: Array.isArray(payload.commercialLines) ? payload.commercialLines : [],
      coils: Array.isArray(payload.coils) ? payload.coils : [],
    };

    if (isDatabaseUrlConfigured()) {
      const syncRes = await syncContractsToPostgres([newContract]);
      if (syncRes.error) {
        return res.status(500).json({
          success: false,
          error: `ثبت قرارداد در PostgreSQL ناموفق بود: ${syncRes.error}`,
        });
      }
    }

    contractsStore.unshift(newContract);

    // If coils were specified for allocation, link them in physicalCoilsStore
    if (Array.isArray(payload.coils) && payload.coils.length > 0) {
      for (const coilAlloc of payload.coils) {
        const physical = physicalCoilsStore.find(c => c.coilId === coilAlloc.coilId || c.id === coilAlloc.coilId);
        if (physical) {
          if (!physical.allocations) physical.allocations = [];
          const existingAllocIdx = physical.allocations.findIndex(a => a.contractId === newId || a.contractNumber === newContract.contractNumber);
          const allocEntry: ContractCoilAllocation = {
            id: `ALLOC-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            contractId: newId,
            contractNumber: newContract.contractNumber,
            coilId: physical.id,
            allocatedWeightKg: Number(coilAlloc.allocatedWeightKg) || physical.remainingWeightKg,
            ownership: newContract.ownership || 'SAPCO_SUPPLIER_OWNED',
            notes: 'تخصیص در زمان ثبت اولیه قرارداد',
          };
          if (existingAllocIdx >= 0) {
            physical.allocations[existingAllocIdx] = allocEntry;
          } else {
            physical.allocations.push(allocEntry);
          }
        }
      }
    }

    // Record Audit Log
    auditLogsStore.unshift({
      id: `AUD-${Date.now()}`,
      action: 'CONTRACT_CREATE',
      entityName: 'MaterialContract',
      entityId: newContract.contractNumber,
      user: {
        uid: payload.createdByUid || 'USR-OP',
        displayName: payload.createdByName || 'کارشناس بازرگانی و قراردادها',
      },
      details: `ثبت قرارداد جدید با طرف حساب «${newContract.customerName}» و سهمیه ${newContract.allocatedWeightKg} کیلوگرم`,
      timestamp: new Date().toISOString(),
    });

    await persistInventoryAppState().catch(err => {
      console.warn('Inventory app-state snapshot warning after contract create:', err?.message || err);
    });
    res.status(201).json({
      success: true,
      message: `قرارداد شماره «${newContract.contractNumber}» با موفقیت در سیستم ثبت گردید.`,
      contract: newContract,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت قرارداد جدید',
    });
  }
});

apiRouter.put('/inventory/contracts/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const payload = req.body;

    let contractIndex = contractsStore.findIndex(c => c.id === id || c.contractNumber === id);
    let current = contractIndex >= 0 ? contractsStore[contractIndex] : null;

    if (!current && isDatabaseUrlConfigured()) {
      const { contracts } = await queryContractsAndSapcoAccountFromDb(getPrismaClient());
      current = contracts.find(c => c.id === id || c.contractNumber === id) || null;
    }

    if (!current) {
      return res.status(404).json({ success: false, error: 'قرارداد مورد نظر یافت نشد.' });
    }

    const existingRevisions = Array.isArray(current.revisions) ? [...current.revisions] : [];
    const newAllocatedKg =
      payload.allocatedWeightKg !== undefined ? Number(payload.allocatedWeightKg) : current.allocatedWeightKg;
    const newStatus = payload.status || current.status;

    if (newAllocatedKg !== current.allocatedWeightKg || newStatus !== current.status || payload.revisionReasonFa) {
      existingRevisions.unshift({
        id: `REV-CNT-${Date.now()}`,
        revisionNumber: existingRevisions.length + 1,
        timestamp: new Date().toLocaleString('fa-IR'),
        actor: payload.actor || 'مدیر بازرگانی و قراردادها',
        fieldLabelFa:
          newAllocatedKg !== current.allocatedWeightKg
            ? 'سهمیه وزنی قرارداد (کیلوگرم)'
            : 'وضعیت اجرایی قرارداد',
        oldQty: current.allocatedWeightKg,
        newQty: newAllocatedKg,
        unit: 'کیلوگرم',
        oldStatus: current.status,
        newStatus,
        reasonFa: payload.revisionReasonFa || payload.notes || 'اصلاحیه و بازنگری تیراژ/وضعیت قرارداد',
      });
    }

    const updated: SapcoContract = {
      ...current,
      ...payload,
      id: current.id,
      contractNumber: current.contractNumber, // Prevent altering unique number
      allocatedWeightKg: newAllocatedKg,
      status: newStatus,
      commercialLines: payload.commercialLines || current.commercialLines,
      associatedPartCodes: payload.associatedPartCodes || current.associatedPartCodes,
      revisions: payload.revisions || existingRevisions,
    };

    if (isDatabaseUrlConfigured()) {
      const syncRes = await syncContractsToPostgres([updated]);
      if (syncRes.error) {
        return res.status(500).json({
          success: false,
          error: `به‌روزرسانی قرارداد در PostgreSQL ناموفق بود: ${syncRes.error}`,
        });
      }
    }

    if (contractIndex >= 0) {
      contractsStore[contractIndex] = updated;
    } else {
      contractsStore.unshift(updated);
    }

    await persistInventoryAppState().catch(err => {
      console.warn('Inventory app-state snapshot warning after contract update:', err?.message || err);
    });
    res.json({
      success: true,
      message: `قرارداد شماره «${updated.contractNumber}» به‌روزرسانی شد و در تاریخچه ویرایش‌ها ثبت گردید.`,
      contract: updated,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ویرایش قرارداد',
    });
  }
});

apiRouter.delete('/inventory/contracts/:id', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف یا تعلیق قرارداد')) {
      return;
    }
    const { id } = req.params;

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const dbContract = await prisma.materialContract.findFirst({
        where: { OR: [{ id }, { contractNumber: id }] },
        include: {
          transactions: { take: 1 },
          contractCoilAllocations: { take: 1 },
        },
      });
      if (!dbContract) {
        return res.status(404).json({ success: false, error: 'قرارداد در پایگاه داده یافت نشد.' });
      }
      const hasLedgerTx =
        dbContract.transactions.length > 0 ||
        dbContract.contractCoilAllocations.length > 0 ||
        Number(dbContract.receivedWeightKg || 0) > 0;

      if (hasLedgerTx) {
        await prisma.materialContract.update({
          where: { id: dbContract.id },
          data: { status: 'SUSPENDED' as any },
        });
        const memContract = contractsStore.find(
          c => c.id === dbContract.id || c.contractNumber === dbContract.contractNumber
        );
        if (memContract) memContract.status = 'SUSPENDED';
        await persistInventoryAppState().catch(() => {});
        return res.json({
          success: true,
          message: `قرارداد «${dbContract.contractNumber}» به دلیل داشتن گردش کاردکس قطعی، به وضعیت «تعلیق» تغییر یافت و سوابق آن حفظ شد.`,
          contract: memContract || { id: dbContract.id, contractNumber: dbContract.contractNumber, status: 'SUSPENDED' },
        });
      }

      await prisma.materialContract.delete({ where: { id: dbContract.id } });
      contractsStore = contractsStore.filter(
        c => c.id !== dbContract.id && c.contractNumber !== dbContract.contractNumber
      );
      await persistInventoryAppState().catch(() => {});
      return res.json({
        success: true,
        message: `قرارداد «${dbContract.contractNumber}» با موفقیت حذف گردید.`,
      });
    }

    const contract = contractsStore.find(c => c.id === id || c.contractNumber === id);
    if (!contract) {
      return res.status(404).json({ success: false, error: 'قرارداد یافت نشد.' });
    }

    // Check if posted documents reference this contract
    const hasMovements = inventoryDocsStore.some(
      d => d.postingStatus === 'POSTED' && (d.contractId === contract.id || d.contractNumber === contract.contractNumber)
    );

    if (hasMovements) {
      // Soft-cancel instead of hard delete to preserve Kardex integrity
      contract.status = 'SUSPENDED';
      await persistInventoryAppState();
      return res.json({
        success: true,
        message: `قرارداد «${contract.contractNumber}» به دلیل داشتن گردش کاردکس قطعی، به وضعیت «تعلیق» تغییر یافت و سوابق آن حفظ شد.`,
        contract,
      });
    }

    contractsStore = contractsStore.filter(c => c.id !== contract.id);
    await persistInventoryAppState();
    res.json({
      success: true,
      message: `قرارداد «${contract.contractNumber}» با موفقیت حذف گردید.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در حذف قرارداد',
    });
  }
});

apiRouter.post('/inventory/contracts/:id/allocate-coil', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { coilId, allocatedWeightKg, notes, user } = req.body || {};
    const idempotencyKey =
      (typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : req.body?.idempotencyKey || ''
      ).trim() || undefined;

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      let resolvedWeight = Number(allocatedWeightKg);
      if (!Number.isFinite(resolvedWeight) || resolvedWeight <= 0) {
        const dbCoil = await prisma.physicalCoil.findFirst({
          where: {
            OR: [{ id: String(coilId || '') }, { coilId: String(coilId || '') }, { coilPackNumber: String(coilId || '') }],
          },
        });
        if (!dbCoil) {
          return res.status(404).json({ success: false, error: 'کلاف فیزیکی مورد نظر در پایگاه داده یافت نشد.' });
        }
        resolvedWeight = Number(dbCoil.remainingWeightKg);
      }

      const dbRes = await reallocatePhysicalCoilContractsInDbTransaction(prisma, {
        coilIdOrCode: String(coilId || ''),
        mode: 'UPSERT_SINGLE_CONTRACT',
        singleContractId: id,
        singleAllocatedWeightKg: resolvedWeight,
        singleNotes: notes,
        idempotencyKey,
        user: {
          uid: user?.uid || 'USR-INV',
          displayName: user?.displayName || 'کاربر انبار و قراردادها',
        },
      });

      if (!dbRes.success) {
        return res.status(dbRes.statusCode || 409).json({
          success: false,
          code: dbRes.errorCode,
          error: dbRes.error || 'خطا در تخصیص کلاف به قرارداد در PostgreSQL',
        });
      }

      const memCoil = physicalCoilsStore.find(
        c => c.id === coilId || c.coilId === coilId || (dbRes.coil && c.coilId === dbRes.coil.coilId)
      );
      if (memCoil && dbRes.normalizedAllocations) {
        memCoil.allocations = dbRes.normalizedAllocations.map(a => ({
          id: a.id,
          contractId: a.contractId,
          contractNumber: a.contractNumber,
          coilId: memCoil.id,
          allocatedWeightKg: a.allocatedWeightKg,
          ownership: memCoil.ownership,
          notes: a.notes,
        }));
      }

      return res.status(200).json({
        success: true,
        idempotentReplay: Boolean(dbRes.idempotentReplay),
        message: `مقدار ${resolvedWeight} کیلوگرم از کلاف «${dbRes.coil?.coilId || coilId}» به قرارداد تخصیص یافت.`,
        coil: memCoil || dbRes.coil,
        allocations: dbRes.normalizedAllocations,
        documentNumber: dbRes.dbDocumentNumber,
      });
    }

    const contract = contractsStore.find(c => c.id === id || c.contractNumber === id);
    if (!contract) {
      return res.status(404).json({ success: false, error: 'قرارداد مورد نظر یافت نشد.' });
    }

    const coil = physicalCoilsStore.find(c => c.id === coilId || c.coilId === coilId);
    if (!coil) {
      return res.status(404).json({ success: false, error: 'کلاف فیزیکی مورد نظر یافت نشد.' });
    }

    const weight = Number(allocatedWeightKg) || coil.remainingWeightKg;
    if (weight <= 0 || weight > coil.originalWeightKg) {
      return res.status(400).json({
        success: false,
        error: `وزن تخصیصی باید بین ۱ تا ${coil.originalWeightKg} کیلوگرم باشد.`,
      });
    }

    if (!coil.allocations) coil.allocations = [];
    const existingIdx = coil.allocations.findIndex(a => a.contractId === contract.id || a.contractNumber === contract.contractNumber);

    const allocRecord: ContractCoilAllocation = {
      id: `ALLOC-${Date.now()}`,
      contractId: contract.id,
      contractNumber: contract.contractNumber,
      coilId: coil.id,
      allocatedWeightKg: weight,
      ownership: contract.ownership || coil.ownership,
      notes: notes || `تخصیص کلاف ${coil.coilId} به قرارداد ${contract.contractNumber}`,
    };

    if (existingIdx >= 0) {
      coil.allocations[existingIdx] = allocRecord;
    } else {
      coil.allocations.push(allocRecord);
    }

    await persistInventoryAppState();
    res.json({
      success: true,
      message: `مقدار ${weight} کیلوگرم از کلاف «${coil.coilId}» (پکینگ: ${coil.coilPackNumber}) به قرارداد «${contract.contractNumber}» تخصیص یافت.`,
      coil,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تخصیص کلاف به قرارداد',
    });
  }
});

/**
 * 16.12. Audit Logs
 */
/**
 * POST /api/inventory/material-issues
 * Transfer a non-coil raw material/consumable from warehouse stock to a released
 * manufacturing operation's WIP staging location. The component remains its own
 * inventory item; this does not change the manufactured part's WIP quantity.
 */
/**
 * GET /api/inventory/material-issue-options
 * Lists eligible non-coil stock, released operation targets and WIP staging locations.
 */
apiRouter.get('/inventory/material-issue-options', async (_req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const data = getFallbackMaterialIssueOptions(
        partsStore,
        inventoryDocsStore,
        reservationsStore,
        warehousesStore,
        operatorsStore,
      );
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', data });
    }
    const prisma = getPrismaClient();
    const [stockBalances, operations, warehouses, users] = await Promise.all([
      prisma.stockBalance.findMany({
        where: {
          quantityAvailable: { gt: 0 },
          qualityStatus: 'AVAILABLE',
          physicalCoilId: null,
          part: { active: true, category: { in: ['RAW_MATERIAL', 'CONSUMABLE'] } },
        },
        include: {
          part: { include: { unit: true } },
          warehouse: { select: { id: true, code: true, name: true } },
          location: { select: { id: true, code: true } },
          materialLot: { select: { id: true, lotNumber: true } },
        },
        orderBy: [{ part: { partNumber: 'asc' } }, { updatedAt: 'asc' }],
      }),
      prisma.productionOperation.findMany({
        where: { manufacturingOrder: { status: { in: ['RELEASED', 'IN_PROGRESS'] } } },
        include: {
          manufacturingOrder: { include: { part: { select: { partNumber: true, name: true } } } },
          operation: { select: { code: true, name: true, processType: true } },
          wipExecutionLink: { select: { id: true, wipOperationId: true } },
        },
        orderBy: [{ manufacturingOrder: { moNumber: 'asc' } }, { stepNumber: 'asc' }],
      }),
      prisma.warehouse.findMany({
        where: { active: true, type: 'WIP' },
        include: { locations: { where: { active: true }, select: { id: true, code: true } } },
        orderBy: { code: 'asc' },
      }),
      prisma.user.findMany({
        select: { id: true, fullName: true, personnelCode: true, username: true, active: true },
        orderBy: [{ active: 'desc' }, { fullName: 'asc' }],
      }),
    ]);
    return res.json({
      success: true,
      data: {
        stockBalances,
        operations,
        warehouses,
        users,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در دریافت گزینه‌های حواله مواد.' });
  }
});

apiRouter.post('/inventory/material-issues', async (req: Request, res: Response) => {
  if (!isDatabaseUrlConfigured()) {
    try {
      const issueRequestKey = String(req.body?.issueRequestKey || req.header('Idempotency-Key') || '').trim();
      const result = postFallbackMaterialIssue(
        { ...(req.body || {}), issueRequestKey },
        partsStore,
        inventoryDocsStore,
        reservationsStore,
        warehousesStore,
        operatorsStore,
        transactionsStore,
        auditLogsStore,
      );
      await persistInventoryAppState();
      await persistProductionWipState();
      return res.status(result.replayed ? 200 : 201).json({
        success: true,
        replayed: result.replayed,
        data: result.document,
        message: result.replayed ? 'این حواله قبلاً ثبت شده بود و تکرار نشد.' : `حواله ${result.document.documentNumber} به پای‌کار عملیات ثبت شد.`,
      });
    } catch (error: any) {
      return res.status(error?.statusCode || 400).json({ success: false, error: error instanceof Error ? error.message : 'خطا در ثبت حواله مواد.' });
    }
  }

  const payload = req.body || {};
  const issueRequestKey = String(payload.issueRequestKey || req.header('Idempotency-Key') || '').trim();
  if (issueRequestKey.length < 8 || issueRequestKey.length > 160) {
    return res.status(400).json({ success: false, error: 'شناسه یکتای درخواست حواله (Idempotency-Key) معتبر نیست.' });
  }

  const sourceStockBalanceId = String(payload.sourceStockBalanceId || '').trim();
  const productionOperationId = String(payload.productionOperationId || '').trim();
  const targetWarehouseId = String(payload.targetWarehouseId || '').trim();
  const targetLocationId = String(payload.targetLocationId || '').trim();
  const createdByUserId = String(payload.createdByUserId || '').trim();
  const quantity = Number(payload.quantity);
  const suppliedWeightKg = payload.weightKg === undefined || payload.weightKg === null || payload.weightKg === ''
    ? null : Number(payload.weightKg);

  if (!sourceStockBalanceId || !productionOperationId || !targetWarehouseId || !targetLocationId ||
      !Number.isFinite(quantity) || quantity <= 0 ||
      (suppliedWeightKg !== null && (!Number.isFinite(suppliedWeightKg) || suppliedWeightKg < 0))) {
    return res.status(400).json({ success: false, error: 'موجودی مبدا، عملیات تولید، انبار و موقعیت مقصد و مقدار معتبر الزامی هستند.' });
  }

  const prisma = getPrismaClient();
  const fingerprint = JSON.stringify({
    sourceStockBalanceId, productionOperationId, targetWarehouseId, targetLocationId,
    quantity, weightKg: suppliedWeightKg,
  });
  const now = new Date();

  try {
    const result = await prisma.$transaction(async (tx: any) => {
      const prior = await tx.inventoryDocument.findUnique({
        where: { issueRequestKey },
        include: { lines: true, transactions: true },
      });
      if (prior) {
        if (prior.issueRequestFingerprint !== fingerprint) {
          const conflict: any = new Error('این شناسه درخواست قبلاً با اطلاعات متفاوت استفاده شده است.');
          conflict.statusCode = 409;
          throw conflict;
        }
        return { document: prior, replayed: true };
      }

      const source = await tx.stockBalance.findUnique({
        where: { id: sourceStockBalanceId },
        include: { part: { include: { unit: true } }, warehouse: true },
      });
      if (!source) {
        const missing: any = new Error('ردیف موجودی مبدا در PostgreSQL یافت نشد.');
        missing.statusCode = 404;
        throw missing;
      }
      if (source.physicalCoilId) {
        const invalid: any = new Error('این مسیر مخصوص مواد غیرکلافی است؛ برای کلاف از حواله کلاف استفاده کنید.');
        invalid.statusCode = 400;
        throw invalid;
      }
      if (!source.part.active || !['RAW_MATERIAL', 'CONSUMABLE'].includes(source.part.category)) {
        const invalid: any = new Error('فقط اقلام فعال از گروه مواد اولیه یا مواد مصرفی قابل حواله در این مسیر هستند.');
        invalid.statusCode = 400;
        throw invalid;
      }
      if (source.qualityStatus !== 'AVAILABLE') {
        const invalid: any = new Error('فقط موجودی با وضعیت کیفی AVAILABLE قابل حواله است.');
        invalid.statusCode = 409;
        throw invalid;
      }

      const operation = await tx.productionOperation.findUnique({
        where: { id: productionOperationId },
        include: { manufacturingOrder: { include: { part: true } } },
      });
      if (!operation || !['PLANNED', 'RELEASED', 'IN_PROGRESS'].includes(operation.manufacturingOrder.status)) {
        const invalid: any = new Error('عملیات باید متعلق به یک دستور ساخت صادرشده یا در حال تولید باشد.');
        invalid.statusCode = 409;
        throw invalid;
      }

      const targetWarehouse = await tx.warehouse.findUnique({ where: { id: targetWarehouseId } });
      if (!targetWarehouse || !targetWarehouse.active || targetWarehouse.type !== 'WIP') {
        const invalid: any = new Error('انبار مقصد باید یک انبار فعال از نوع WIP باشد.');
        invalid.statusCode = 400;
        throw invalid;
      }
      const targetLocation = await tx.warehouseLocation.findFirst({
        where: { id: targetLocationId, warehouseId: targetWarehouse.id, active: true },
      });
      if (!targetLocation) {
        const invalid: any = new Error('موقعیت مقصد در انبار WIP انتخاب‌شده وجود ندارد یا غیرفعال است.');
        invalid.statusCode = 400;
        throw invalid;
      }
      if (source.warehouseId === targetWarehouse.id && source.locationId === targetLocation.id) {
        const invalid: any = new Error('انبار و موقعیت مبدا و مقصد نمی‌توانند یکسان باشند.');
        invalid.statusCode = 400;
        throw invalid;
      }

      if (source.part.unitId !== source.part.unit.id) {
        throw new Error('واحد پایه قلم در اطلاعات موجودی ناسازگار است.');
      }
      if (payload.unitId && payload.unitId !== source.part.unitId) {
        const invalid: any = new Error('واحد حواله باید با واحد پایه قلم یکسان باشد.');
        invalid.statusCode = 400;
        throw invalid;
      }
      const weightKg = suppliedWeightKg === null
        ? (source.part.unit.code === 'KG' ? quantity : 0)
        : suppliedWeightKg;

      const availableQty = Number(source.quantityAvailable);
      const availableKg = Number(source.weightKgAvailable);
      if (availableQty + 1e-9 < quantity || availableKg + 1e-9 < weightKg) {
        const insufficient: any = new Error(`موجودی آزاد کافی نیست. مقدار آزاد: ${availableQty} ${source.part.unit.symbol}، وزن آزاد: ${availableKg} kg.`);
        insufficient.statusCode = 409;
        throw insufficient;
      }

      const user = await resolvePostingUser(tx, createdByUserId);

      const documentNumber = `ISS-MAT-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
      const document = await tx.inventoryDocument.create({
        data: {
          documentNumber,
          documentType: 'WIP_TRANSFER',
          documentDate: now,
          documentStatus: 'CONFIRMED',
          postingStatus: 'POSTED',
          warehouseId: source.warehouseId,
          targetWarehouseId: targetWarehouse.id,
          referenceType: 'MANUFACTURING_ORDER',
          referenceNumber: operation.manufacturingOrder.moNumber,
          createdByUserId: user.id,
          postedByUserId: user.id,
          postedAt: now,
          issueRequestKey,
          issueRequestFingerprint: fingerprint,
          notes: String(payload.notes || `حواله ماده ${source.part.partNumber} به عملیات ${operation.stepNumber} دستور ${operation.manufacturingOrder.moNumber}`),
        },
      });

      const line = await tx.inventoryDocumentLine.create({
        data: {
          documentId: document.id,
          lineNumber: 1,
          partId: source.partId,
          materialLotId: source.materialLotId,
          productionOperationId: operation.id,
          locationId: source.locationId,
          targetLocationId: targetLocation.id,
          quantity,
          unitId: source.part.unitId,
          weightKg,
          ownership: source.ownership,
          contractId: source.contractId,
          contractNumber: source.contractNumber,
          qualityStatus: 'AVAILABLE',
          notes: String(payload.notes || ''),
        },
      });

      // Conditional decrement prevents two concurrent issues from consuming the same free stock.
      const sourceUpdate = await tx.stockBalance.updateMany({
        where: { id: source.id, quantityAvailable: { gte: quantity }, weightKgAvailable: { gte: weightKg } },
        data: {
          quantityOnHand: { decrement: quantity },
          quantityAvailable: { decrement: quantity },
          weightKgOnHand: { decrement: weightKg },
          weightKgAvailable: { decrement: weightKg },
          lastTransactionAt: now,
        },
      });
      if (sourceUpdate.count !== 1) {
        const conflict: any = new Error('موجودی مبدا هم‌زمان تغییر کرده است؛ موجودی را تازه‌سازی و دوباره بررسی کنید.');
        conflict.statusCode = 409;
        throw conflict;
      }

      const targetIdentity = {
        partId: source.partId,
        warehouseId: targetWarehouse.id,
        locationId: targetLocation.id,
        materialLotId: source.materialLotId,
        physicalCoilId: null,
        ownership: source.ownership,
        contractId: source.contractId,
        qualityStatus: 'AVAILABLE',
      };
      const targetBalance = await tx.stockBalance.findFirst({ where: targetIdentity });
      const targetQtyAfter = Number(targetBalance?.quantityOnHand || 0) + quantity;
      const targetKgAfter = Number(targetBalance?.weightKgOnHand || 0) + weightKg;
      if (targetBalance) {
        await tx.stockBalance.update({
          where: { id: targetBalance.id },
          data: {
            quantityOnHand: { increment: quantity },
            quantityAvailable: { increment: quantity },
            weightKgOnHand: { increment: weightKg },
            weightKgAvailable: { increment: weightKg },
            lastTransactionAt: now,
          },
        });
      } else {
        await tx.stockBalance.create({
          data: {
            ...targetIdentity,
            quantityOnHand: quantity,
            quantityReserved: 0,
            quantityAvailable: quantity,
            weightKgOnHand: weightKg,
            weightKgReserved: 0,
            weightKgAvailable: weightKg,
            lastTransactionAt: now,
          },
        });
      }

      const baseTransaction = {
        documentId: document.id,
        documentLineId: line.id,
        partId: source.partId,
        materialLotId: source.materialLotId,
        physicalCoilId: null,
        productionOperationId: operation.id,
        unitId: source.part.unitId,
        quantity,
        weightKg,
        ownership: source.ownership,
        contractId: source.contractId,
        contractNumber: source.contractNumber,
        qualityStatus: 'AVAILABLE',
        transactionDate: now,
        postingStatus: 'POSTED',
        createdByUserId: user.id,
        manufacturingOrderId: operation.manufacturingOrderId,
      };
      await tx.inventoryTransaction.create({
        data: {
          ...baseTransaction,
          transactionNumber: `${documentNumber}-OUT`,
          warehouseId: source.warehouseId,
          locationId: source.locationId,
          transactionType: 'TRANSFER_OUT',
          quantitySigned: -quantity,
          weightKgSigned: -weightKg,
          balanceAfter: Number(source.quantityOnHand) - quantity,
          balanceKgAfter: Number(source.weightKgOnHand) - weightKg,
        },
      });
      await tx.inventoryTransaction.create({
        data: {
          ...baseTransaction,
          transactionNumber: `${documentNumber}-IN`,
          warehouseId: targetWarehouse.id,
          locationId: targetLocation.id,
          transactionType: 'TRANSFER_IN',
          quantitySigned: quantity,
          weightKgSigned: weightKg,
          balanceAfter: targetQtyAfter,
          balanceKgAfter: targetKgAfter,
        },
      });

      return {
        document: await tx.inventoryDocument.findUnique({
          where: { id: document.id },
          include: { lines: true, transactions: true },
        }),
        replayed: false,
      };
    }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 });

    return res.status(result.replayed ? 200 : 201).json({
      success: true,
      replayed: result.replayed,
      message: result.replayed ? 'این حواله قبلاً ثبت شده بود؛ ثبت تکراری انجام نشد.' : 'مواد با موفقیت به محل پای‌کار عملیات منتقل شد.',
      data: result.document,
      producedPartWipChanged: false,
    });
  } catch (error) {
    const statusCode = Number((error as any)?.statusCode) || (/P2002|P2034/.test(String((error as any)?.code || '')) ? 409 : 500);
    return res.status(statusCode).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت حواله ماده به عملیات تولید.',
    });
  }
});

apiRouter.get('/inventory/audit-logs', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const dbLogs = await prisma.auditLog.findMany({
        include: { user: true },
        orderBy: { timestamp: 'desc' },
        take: 250,
      });
      const mapped: AuditRecord[] = dbLogs.map((log: any) => ({
        id: log.id,
        action: log.action,
        entityName: log.entityName,
        entityId: log.entityId,
        user: {
          uid: log.user?.username || log.userId || 'USR-SYSTEM',
          displayName: log.user?.fullName || 'کاربر سیستم',
        },
        details:
          typeof (log.newValues as any)?.auditNote === 'string'
            ? (log.newValues as any).auditNote
            : typeof (log.newValues as any)?.postedDocument?.auditNote === 'string'
            ? (log.newValues as any).postedDocument.auditNote
            : typeof (log.newValues as any)?.draftDocument?.auditNote === 'string'
            ? (log.newValues as any).draftDocument.auditNote
            : `${log.action} on ${log.entityName} (${log.entityId})`,
        timestamp: log.timestamp instanceof Date ? log.timestamp.toISOString() : String(log.timestamp),
      }));
      return res.json({ success: true, source: 'POSTGRESQL_AUDIT_LOGS', count: mapped.length, data: mapped });
    }
    res.json({ success: true, count: auditLogsStore.length, data: auditLogsStore });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لاگ‌های ممیزی',
    });
  }
});

/**
 * 16.13. Physical Coils & Partial-Coil Management
 */
apiRouter.get('/inventory/coils/issue-options', async (_req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const data = getFallbackCoilIssueOptions(partsStore);
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', count: data.length, data });
    }
    const prisma = getPrismaClient();
    const orders = await prisma.manufacturingOrder.findMany({
      where: {
        status: { in: ['PLANNED', 'RELEASED', 'IN_PROGRESS'] },
        operations: { some: { status: { in: ['PENDING', 'READY', 'IN_PROGRESS'] } } },
      },
      include: {
        part: { select: { partNumber: true, name: true, weightNetKg: true, weightGrossKg: true } },
        operations: {
          include: {
            operation: { select: { code: true, name: true, processType: true } },
            plannedMachine: { select: { code: true, name: true } },
          },
          orderBy: { stepNumber: 'asc' },
        },
      },
      orderBy: [{ scheduledEndDate: 'asc' }, { priority: 'desc' }],
    });
    const wipLinks = await prisma.wipManufacturingOrderLink.findMany({
      where: { manufacturingOrderId: { in: orders.map((order: any) => order.id) } },
      select: { manufacturingOrderId: true, wipManufacturingOrderId: true },
    });
    const wipIdByManufacturingOrderId = new Map(
      wipLinks.map((link: any) => [link.manufacturingOrderId, link.wipManufacturingOrderId]),
    );
    const data = orders.map((order: any) => {
      const firstStep = Math.min(...order.operations.map((operation: any) => operation.stepNumber));
      const eligibleOperations = order.operations.filter((operation: any) => operation.status === 'READY' || operation.status === 'IN_PROGRESS' || (operation.status === 'PENDING' && operation.stepNumber === firstStep));
      return {
        id: order.id,
        moNumber: order.moNumber,
        partCode: order.part.partNumber,
        partName: order.part.name,
        weightNetKg: Number(order.part.weightNetKg || 0),
        weightGrossKg: Number(order.part.weightGrossKg || 0),
        wipManufacturingOrderId: wipIdByManufacturingOrderId.get(order.id) || order.id,
        status: order.status,
        operations: eligibleOperations.map((operation: any) => ({
          id: operation.id,
          stepNumber: operation.stepNumber,
          operationCode: operation.operation.code,
          operationName: operation.operation.name,
          processType: operation.operation.processType,
          status: operation.status,
          isFirstOperation: operation.stepNumber === firstStep,
          plannedMachine: operation.plannedMachine ? `${operation.plannedMachine.code} - ${operation.plannedMachine.name}` : null,
        })),
      };
    }).filter((order: any) => order.operations.length > 0);
    res.json({ success: true, source: 'POSTGRESQL_MANUFACTURING_ORDERS_AND_READY_OPERATIONS', count: data.length, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در دریافت گزینه‌های صدور کلاف' });
  }
});

apiRouter.get('/inventory/coils', async (req: Request, res: Response) => {
  try {
    const {
      partId,
      materialGrade,
      thicknessMm,
      thickness,
      warehouseId,
      ownership,
      packNumber,
      coilPackNumber,
      contractId,
      contractNumber,
      qualityStatus,
      physicalStatus,
      search,
    } = req.query;
    let list: PhysicalCoil[];
    if (isDatabaseUrlConfigured()) {
      // Read through to PostgreSQL so a server instance never serves an old coil balance
      // from its process-local cache after another instance posts an issue or return.
      const prisma = getPrismaClient();
      const rows = await prisma.physicalCoil.findMany({
        include: {
          part: { select: { id: true, partNumber: true, name: true } },
          material: { select: { grade: true } },
          warehouse: { select: { id: true, code: true, name: true } },
          warehouseLocation: { select: { code: true } },
          contractAllocations: {
            include: { contract: { select: { id: true, contractNumber: true } } },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { receiptDate: 'asc' },
      });
      list = rows.map((row: any) => {
        const appPart = partsStore.find(part => part.code === row.part?.partNumber);
        return {
          id: row.id,
          coilId: row.coilId,
          coilPackNumber: row.coilPackNumber,
          partId: appPart?.id || row.partId || '',
          partCode: row.part?.partNumber || '',
          partName: row.part?.name || '',
          materialGrade: row.material?.grade || '',
          heatNumber: row.heatNumber || '',
          thicknessMm: Number(row.thicknessMm),
          widthMm: Number(row.widthMm),
          originalWeightKg: Number(row.originalWeightKg),
          remainingWeightKg: Number(row.remainingWeightKg),
          warehouseId: row.warehouse?.code || row.warehouseId,
          warehouseName: row.warehouse?.name || '',
          warehouseLocationCode: row.warehouseLocation?.code || '',
          ownership: row.ownership,
          qualityStatus: row.qualityStatus,
          physicalStatus: row.physicalStatus,
          supplierName: row.supplierName || '',
          receiptDate: row.receiptDate.toISOString(),
          allocations: row.contractAllocations.map((allocation: any) => ({
            contractId: allocation.contractId,
            contractNumber: allocation.contract?.contractNumber || allocation.contractId,
            coilId: row.id,
            allocatedWeightKg: Number(allocation.allocatedWeightKg),
            ownership: allocation.ownership,
            notes: allocation.notes || undefined,
          })),
        } as PhysicalCoil;
      });
    } else {
      list = [...physicalCoilsStore];
    }

    if (partId && typeof partId === 'string' && partId !== 'ALL') {
      list = list.filter(c => c.partId === partId || c.partCode === partId);
    }
    if (materialGrade && typeof materialGrade === 'string' && materialGrade !== 'ALL') {
      list = list.filter(c => c.materialGrade === materialGrade);
    }
    const rawThickness = typeof thicknessMm === 'string' ? thicknessMm : typeof thickness === 'string' ? thickness : undefined;
    if (rawThickness && rawThickness !== 'ALL') {
      const targetThick = Number(rawThickness);
      if (Number.isFinite(targetThick)) {
        list = list.filter(c => Math.abs(Number(c.thicknessMm || 0) - targetThick) < 0.001);
      }
    }
    if (warehouseId && typeof warehouseId === 'string' && warehouseId !== 'ALL') {
      list = list.filter(c => c.warehouseId === warehouseId);
    }
    if (ownership && typeof ownership === 'string' && ownership !== 'ALL') {
      list = list.filter(c => c.ownership === ownership);
    }
    const rawPack = typeof coilPackNumber === 'string' ? coilPackNumber : typeof packNumber === 'string' ? packNumber : undefined;
    if (rawPack && rawPack.trim()) {
      list = list.filter(c => c.coilPackNumber.toLowerCase().includes(rawPack.trim().toLowerCase()));
    }
    if (contractId && typeof contractId === 'string' && contractId !== 'ALL') {
      list = list.filter(c =>
        (c.allocations || []).some(a => a.contractId === contractId || a.contractNumber === contractId)
      );
    }
    if (contractNumber && typeof contractNumber === 'string' && contractNumber !== 'ALL' && contractNumber.trim()) {
      const cntQ = contractNumber.trim().toLowerCase();
      list = list.filter(c =>
        (c.allocations || []).some(a => a.contractNumber && a.contractNumber.toLowerCase().includes(cntQ))
      );
    }
    if (qualityStatus && typeof qualityStatus === 'string' && qualityStatus !== 'ALL') {
      if (qualityStatus === 'QUALITY_HOLD') {
        list = list.filter(c => ['QUARANTINE', 'QUALITY_BLOCKED', 'REJECTED'].includes(c.qualityStatus));
      } else {
        list = list.filter(c => c.qualityStatus === qualityStatus);
      }
    }
    if (physicalStatus && typeof physicalStatus === 'string' && physicalStatus !== 'ALL') {
      list = list.filter(c => c.physicalStatus === physicalStatus);
    }
    if (search && typeof search === 'string' && search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        c =>
          c.coilId.toLowerCase().includes(q) ||
          c.coilPackNumber.toLowerCase().includes(q) ||
          (c.partName && c.partName.toLowerCase().includes(q)) ||
          (c.partCode && c.partCode.toLowerCase().includes(q)) ||
          (c.heatNumber && c.heatNumber.toLowerCase().includes(q)) ||
          (c.allocations || []).some(a => a.contractNumber?.toLowerCase().includes(q)) ||
          c.warehouseName.toLowerCase().includes(q)
      );
    }

    res.json({
      success: true,
      count: list.length,
      data: list,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست کلاف‌های فیزیکی',
    });
  }
});

apiRouter.post('/inventory/coils', async (req: Request, res: Response) => {
  try {
    const payload = req.body;
    if (!payload.coilId || !payload.partId || !payload.originalWeightKg || !payload.warehouseId) {
      return res.status(400).json({
        success: false,
        error: 'اطلاعات ضروری کلاف (شماره کویل، قطعه، وزن اولیه، انبار) تکمیل نشده است.',
      });
    }

    const part = partsStore.find(p => p.id === payload.partId);
    const warehouse = warehousesStore.find(w => w.id === payload.warehouseId);

    const newCoil: PhysicalCoil = {
      id: payload.id || `COIL-PHYS-${Date.now()}`,
      coilId: payload.coilId,
      coilPackNumber: payload.coilPackNumber || `CP-${Math.floor(1000 + Math.random() * 9000)}`,
      partId: payload.partId,
      partCode: part?.code || payload.partCode || '',
      partName: part?.name || payload.partName || '',
      materialGrade: payload.materialGrade || part?.materialGrade || 'DC04',
      heatNumber: payload.heatNumber || '',
      thicknessMm: Number(payload.thicknessMm) || part?.thicknessMm || 0.8,
      widthMm: Number(payload.widthMm) || 1250,
      originalWeightKg: Number(payload.originalWeightKg),
      remainingWeightKg: Number(payload.remainingWeightKg ?? payload.originalWeightKg),
      warehouseId: payload.warehouseId,
      warehouseName: warehouse?.name || payload.warehouseName || 'انبار رول و ورق',
      warehouseLocationCode: payload.warehouseLocationCode || 'LOC-RAW-A1',
      ownership: payload.ownership || 'SAPCO_SUPPLIER_OWNED',
      qualityStatus: payload.qualityStatus || 'AVAILABLE',
      physicalStatus: payload.physicalStatus || 'AVAILABLE',
      supplierName: payload.supplierName || 'ساپکو',
      receiptDate: payload.receiptDate || new Date().toISOString(),
      allocations: payload.allocations || [],
    };

    if (!isDatabaseUrlConfigured()) {
      physicalCoilsStore.unshift(newCoil);
      const nowIso = new Date().toISOString();
      const docId = `DOC-COIL-${Date.now()}`;
      inventoryDocsStore.unshift({
        id: docId,
        documentNumber: `RCV-CL-${Date.now().toString().slice(-6)}`,
        documentType: 'RECEIPT_RAW_MATERIAL',
        documentDate: newCoil.receiptDate || nowIso,
        documentStatus: 'CONFIRMED',
        postingStatus: 'POSTED',
        warehouseId: newCoil.warehouseId || 'WH-RAW',
        warehouseName: newCoil.warehouseName || 'انبار رول و ورق',
        ownership: newCoil.ownership,
        contractId: newCoil.allocations?.[0]?.contractId,
        contractNumber: newCoil.allocations?.[0]?.contractNumber,
        referenceType: 'PURCHASE_ORDER',
        referenceNumber: newCoil.coilPackNumber || newCoil.coilId,
        auditNote: `ثبت ورود کلاف فیزیکی ${newCoil.coilId} (ذوب ${newCoil.heatNumber || '-'})`,
        lines: [
          {
            id: `LN-COIL-${Date.now()}`,
            documentId: docId,
            lineNumber: 1,
            partId: newCoil.partId || '',
            partCode: newCoil.partCode || '',
            partName: newCoil.partName || '',
            lotNumber: newCoil.coilId,
            heatNumber: newCoil.heatNumber,
            ownership: newCoil.ownership,
            contractId: newCoil.allocations?.[0]?.contractId,
            contractNumber: newCoil.allocations?.[0]?.contractNumber,
            locationCode: newCoil.warehouseLocationCode || 'LOC-RAW-A1',
            quantity: Number(newCoil.originalWeightKg) || 0,
            unit: 'KG',
            quantityKg: Number(newCoil.originalWeightKg) || 0,
            qualityStatus: 'AVAILABLE',
            notes: `کویل‌پک: ${newCoil.coilPackNumber}`,
          },
        ],
        totalQuantity: Number(newCoil.originalWeightKg) || 0,
        totalWeightKg: Number(newCoil.originalWeightKg) || 0,
        createdByUid: 'USR-OP-01',
        createdByName: 'انباردار رول و ورق',
        postedByUid: 'USR-OP-01',
        postedByName: 'انباردار رول و ورق',
        postedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      await persistInventoryAppState();
      return res.status(201).json({
        success: true,
        message: `کلاف فیزیکی شماره «${newCoil.coilId}» (پکینگ ${newCoil.coilPackNumber}) با موفقیت ثبت گردید.`,
        data: newCoil,
      });
    }

    const prisma = getPrismaClient();
    const idempotencyKey =
      (typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : payload?.idempotencyKey || ''
      ).trim() || undefined;
    const nowIso = new Date().toISOString();
    const receiptDocumentNumber = `RCV-CL-${Date.now()}`;
    const docId = `DOC-COIL-${Date.now()}`;
    const receiptDoc: InventoryDocument = {
      id: docId,
      documentNumber: receiptDocumentNumber,
      documentType: 'RECEIPT_RAW_MATERIAL',
      documentDate: newCoil.receiptDate || nowIso,
      documentStatus: 'DRAFT',
      postingStatus: 'UNPOSTED',
      warehouseId: warehouse?.code || newCoil.warehouseId || 'WH-RAW',
      warehouseName: newCoil.warehouseName || 'انبار رول و ورق',
      ownership: newCoil.ownership,
      contractId: newCoil.allocations?.[0]?.contractId,
      contractNumber: newCoil.allocations?.[0]?.contractNumber,
      referenceType: 'PURCHASE_ORDER',
      referenceNumber: payload.waybillNumber || newCoil.coilPackNumber || newCoil.coilId,
      idempotencyKey,
      auditNote: `ثبت ورود کلاف فیزیکی ${newCoil.coilId} (ذوب ${newCoil.heatNumber || '-'})`,
      lines: [
        {
          id: `LN-COIL-${Date.now()}`,
          documentId: docId,
          lineNumber: 1,
          partId: newCoil.partId || '',
          partCode: newCoil.partCode || newCoil.partId || '',
          partName: newCoil.partName || newCoil.partCode || '',
          coilId: newCoil.coilId,
          coilPackNumber: newCoil.coilPackNumber,
          lotNumber: newCoil.coilId,
          heatNumber: newCoil.heatNumber,
          materialGrade: newCoil.materialGrade,
          thicknessMm: newCoil.thicknessMm,
          widthMm: newCoil.widthMm,
          supplierName: newCoil.supplierName,
          ownership: newCoil.ownership,
          contractId: newCoil.allocations?.[0]?.contractId,
          contractNumber: newCoil.allocations?.[0]?.contractNumber,
          contractAllocations: (newCoil.allocations || []).map((a: any) => ({
            contractId: a.contractId,
            contractNumber: a.contractNumber || a.contractId,
            allocatedWeightKg: Number(a.allocatedWeightKg || 0),
          })),
          locationCode: newCoil.warehouseLocationCode || 'LOC-RAW-A1',
          quantity: Number(newCoil.originalWeightKg) || 0,
          unit: 'KG',
          quantityKg: Number(newCoil.originalWeightKg) || 0,
          qualityStatus: (newCoil.qualityStatus || 'AVAILABLE') as StockQualityStatus,
          notes: `کویل‌پک: ${newCoil.coilPackNumber}`,
        },
      ],
      totalQuantity: Number(newCoil.originalWeightKg) || 0,
      totalWeightKg: Number(newCoil.originalWeightKg) || 0,
      createdByUid: payload?.user?.uid || 'USR-OP-01',
      createdByName: payload?.user?.displayName || 'انباردار رول و ورق',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const dbResult = await postDocumentInDbTransaction(
      receiptDoc,
      {
        uid: payload?.user?.uid || 'USR-OP-01',
        displayName: payload?.user?.displayName || 'انباردار رول و ورق',
      },
      {
        idempotencyKey,
        excludeDocumentNumberFromFingerprint: true,
      }
    );

    if (!dbResult.success) {
      return res.status(dbResult.statusCode || 409).json({
        success: false,
        code: dbResult.errorCode,
        error: dbResult.error || 'خطا در ثبت کلاف فیزیکی جدید در PostgreSQL',
      });
    }

    const dbCoil = await prisma.physicalCoil.findFirst({
      where: {
        OR: [
          ...(dbResult.createdCoilIds && dbResult.createdCoilIds.length > 0
            ? [{ id: { in: dbResult.createdCoilIds } }]
            : []),
          { coilId: newCoil.coilId },
        ],
      },
      include: {
        material: true,
        warehouse: true,
        warehouseLocation: true,
        contractAllocations: { include: { contract: true } },
      },
    });

    if (dbCoil) {
      newCoil.id = dbCoil.id;
      newCoil.version = dbCoil.version ?? 1;
      newCoil.allocations = (dbCoil.contractAllocations || []).map((a: any) => ({
        id: a.id,
        contractId: a.contractId,
        contractNumber: a.contract?.contractNumber || a.contractId,
        coilId: dbCoil.id,
        allocatedWeightKg: Number(a.allocatedWeightKg || 0),
        ownership: newCoil.ownership,
        notes: a.notes || undefined,
      }));
    }

    if (!dbResult.idempotentReplay) {
      physicalCoilsStore.unshift(newCoil);
      if (dbResult.postedDocument) {
        inventoryDocsStore.unshift(dbResult.postedDocument);
      }
    }

    return res.status(dbResult.idempotentReplay ? 200 : 201).json({
      success: true,
      idempotentReplay: Boolean(dbResult.idempotentReplay),
      message: `کلاف فیزیکی شماره «${newCoil.coilId}» (پکینگ ${newCoil.coilPackNumber}) در انبار و گزارش‌ها با موفقیت ثبت گردید.`,
      data: newCoil,
      document: dbResult.postedDocument,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت کلاف فیزیکی جدید',
    });
  }
});

apiRouter.post('/inventory/coils/:id/issue', async (req: Request, res: Response) => {
  try {
    const issueRequestKey = String(req.body?.issueRequestKey || req.header('Idempotency-Key') || '').trim();
    if (!isDatabaseUrlConfigured()) {
      const resp = await postFallbackCoilIssue(
        req.params.id,
        { ...(req.body || {}), issueRequestKey },
        physicalCoilsStore,
        coilIssueRecordsStore,
        inventoryDocsStore,
        partsStore,
        transactionsStore,
        coilsStore,
      );
      await persistProductionWipState();
      await persistInventoryAppState();
      return res.json(resp);
    }

    const { id } = req.params;
    const { issuedWeightKg, moId, moOperationId, scrappedKg, multiParts, initialInputQuantityPcs, wipManufacturingOrderId } = req.body;
    if (issueRequestKey.length < 8 || issueRequestKey.length > 160) {
      return res.status(400).json({ success: false, error: 'شناسه یکتای درخواست حواله (Idempotency-Key) معتبر نیست؛ فرم را تازه باز کنید.' });
    }

    const prisma = getPrismaClient();
    const dbCoilPreview = await prisma.physicalCoil.findFirst({
      where: { OR: [{ id }, { coilId: id }] },
      include: { material: true },
    });
    let coil = physicalCoilsStore.find(c => c.id === id || c.coilId === id);
    if (!coil && dbCoilPreview) {
      coil = {
        id: dbCoilPreview.id,
        coilId: dbCoilPreview.coilId,
        partId: dbCoilPreview.partId,
        partCode: '',
        partName: '',
        supplier: dbCoilPreview.supplierName || '',
        heatNumber: dbCoilPreview.heatNumber || '',
        thicknessMm: Number(dbCoilPreview.thicknessMm || 0),
        widthMm: Number(dbCoilPreview.widthMm || 0),
        materialGrade: dbCoilPreview.material?.grade || '',
        initialWeightKg: Number(dbCoilPreview.originalWeightKg),
        remainingWeightKg: Number(dbCoilPreview.remainingWeightKg),
        ownership: dbCoilPreview.ownership as any,
        qualityStatus: dbCoilPreview.qualityStatus as any,
        physicalStatus: dbCoilPreview.physicalStatus as any,
        warehouseId: dbCoilPreview.warehouseId,
        locationId: dbCoilPreview.warehouseLocationId || undefined,
        createdAt: dbCoilPreview.createdAt.toISOString(),
        updatedAt: dbCoilPreview.updatedAt.toISOString(),
      } as any;
    }
    if (!dbCoilPreview) return res.status(404).json({ success: false, error: 'کلاف فیزیکی مورد نظر در پایگاه داده یافت نشد.' });

    const requested = Array.isArray(multiParts) && multiParts.length > 0
      ? (() => {
          const totalGoodWeight = multiParts.reduce((sum: number, row: any) => sum + (Number(row.issuedWeightKg) || 0), 0);
          const totalMultiScrap = Number(scrappedKg) || 0;
          return multiParts.map((p: any) => {
            const goodWeight = Number(p.issuedWeightKg) || 0;
            const scrapShare = totalGoodWeight > 0 ? totalMultiScrap * (goodWeight / totalGoodWeight) : 0;
            return {
              manufacturingOrderRef: p.moId || moId || null,
              operationRef: p.moOperationId || moOperationId || null,
              partRef: p.partId || p.partCode || null,
              issuedWeightKg: goodWeight + scrapShare,
              varianceWeightKg: scrapShare,
              initialInputQuantityPcs: 0,
              wipManufacturingOrderId: null,
              notes: String(p.notes || p.partName || ''),
            };
          });
        })()
      : [{
          manufacturingOrderRef: moId || wipManufacturingOrderId || null,
          operationRef: moOperationId || null,
          partRef: req.body.partId || req.body.partCode || null,
          issuedWeightKg: Number(issuedWeightKg) || 0,
          varianceWeightKg: Number(scrappedKg) || 0,
          initialInputQuantityPcs: Number(initialInputQuantityPcs) || 0,
          wipManufacturingOrderId: typeof wipManufacturingOrderId === 'string' ? wipManufacturingOrderId : null,
          notes: '',
        }];

    const totalIssuedKg = requested.reduce((sum: number, row: any) => sum + row.issuedWeightKg, 0);
    const result = await issuePhysicalCoilInDbTransaction(prisma, {
      coilIdOrCode: id,
      issueRequestKey,
      requested,
      createdByUserId: typeof req.body?.createdByUserId === 'string' ? req.body.createdByUserId : undefined,
    });

    if (!result.success) {
      return res.status(result.statusCode || 409).json({
        success: false,
        errorCode: result.errorCode,
        error: result.error || 'خطا در ثبت اتمیک حواله کلاف',
      });
    }

    if (result.duplicate) {
      return res.json({
        success: true,
        duplicate: true,
        message: result.message,
        coil: {
          ...(coil || {}),
          id: result.coil?.id || coil?.id,
          coilId: result.coil?.coilId || coil?.coilId,
          remainingWeightKg: Number(result.coil.remainingWeightKg),
          physicalStatus: result.coil.physicalStatus,
        },
        documentNumber: result.documentNumber,
        issueRecords: result.issueRecords,
        issueRecord: result.issueRecord || null,
        persistence: 'POSTGRESQL_DOCUMENT_LEDGER_AND_STOCK_BALANCE',
      });
    }

    if (coil) {
      coil.remainingWeightKg = Number(result.coil.remainingWeightKg);
      coil.physicalStatus = result.coil.physicalStatus;
      coil.updatedAt = new Date().toISOString();
    }
    if (result.wipInput) {
      await syncWipReadCacheFromPostgres();
    }
    const issueRecords: CoilIssueReturnRecord[] = (result.issueRecords || []).map((row: any) => ({
      ...row,
      issuedWeightKg: Number(row.issuedWeightKg),
      consumedWeightKg: Number(row.consumedWeightKg),
      returnedWeightKg: Number(row.returnedWeightKg),
      outstandingWeightKg: Number(row.outstandingWeightKg),
      varianceWeightKg: Number(row.varianceWeightKg),
      scrappedKg: Number(row.varianceWeightKg),
      issuedAt: row.issuedAt instanceof Date ? row.issuedAt.toISOString() : String(row.issuedAt),
    }));
    coilIssueRecordsStore.unshift(...issueRecords);
    res.json({
      success: true,
      message: result.message || `حواله ${totalIssuedKg} کیلوگرم از کلاف «${dbCoilPreview.coilId}» در سند ${result.documentNumber} ثبت شد.`,
      coil: coil || {
        id: result.coil.id,
        coilId: result.coil.coilId,
        remainingWeightKg: Number(result.coil.remainingWeightKg),
        physicalStatus: result.coil.physicalStatus,
      },
      issueRecords,
      issueRecord: issueRecords[0],
      documentNumber: result.documentNumber,
      persistence: 'POSTGRESQL_DOCUMENT_LEDGER_AND_STOCK_BALANCE',
    });
  } catch (error) {
    res.status(409).json({ success: false, error: error instanceof Error ? error.message : 'خطا در ثبت اتمیک حواله کلاف' });
  }
});

/**
 * 16.13.1. Coil Lifecycle & Genealogy Traceability Report
 */
apiRouter.get('/inventory/coils/:id/genealogy', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      return res.json(
        getFallbackCoilGenealogy(req.params.id, physicalCoilsStore, coilIssueRecordsStore, inventoryDocsStore),
      );
    }
    const { id } = req.params;
    const prisma = getPrismaClient();
    const coil = await prisma.physicalCoil.findFirst({
      where: { OR: [{ id }, { coilId: id }, { coilPackNumber: id }] },
      include: {
        material: { select: { code: true, name: true, grade: true, standard: true } },
        part: { select: { partNumber: true, name: true } },
        warehouse: { select: { code: true, name: true } },
        warehouseLocation: { select: { code: true } },
        contractAllocations: {
          include: { contract: { select: { id: true, contractNumber: true, title: true, status: true } } },
          orderBy: { createdAt: 'asc' },
        },
        issueReturnRecords: {
          include: {
            inventoryDocument: { select: { id: true, documentNumber: true, documentType: true, documentDate: true, referenceNumber: true } },
            manufacturingOrder: { select: { id: true, moNumber: true, status: true, partId: true } },
            part: { select: { id: true, partNumber: true, name: true } },
            productionOperation: { include: { operation: { select: { code: true, name: true } }, plannedMachine: { select: { code: true, name: true } } } },
          },
          orderBy: [{ issuedAt: 'asc' }],
        },
        inventoryTransactions: {
          include: {
            document: { select: { id: true, documentNumber: true, documentType: true, documentDate: true, referenceNumber: true } },
            manufacturingOrder: { select: { id: true, moNumber: true, status: true } },
            productionOperation: { include: { operation: { select: { code: true, name: true } }, plannedMachine: { select: { code: true, name: true } } } },
          },
          orderBy: [{ transactionDate: 'asc' }],
        },
        inventoryDocumentLines: {
          include: { document: { select: { id: true, documentNumber: true, documentType: true, documentDate: true, referenceNumber: true } } },
          orderBy: [{ lineNumber: 'asc' }],
        },
      },
    });
    if (!coil) return res.status(404).json({ success: false, error: 'کلاف فیزیکی در PostgreSQL یافت نشد.' });

    const records = coil.issueReturnRecords.map((row: any) => ({
      ...row,
      issuedWeightKg: Number(row.issuedWeightKg),
      consumedWeightKg: Number(row.consumedWeightKg),
      returnedWeightKg: Number(row.returnedWeightKg),
      outstandingWeightKg: Number(row.outstandingWeightKg),
      varianceWeightKg: Number(row.varianceWeightKg),
    }));
    const totalIssuedKg = records.reduce((sum: number, row: any) => sum + row.issuedWeightKg, 0);
    const issueEvents = records.filter((row: any) => row.issuedWeightKg > 0);
    const returnEvents = records.filter((row: any) => row.issuedWeightKg <= 0 && row.returnedWeightKg > 0);
    const totalReturnedKg = returnEvents.reduce((sum: number, row: any) => sum + row.returnedWeightKg, 0);
    const totalConsumedKg = issueEvents.reduce((sum: number, row: any) => sum + row.consumedWeightKg, 0);
    const totalVarianceKg = issueEvents.reduce((sum: number, row: any) => sum + row.varianceWeightKg, 0);
    const remainingWeightKg = Number(coil.remainingWeightKg);
    const originalWeightKg = Number(coil.originalWeightKg);
    const relatedDocumentsMap = new Map<string, any>();
    for (const row of coil.issueReturnRecords) if (row.inventoryDocument) relatedDocumentsMap.set(row.inventoryDocument.id, row.inventoryDocument);
    for (const row of coil.inventoryTransactions) if (row.document) relatedDocumentsMap.set(row.document.id, row.document);
    for (const row of coil.inventoryDocumentLines) if (row.document) relatedDocumentsMap.set(row.document.id, row.document);
    const relatedDocuments = [...relatedDocumentsMap.values()].sort(
      (a: any, b: any) => new Date(a.documentDate).getTime() - new Date(b.documentDate).getTime(),
    );
    const ledgerTransactions = coil.inventoryTransactions.map((tx: any) => ({
      transactionNumber: tx.transactionNumber,
      documentNumber: tx.document?.documentNumber || tx.transactionNumber,
      transactionType: tx.transactionType,
      quantitySigned: Number(tx.quantitySigned),
      weightKgSigned: Number(tx.weightKgSigned),
      contractNumber: tx.contractNumber,
      manufacturingOrderId: tx.manufacturingOrder?.id || tx.manufacturingOrderId || null,
      moNumber: tx.manufacturingOrder?.moNumber || null,
      transactionDate: tx.transactionDate instanceof Date ? tx.transactionDate.toISOString() : String(tx.transactionDate),
      operationStep: tx.productionOperation?.stepNumber || null,
      operationName: tx.productionOperation?.operation?.name || null,
      plannedMachine: tx.productionOperation?.plannedMachine ? `${tx.productionOperation.plannedMachine.code} - ${tx.productionOperation.plannedMachine.name}` : null,
    }));
    const linkedMoMap = new Map<string, { moId: string; moNumber: string; status?: string; totalIssuedWeightKg: number; totalConsumedWeightKg: number }>();
    for (const row of issueEvents) {
      const moId = row.manufacturingOrder?.id || row.manufacturingOrderId;
      if (!moId) continue;
      const existing = linkedMoMap.get(moId) || {
        moId,
        moNumber: row.manufacturingOrder?.moNumber || moId,
        status: row.manufacturingOrder?.status,
        totalIssuedWeightKg: 0,
        totalConsumedWeightKg: 0,
      };
      existing.totalIssuedWeightKg = Math.round((existing.totalIssuedWeightKg + row.issuedWeightKg) * 1000) / 1000;
      existing.totalConsumedWeightKg = Math.round((existing.totalConsumedWeightKg + row.consumedWeightKg) * 1000) / 1000;
      linkedMoMap.set(moId, existing);
    }
    const allocations = coil.contractAllocations.map((row: any) => ({
      id: row.id,
      contractId: row.contractId,
      contractNumber: row.contract.contractNumber,
      contractTitle: row.contract.title,
      contractStatus: row.contract.status,
      allocatedWeightKg: Number(row.allocatedWeightKg),
      ownership: row.ownership,
      sourceDocumentId: row.sourceDocumentId,
      notes: row.notes,
    }));

    res.json({
      success: true,
      source: 'POSTGRESQL_PHYSICAL_COIL_GENEALOGY',
      data: {
        coil: {
          ...coil,
          originalWeightKg,
          remainingWeightKg,
          thicknessMm: Number(coil.thicknessMm),
          widthMm: Number(coil.widthMm),
          warehouseName: coil.warehouse?.name,
          warehouseCode: coil.warehouse?.code,
          warehouseLocationCode: coil.warehouseLocation?.code,
          materialGrade: coil.material?.grade,
          partCode: coil.part?.partNumber,
          partName: coil.part?.name,
        },
        lifecycleStatus: remainingWeightKg <= 0 ? 'CONSUMED' : remainingWeightKg < originalWeightKg ? 'PARTIAL' : 'FULL',
        metrics: {
          originalWeightKg,
          remainingWeightKg,
          totalIssuedKg,
          totalReturnedKg,
          totalConsumedKg,
          totalVarianceKg,
          outstandingAtProductionKg: issueEvents.reduce((sum: number, row: any) => sum + row.outstandingWeightKg, 0),
          utilizationPercent: originalWeightKg > 0 ? Math.round(((totalConsumedKg + totalVarianceKg) / originalWeightKg) * 10000) / 100 : 0,
        },
        records,
        allocations,
        relatedDocuments,
        ledgerTransactions,
        linkedManufacturingOrders: [...linkedMoMap.values()],
        traceabilityLimitations: [],
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در استخراج شناسنامه ردیابی کلاف' });
  }
});

apiRouter.post('/inventory/coils/:id/return', async (req: Request, res: Response) => {
  try {
    const idempotencyKey =
      (typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : req.body?.idempotencyKey || req.body?.returnRequestKey || ''
      ).trim() || undefined;

    if (!isDatabaseUrlConfigured()) {
      const resp = postFallbackCoilReturn(
        req.params.id,
        { ...(req.body || {}), idempotencyKey },
        physicalCoilsStore,
        coilIssueRecordsStore,
        inventoryDocsStore,
        warehousesStore,
      );
      if (!resp.idempotentReplay) {
        await persistInventoryAppState();
      }
      return res.json(resp);
    }

    const { id } = req.params;
    const returnedKg = Number(req.body?.returnedRemnantWeightKg ?? req.body?.returnedWeightKg ?? 0);
    const varianceKg = Number(req.body?.varianceWeightKg ?? req.body?.scrappedKg ?? 0);

    const prisma = getPrismaClient();
    const dbRes = await returnPhysicalCoilRemnantInDbTransaction(prisma, {
      coilIdOrCode: id,
      returnedWeightKg: returnedKg,
      varianceWeightKg: Number.isFinite(varianceKg) && varianceKg > 0 ? varianceKg : 0,
      documentNumber: req.body?.documentNumber,
      notes: req.body?.notes,
      idempotencyKey,
      user: {
        uid: req.body?.user?.uid || req.body?.createdByUserId || 'USR-OP-01',
        displayName: req.body?.user?.displayName || 'اپراتور برگشت از خط تولید',
      },
    });

    if (!dbRes.success) {
      const httpStatus =
        dbRes.errorCode === 'RETURN_EXCEEDS_OUTSTANDING_ISSUE' ||
        dbRes.errorCode === 'RETURN_EXCEEDS_ORIGINAL_WEIGHT'
          ? 409
          : dbRes.statusCode || 409;
      return res.status(httpStatus).json({
        success: false,
        code: dbRes.errorCode,
        error: dbRes.error || 'خطا در ثبت اتمیک برگشت ته‌کلاف در PostgreSQL',
      });
    }

    const memCoil = physicalCoilsStore.find(
      c => c.id === id || c.coilId === id || (dbRes.coil && c.coilId === dbRes.coil.coilId)
    );
    if (memCoil && dbRes.coil) {
      memCoil.remainingWeightKg = Number(dbRes.coil.remainingWeightKg);
      memCoil.physicalStatus = dbRes.coil.physicalStatus;
      memCoil.version = dbRes.coil.version ?? (memCoil.version || 1) + 1;
      memCoil.updatedAt = new Date().toISOString();
    }
    if (!dbRes.idempotentReplay && dbRes.returnDocument) {
      inventoryDocsStore.unshift(dbRes.returnDocument);
    }

    return res.status(200).json({
      success: true,
      idempotentReplay: Boolean(dbRes.idempotentReplay),
      message: `ته‌کلاف ${returnedKg} کیلوگرمی با سند ${dbRes.dbDocumentNumber} به انبار برگشت و کاردکس به‌روزرسانی شد.`,
      coil: memCoil || dbRes.coil,
      document: dbRes.returnDocument,
      documentNumber: dbRes.dbDocumentNumber,
      persistence: 'POSTGRESQL_DOCUMENT_LEDGER_AND_STOCK_BALANCE',
    });
  } catch (error: any) {
    const status = Number(error?.statusCode) || 409;
    res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت اتمیک برگشت ته‌کلاف',
    });
  }
});

apiRouter.post('/inventory/coils/:id/allocate', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const resp = postFallbackCoilAllocate(
        req.params.id,
        req.body?.allocations || [],
        physicalCoilsStore,
        contractsStore,
      );
      await persistInventoryAppState();
      return res.json(resp);
    }

    const { id } = req.params;
    const { allocations, user } = req.body || {};
    if (!Array.isArray(allocations) || allocations.length === 0) {
      return res.status(400).json({ success: false, error: 'حداقل یک تخصیص قرارداد لازم است.' });
    }

    const idempotencyKey =
      (typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : req.body?.idempotencyKey || ''
      ).trim() || undefined;

    const prisma = getPrismaClient();
    const dbRes = await reallocatePhysicalCoilContractsInDbTransaction(prisma, {
      coilIdOrCode: id,
      mode: 'REPLACE_ALL',
      allocations: allocations.map((row: any) => ({
        contractId: String(row?.contractId || ''),
        contractNumber: String(row?.contractNumber || row?.contractId || ''),
        allocatedWeightKg: Number(row?.allocatedWeightKg || 0),
        notes: row?.notes ? String(row.notes) : undefined,
      })),
      idempotencyKey,
      user: {
        uid: user?.uid || req.body?.createdByUserId || 'USR-INV',
        displayName: user?.displayName || 'کاربر انبار و قراردادها',
      },
    });

    if (!dbRes.success) {
      return res.status(dbRes.statusCode || 409).json({
        success: false,
        code: dbRes.errorCode,
        error: dbRes.error || 'خطا در ثبت تخصیص قراردادهای کلاف در PostgreSQL',
      });
    }

    const memCoil = physicalCoilsStore.find(
      c => c.id === id || c.coilId === id || (dbRes.coil && c.coilId === dbRes.coil.coilId)
    );
    if (memCoil && dbRes.normalizedAllocations) {
      memCoil.allocations = dbRes.normalizedAllocations.map(a => ({
        id: a.id,
        contractId: a.contractId,
        contractNumber: a.contractNumber,
        coilId: memCoil.id,
        allocatedWeightKg: a.allocatedWeightKg,
        ownership: memCoil.ownership,
        notes: a.notes,
      }));
      memCoil.updatedAt = new Date().toISOString();
    }

    return res.status(200).json({
      success: true,
      idempotentReplay: Boolean(dbRes.idempotentReplay),
      message: `تخصیص کلاف «${dbRes.coil?.coilId || id}» با سند اصلاحی ${dbRes.dbDocumentNumber} در کاردکس و قراردادها ثبت شد.`,
      coil: memCoil || dbRes.coil,
      allocations: dbRes.normalizedAllocations,
      documentNumber: dbRes.dbDocumentNumber,
      persistence: 'POSTGRESQL_CONTRACT_REALLOCATION_ADJUSTMENT_LEDGER',
    });
  } catch (error) {
    res.status(409).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت تخصیص قراردادهای کلاف',
    });
  }
});

/**
 * 16.13b. RETIRED Legacy Operation Backflush Endpoint
 * Explicitly retired as part of the Production & WIP Relational Cutover.
 * Callers must use the relational PostgreSQL Production & WIP endpoints
 * (/api/wip/manufacturing-orders/:id/load-material and /api/wip/operations/production).
 */
apiRouter.post('/production/execute-op-backflush', (_req: Request, res: Response) => {
  res.status(410).json({
    success: false,
    retired: true,
    error:
      'مسیر قدیمی /api/production/execute-op-backflush به دلیل مهاجرت کامل به مدل رابطه‌ای تولید و WIP بازنشسته شده است. لطفاً برای بارگذاری مواد از /api/wip/manufacturing-orders/:id/load-material و برای ثبت تولید و مصرف از /api/wip/operations/production استفاده کنید.',
    replacementEndpoints: {
      loadMaterial: '/api/wip/manufacturing-orders/:id/load-material',
      postProduction: '/api/wip/operations/production',
    },
  });
});

/**
 * 16.13c. Full End-to-End Traceability & 3-Tier Live Stock Endpoint
 */
apiRouter.get('/traceability/full-chain', async (_req: Request, res: Response) => {
  try {
    const [{ balances }, sourceDocs] = isDatabaseUrlConfigured()
      ? await Promise.all([
          queryDetailedStockBalancesFromDb(getPrismaClient(), partsStore),
          queryInventoryDocumentsFromDb(getPrismaClient(), mapDbDocumentToInventoryDocument),
        ])
      : [
          calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore),
          inventoryDocsStore,
        ];

    // Group balances by the 3 ERP tiers: RAW_MATERIAL, WIP_PART, FINISHED_GOOD
    const tierSummary = partsStore.map(part => {
      const partBalances = balances.filter(b => b.partId === part.id || b.partCode === part.code);
      const onHandQty = partBalances.reduce((s, b) => s + (part.unit === 'KG' ? b.physicalKg : b.physicalQty), 0);
      const availableQty = partBalances.reduce((s, b) => s + (part.unit === 'KG' ? b.availableKg : b.availableQty), 0);
      const reservedQty = partBalances.reduce((s, b) => s + (part.unit === 'KG' ? b.reservedKg : b.reservedQty), 0);

      // Compute total received and total consumed strictly from un-reversed posted documents
      let totalEntered = 0;
      let totalConsumed = 0;
      const relatedDocs: string[] = [];

      for (const doc of sourceDocs) {
        if (doc.postingStatus !== 'POSTED' || doc.documentType === 'REVERSAL') continue;
        for (const line of doc.lines) {
          if (line.partId === part.id || line.partCode === part.code) {
            const rawVal = part.unit === 'KG' ? line.quantityKg || line.quantity : line.quantity;
            if (
              doc.documentType === 'OPENING_BALANCE' ||
              doc.documentType === 'RECEIPT_RAW_MATERIAL' ||
              doc.documentType === 'RECEIPT_FINISHED_GOODS'
            ) {
              totalEntered += Math.abs(rawVal);
            } else if (
              doc.documentType === 'ISSUE_RAW_MATERIAL' ||
              doc.documentType === 'ISSUE_FINISHED_GOODS' ||
              doc.documentType === 'DELIVERY_CUSTOMER' ||
              doc.documentType === 'SHIPMENT_CUSTOMER'
            ) {
              totalConsumed += Math.abs(rawVal);
            } else if (doc.documentType === 'ADJUSTMENT') {
              if (rawVal >= 0) totalEntered += rawVal;
              else totalConsumed += Math.abs(rawVal);
            }
            if (!relatedDocs.includes(doc.documentNumber)) {
              relatedDocs.push(doc.documentNumber);
            }
          }
        }
      }

      return {
        partId: part.id,
        partCode: part.code,
        partName: part.name,
        category: part.category,
        unit: part.unit,
        weightPerUnitKg: part.weightPerUnitKg,
        minStock: part.minStock || 0,
        totalEntered: Number(totalEntered.toFixed(2)),
        totalConsumed: Number(totalConsumed.toFixed(2)),
        onHandAfterConsumption: Number(onHandQty.toFixed(2)),
        availableQty: Number(availableQty.toFixed(2)),
        reservedQty: Number(reservedQty.toFixed(2)),
        relatedDocs,
      };
    });

    const docTypeLabelMap: Record<string, string> = {
      OPENING_BALANCE: 'موجودی اول دوره / ورود اولیه',
      RECEIPT_RAW_MATERIAL: 'رسید ورود مواد اولیه و کلاف',
      ISSUE_RAW_MATERIAL: 'حواله مصرف خط تولید (BOM Backflush)',
      RECEIPT_FINISHED_GOODS: 'رسید تولید (WIP / محصول نهایی)',
      ISSUE_FINISHED_GOODS: 'حواله خروج محصول نهایی',
      DELIVERY_CUSTOMER: 'حواله خروج به مشتری (ساپکو)',
      SHIPMENT_CUSTOMER: 'ارسال بارنامه مشتری',
      TRANSFER: 'انتقال بین‌انباری / پای کار',
      ADJUSTMENT: 'تعدیل انبارگردانی',
      REVERSAL: 'سند معکوس / ابطال',
    };

    // Document Traceability Chain chronologically (newest first) without faking missing lot/heat numbers
    const documentChain = sourceDocs
      .filter(d => d.postingStatus === 'POSTED' || d.postingStatus === 'REVERSED')
      .flatMap(d => {
        const mov =
          d.movementType ||
          resolveSapMovementType(d.documentType, {
            totalQuantity: d.totalQuantity,
            qmTarget: d.qmStatusTarget,
          });
        return d.lines.map(l => ({
          id: `${d.id}-${l.lineNumber}`,
          documentNumber: d.documentNumber,
          docNumber: d.documentNumber,
          documentType: d.documentType,
          movementType: l.movementType || mov,
          movementLabel: SAP_MOVEMENT_CATALOG[l.movementType || mov]?.labelFa || d.movementLabel,
          docType: `${docTypeLabelMap[d.documentType] || d.documentType}${d.postingStatus === 'REVERSED' ? ' (ابطال‌شده)' : ''}`,
          postingStatus: d.postingStatus,
          reversalOfDocNumber: d.reversalOfDocNumber || d.reversalOfDocumentNumber,
          documentDate: d.documentDate,
          docDate: formatToJalali(d.documentDate),
          warehouseName: d.warehouseName,
          sourceWh: d.documentType === 'TRANSFER' || d.documentType.startsWith('ISSUE') || d.documentType.includes('DELIVERY')
            ? d.warehouseName
            : 'تأمین‌کننده / خط تولید',
          targetWh: d.targetWarehouseName || (d.documentType.startsWith('ISSUE') ? 'ایستگاه کاری خط تولید' : d.warehouseName),
          partCode: l.partCode,
          partName: l.partName,
          qty: l.quantity,
          weightKg: l.quantityKg,
          coilId: l.lotNumber || '—',
          heatNumber: l.heatNumber || '—',
          referenceNumber: d.referenceNumber || '—',
          referenceDoc: d.referenceNumber || d.contractNumber || '—',
          contractNumber: d.contractNumber || '—',
          description: d.auditNote || l.notes || '',
        }));
      });

    res.json({
      success: true,
      data: {
        tierSummary,
        tierStockSummary: tierSummary,
        documentChain,
        coils: physicalCoilsStore,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بازیابی زنجیره رهگیری',
    });
  }
});

/**
 * 16.13d. SAP S/4HANA Connected End-to-End Document Flow Graph (SD Order -> Planning -> MO -> 261 -> 101 -> 601 / Reversals)
 */
apiRouter.get('/traceability/document-flow', async (req: Request, res: Response) => {
  try {
    const query = String(req.query.docNumber || req.query.q || '').trim().toLowerCase();

    const activeDocs: InventoryDocument[] = isDatabaseUrlConfigured()
      ? await queryInventoryDocumentsFromDb(getPrismaClient(), mapDbDocumentToInventoryDocument)
      : inventoryDocsStore;

    const matchingOrder = customerOrdersStore.find(
      o => !query || o.orderNumber.toLowerCase().includes(query) || o.id.toLowerCase() === query
    );
    const matchingMo = manufacturingOrdersStore.find(
      m =>
        (!query && true) ||
        m.moNumber.toLowerCase().includes(query) ||
        m.id.toLowerCase() === query ||
        (matchingOrder && (m.partCode === matchingOrder.lines?.[0]?.partCode || m.partId === matchingOrder.lines?.[0]?.partId))
    );
    const matchesLineQuery = (l: any): boolean =>
      Boolean(
        query &&
          ((l.partCode || '').toLowerCase().includes(query) ||
            (l.partName || '').toLowerCase().includes(query) ||
            (l.lotNumber || '').toLowerCase().includes(query) ||
            (l.coilId || '').toLowerCase().includes(query) ||
            (l.coilPackNumber || '').toLowerCase().includes(query) ||
            (l.heatNumber || '').toLowerCase().includes(query) ||
            (l.contractNumber || '').toLowerCase().includes(query))
      );

    const matchingDoc = activeDocs.find(
      d =>
        query &&
        (d.documentNumber.toLowerCase().includes(query) ||
          d.id.toLowerCase() === query ||
          (d.referenceNumber || '').toLowerCase().includes(query) ||
          (d.contractNumber || '').toLowerCase().includes(query) ||
          d.lines.some(matchesLineQuery))
    );

    const matchedLine = matchingDoc?.lines?.find(matchesLineQuery) || matchingDoc?.lines?.[0];
    const anchorPartCode =
      matchedLine?.partCode ||
      matchingMo?.partCode ||
      matchingOrder?.lines?.[0]?.partCode;
    const anchorMoNumber =
      matchingMo?.moNumber ||
      (matchingDoc?.referenceType === 'MANUFACTURING_ORDER' ? matchingDoc.referenceNumber : undefined);

    const linkedOrders = customerOrdersStore.filter(
      o =>
        (matchingOrder && o.id === matchingOrder.id) ||
        (anchorPartCode && o.lines.some(l => l.partCode === anchorPartCode)) ||
        (matchingDoc?.referenceNumber && o.orderNumber === matchingDoc.referenceNumber)
    );

    const linkedMos = manufacturingOrdersStore.filter(
      m =>
        (matchingMo && m.id === matchingMo.id) ||
        (anchorMoNumber && m.moNumber === anchorMoNumber) ||
        (anchorPartCode && m.partCode === anchorPartCode)
    );

    const moNumbers = new Set(linkedMos.map(m => m.moNumber));
    const orderNumbers = new Set(linkedOrders.map(o => o.orderNumber));

    const linkedInventoryDocs = activeDocs.filter(
      d =>
        (matchingDoc && d.id === matchingDoc.id) ||
        (d.referenceNumber && (moNumbers.has(d.referenceNumber) || orderNumbers.has(d.referenceNumber))) ||
        (d.reversalOfDocNumber && d.reversalOfDocNumber === matchingDoc?.documentNumber) ||
        (matchingDoc?.reversalOfDocNumber && d.documentNumber === matchingDoc.reversalOfDocNumber) ||
        (query && ((d.contractNumber || '').toLowerCase().includes(query) || d.lines.some(matchesLineQuery))) ||
        (anchorPartCode && d.lines.some(l => l.partCode === anchorPartCode))
    );

    const docIds = new Set<string>([
      ...linkedOrders.map(o => o.orderNumber),
      ...linkedMos.map(m => m.moNumber),
      ...linkedInventoryDocs.map(d => d.documentNumber),
      ...linkedInventoryDocs.map(d => d.id),
    ]);

    const nodes = [
      ...linkedOrders.slice(0, 5).map(o => ({
        stage: 'SD_ORDER',
        stageLabel: 'سفارش فروش مشتری (SD)',
        docNumber: o.orderNumber,
        title: `${o.customerName || 'ساپکو'} · ${o.lines.map(l => `${l.partCode} (${l.orderedQuantity})`).join('، ')}`,
        status: o.status,
        date: o.orderDate,
        dateFa: formatToJalali(o.orderDate),
      })),
      ...linkedMos.slice(0, 8).map(m => ({
        stage: 'PP_MO',
        stageLabel: 'دستور ساخت کارخانه (PP)',
        docNumber: m.moNumber,
        title: `${m.partName} (${m.partCode}) · هدف ${m.targetQuantity} عدد`,
        status: m.status,
        date: m.createdAt,
        dateFa: formatToJalali(m.createdAt),
      })),
      ...linkedInventoryDocs.slice(0, 25).map(d => {
        const mov =
          d.movementType ||
          resolveSapMovementType(d.documentType, {
            totalQuantity: d.totalQuantity,
            qmTarget: d.qmStatusTarget,
          });
        return {
          stage: d.documentType === 'REVERSAL' ? 'MM_REVERSAL' : d.documentType === 'STOCK_STATUS_TRANSFER' ? 'QM_TRANSFER' : 'MM_DOC',
          stageLabel: SAP_MOVEMENT_CATALOG[mov]?.shortFa || d.documentType,
          movementType: mov,
          docNumber: d.documentNumber,
          referenceNumber: d.referenceNumber,
          reversalOfDocNumber: d.reversalOfDocNumber || d.reversalOfDocumentNumber,
          title: `${d.lines.map(l => `${l.partName} (${l.quantity} ${l.unit})`).join('، ')} · ${d.warehouseName}`,
          status: d.postingStatus,
          date: d.postedAt || d.documentDate,
          dateFa: formatToJalali(d.postedAt || d.documentDate),
        };
      }),
    ].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    let auditTrail = auditLogsStore
      .filter(a => docIds.has(a.entityId) || Array.from(docIds).some(id => a.details.includes(id)))
      .slice(0, 30);

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      if (typeof prisma.auditLog?.findMany === 'function') {
        const dbAudits = await prisma.auditLog.findMany({
          include: { user: true },
          orderBy: { timestamp: 'desc' },
          take: 150,
        });
        auditTrail = (dbAudits || [])
          .map((a: any) => ({
            id: a.id,
            action: a.action,
            entityName: a.entityName,
            entityId: a.entityId,
            user: {
              uid: a.user?.username || a.userId || 'USR-INV',
              displayName: a.user?.fullName || a.user?.username || 'کاربر انبار',
            },
            details: typeof a.newValues === 'string' ? a.newValues : JSON.stringify(a.newValues || {}),
            timestamp: (a.timestamp instanceof Date ? a.timestamp : new Date()).toISOString(),
          }))
          .filter((a: any) => docIds.has(a.entityId) || Array.from(docIds).some(id => a.details.includes(id)))
          .slice(0, 30);
      }
    }

    res.json({
      success: true,
      query: query || 'ALL',
      nodes,
      auditTrail,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بازیابی جریان اسناد (Document Flow)',
    });
  }
});

/**
 * 16.14. Customizable Inventory & ERP Reports (Including 3-Tier Stock, End-to-End Traceability & BOM Backflush)
 */
apiRouter.get('/inventory/custom-reports', async (req: Request, res: Response) => {
  try {
    const {
      reportType = 'THREE_TIER_STOCK',
      materialGrade,
      minThickness,
      maxThickness,
      minWidth,
      maxWidth,
      coilPackNumber,
      warehouseId,
      ownership,
      contractId,
      search,
    } = req.query;

    if (isDatabaseUrlConfigured() && ['THREE_TIER_STOCK', 'END_TO_END_TRACEABILITY', 'BOM_BACKFLUSH_VARIANCE'].includes(String(reportType))) {
      const prisma = getPrismaClient();
      const searchStr = search ? String(search).toLowerCase().trim() : '';

      if (reportType === 'THREE_TIER_STOCK') {
        const parts = await prisma.part.findMany({
          where: { active: true },
          include: {
            unit: { select: { code: true, symbol: true } },
            stockBalances: true,
            transactions: {
              where: { postingStatus: 'POSTED', transactionType: { in: ['INBOUND', 'OUTBOUND'] } },
              include: { document: { select: { documentNumber: true } } },
            },
          },
          orderBy: [{ category: 'asc' }, { partNumber: 'asc' }],
        });
        const rows = parts.map((part: any) => {
          const onHand = part.stockBalances.reduce((sum: number, row: any) => sum + Number(row.quantityOnHand || 0), 0);
          const available = part.stockBalances.reduce((sum: number, row: any) => sum + Number(row.quantityAvailable || 0), 0);
          const entered = part.transactions.filter((tx: any) => tx.transactionType === 'INBOUND').reduce((sum: number, tx: any) => sum + Math.abs(Number(tx.quantitySigned || tx.quantity)), 0);
          const issued = part.transactions.filter((tx: any) => tx.transactionType === 'OUTBOUND').reduce((sum: number, tx: any) => sum + Math.abs(Number(tx.quantitySigned || tx.quantity)), 0);
          const docs = [...new Set(part.transactions.map((tx: any) => tx.document?.documentNumber).filter(Boolean))];
          const tier = part.category === 'RAW_MATERIAL' || part.category === 'CONSUMABLE'
            ? '۱. مواد اولیه و اتصالات'
            : part.category === 'WIP_PART' ? '۲. نیمه‌ساخته حین تولید (WIP)' : '۳. محصول نهایی';
          const row = {
            tier,
            partCode: part.partNumber,
            partName: part.name,
            unit: part.unit?.code || part.unit?.symbol || '—',
            totalReceived: Number(entered.toFixed(3)),
            totalIssued: Number(issued.toFixed(3)),
            onHand: Number(onHand.toFixed(3)),
            available: Number(available.toFixed(3)),
            minStock: Number(part.minSafetyStock || 0),
            controlStatus: onHand < Number(part.minSafetyStock || 0) ? 'کمتر از نقطه سفارش' : 'موجودی استاندارد و کافی',
            documents: docs,
          };
          return row;
        }).filter((row: any) => !searchStr || Object.values(row).some(v => String(v).toLowerCase().includes(searchStr)));
        return res.json({
          success: true,
          reportType,
          source: 'POSTGRESQL_STOCK_BALANCES_AND_INVENTORY_TRANSACTIONS',
          rowCount: rows.length,
          columns: ['tier', 'partCode', 'partName', 'unit', 'totalReceived', 'totalIssued', 'onHand', 'available', 'minStock', 'controlStatus', 'documents'],
          summary: {
            totalItems: rows.length,
            rawItems: rows.filter((row: any) => row.tier.startsWith('۱')).length,
            wipItems: rows.filter((row: any) => row.tier.startsWith('۲')).length,
            finishedItems: rows.filter((row: any) => row.tier.startsWith('۳')).length,
          },
          data: rows,
        });
      }

      if (reportType === 'END_TO_END_TRACEABILITY') {
        const [transactions, coils] = await Promise.all([
          prisma.inventoryTransaction.findMany({
            where: { postingStatus: 'POSTED' },
            include: {
              document: { select: { documentNumber: true, documentType: true, referenceNumber: true } },
              part: { select: { partNumber: true, name: true } },
              materialLot: { select: { lotNumber: true, heatNumber: true, coilSerialNumber: true } },
              physicalCoil: { select: { coilId: true, coilPackNumber: true, heatNumber: true } },
              productionOperation: { include: { operation: { select: { code: true, name: true } }, plannedMachine: { select: { code: true, name: true } } } },
              warehouse: { select: { code: true, name: true } },
              unit: { select: { code: true, symbol: true } },
              manufacturingOrder: { select: { moNumber: true } },
            },
            orderBy: [{ transactionDate: 'desc' }],
            take: 10000,
          }),
          prisma.coilIssueReturnRecord.findMany({
            include: {
              manufacturingOrder: { select: { moNumber: true } },
              productionOperation: {
                include: {
                  operation: { select: { code: true, name: true } },
                  plannedMachine: { select: { code: true, name: true } },
                },
              },
              coil: {
                include: {
                  material: { select: { grade: true } },
                  part: { select: { partNumber: true, name: true } },
                  warehouse: { select: { code: true, name: true } },
                  contractAllocations: { include: { contract: { select: { contractNumber: true } } } },
                },
              },
            },
            orderBy: [{ issuedAt: 'desc' }],
            take: 10000,
          }),
        ]);
        const transactionRows = transactions.map((tx: any) => ({
          sourceType: 'INVENTORY_TRANSACTION',
          documentNumber: tx.document?.documentNumber || tx.transactionNumber,
          documentType: tx.document?.documentType || tx.transactionType,
          partCode: tx.part?.partNumber || tx.partId,
          partName: tx.part?.name || '',
          quantity: Number(tx.quantitySigned ?? tx.quantity),
          unit: tx.unitId,
          weightKg: Number(tx.weightKgSigned ?? tx.weightKg),
          coilNumber: tx.physicalCoil?.coilId || tx.materialLot?.coilSerialNumber || tx.materialLot?.lotNumber || '—',
          coilPackNumber: tx.physicalCoil?.coilPackNumber || '—',
          heatNumber: tx.physicalCoil?.heatNumber || tx.materialLot?.heatNumber || '—',
          manufacturingOrder: tx.manufacturingOrder?.moNumber || tx.manufacturingOrderId || tx.document?.referenceNumber || '—',
          warehouse: tx.warehouse ? `${tx.warehouse.code} - ${tx.warehouse.name}` : tx.warehouseId,
          contractNumber: tx.contractNumber || '—',
          operationStep: tx.productionOperation?.stepNumber || null,
          operationName: tx.productionOperation?.operation?.name || null,
          plannedMachine: tx.productionOperation?.plannedMachine ? `${tx.productionOperation.plannedMachine.code} - ${tx.productionOperation.plannedMachine.name}` : '—',
          date: tx.transactionDate.toISOString(),
        }));
        const coilRows = coils.filter((record: any) => !record.inventoryDocumentId).map((record: any) => ({
          sourceType: 'PHYSICAL_COIL_ISSUE_RETURN',
          documentNumber: record.documentNumber,
          documentType: Number(record.issuedWeightKg) > 0 ? 'COIL_ISSUE' : 'COIL_RETURN',
          partCode: record.coil?.part?.partNumber || '—',
          partName: record.coil?.part?.name || record.coil?.material?.grade || '',
          quantity: Number(record.issuedWeightKg) > 0 ? -Number(record.issuedWeightKg) : Number(record.returnedWeightKg),
          unit: 'KG',
          weightKg: Number(record.issuedWeightKg) > 0 ? -Number(record.issuedWeightKg) : Number(record.returnedWeightKg),
          coilNumber: record.coil?.coilId || record.coilId,
          coilPackNumber: record.coil?.coilPackNumber || '—',
          heatNumber: record.coil?.heatNumber || '—',
          manufacturingOrder: record.manufacturingOrder?.moNumber || record.manufacturingOrderId || '—',
          warehouse: record.coil?.warehouse ? `${record.coil.warehouse.code} - ${record.coil.warehouse.name}` : '—',
          contractNumber: record.coil?.contractAllocations?.map((a: any) => a.contract.contractNumber).join(', ') || '—',
          operationStep: record.productionOperation?.stepNumber || null,
          operationName: record.productionOperation?.operation?.name || null,
          plannedMachine: record.productionOperation?.plannedMachine ? `${record.productionOperation.plannedMachine.code} - ${record.productionOperation.plannedMachine.name}` : '—',
          date: (record.returnedAt || record.issuedAt).toISOString(),
        }));
        const rows = [...transactionRows, ...coilRows]
          .filter((row: any) => !searchStr || Object.values(row).some(v => String(v).toLowerCase().includes(searchStr)))
          .sort((a: any, b: any) => b.date.localeCompare(a.date))
          .slice(0, 10000);
        return res.json({
          success: true,
          reportType,
          source: 'POSTGRESQL_INVENTORY_LEDGER_AND_PHYSICAL_COIL_RECORDS',
          rowCount: rows.length,
          truncated: transactions.length === 10000 || coils.length === 10000,
          columns: ['sourceType', 'documentNumber', 'documentType', 'partCode', 'partName', 'quantity', 'unit', 'weightKg', 'coilNumber', 'coilPackNumber', 'heatNumber', 'manufacturingOrder', 'operationStep', 'operationName', 'plannedMachine', 'warehouse', 'contractNumber', 'date'],
          summary: { inventoryTransactions: transactions.length, coilIssueReturnRecords: coils.length, totalRows: rows.length },
          data: rows,
          limitations: [],
        });
      }

      return res.status(409).json({
        success: false,
        reportType,
        error: 'گزارش انحراف مصرف BOM تا زمان ثبت مصرف واقعی از BOM نسخه‌دار و ارتباط آن با گزارش تولید و تراکنش انبار غیرفعال است؛ داده نمونه یا عدد ساختگی نمایش داده نمی‌شود.',
        source: 'NOT_AVAILABLE_UNTIL_BOM_BACKFLUSH_IS_RELATIONAL',
      });
    }

    const { balances } = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore);
    const searchStr = search ? String(search).toLowerCase().trim() : '';

    // 1. Custom Report: 3-Tier Live Stock After Consumption (ورود به سازمان، مصرف در تولید، مانده فعلی در ۳ سطح)
    if (reportType === 'THREE_TIER_STOCK') {
      const columns = [
        'سطح کالا (Tier)',
        'کد قطعه / کالا',
        'نام قطعه / ماده اولیه',
        'واحد',
        'کل ورود به سازمان',
        'کل مصرف / خروج ثبت‌شده',
        'موجودی فعلی پس از مصرف',
        'موجودی آزاد (ATP)',
        'نقطه سفارش (حداقل)',
        'وضعیت کنترلی',
        'اسناد مرتبط (کاردکس)',
      ];

      const whFilter = warehouseId ? String(warehouseId) : '';
      const rows = partsStore
        .map(part => {
          const partBalances = balances.filter(
            b => (b.partId === part.id || b.partCode === part.code) && (!whFilter || b.warehouseId === whFilter)
          );
          const onHand = partBalances.reduce((s, b) => s + (part.unit === 'KG' ? b.physicalKg : b.physicalQty), 0);
          const available = partBalances.reduce((s, b) => s + (part.unit === 'KG' ? b.availableKg : b.availableQty), 0);

          let entered = 0;
          let consumed = 0;
          const docNos: string[] = [];

          for (const doc of inventoryDocsStore) {
            // Strictly exclude unposted drafts, reversed documents, and compensating REVERSAL documents
            if (doc.postingStatus !== 'POSTED' || doc.documentType === 'REVERSAL') continue;
            if (whFilter && doc.warehouseId !== whFilter && doc.targetWarehouseId !== whFilter) continue;

            for (const line of doc.lines) {
              if (line.partId === part.id || line.partCode === part.code) {
                const rawVal = part.unit === 'KG' ? line.quantityKg || line.quantity : line.quantity;
                const val = Number(rawVal || 0);
                if (
                  doc.documentType === 'OPENING_BALANCE' ||
                  doc.documentType === 'RECEIPT_RAW_MATERIAL' ||
                  doc.documentType === 'RECEIPT_FINISHED_GOODS'
                ) {
                  entered += Math.abs(val);
                } else if (doc.documentType === 'ADJUSTMENT') {
                  if (val >= 0) {
                    entered += val;
                  } else {
                    consumed += Math.abs(val);
                  }
                } else if (doc.documentType !== 'TRANSFER') {
                  consumed += Math.abs(val);
                } else if (whFilter) {
                  // When filtering by a single warehouse, transfers into/out of that warehouse affect its local total
                  if (doc.targetWarehouseId === whFilter) entered += Math.abs(val);
                  if (doc.warehouseId === whFilter) consumed += Math.abs(val);
                }
                if (!docNos.includes(doc.documentNumber)) docNos.push(doc.documentNumber);
              }
            }
          }

          const tierLabel =
            part.category === 'RAW_MATERIAL'
              ? '۱. مواد اولیه و اتصالات'
              : part.category === 'WIP_PART'
              ? '۲. نیمه‌ساخته حین تولید (WIP)'
              : '۳. محصول نهایی (Finished Good)';

          const minStock = part.minStock || 0;
          const statusLabel =
            onHand < minStock ? 'کمتر از نقطه سفارش (نیاز به تامین/تولید)' : 'موجودی استاندارد و کافی';

          return {
            'سطح کالا (Tier)': tierLabel,
            'کد قطعه / کالا': part.code,
            'نام قطعه / ماده اولیه': part.name,
            'واحد': part.unit === 'KG' ? 'کیلوگرم (KG)' : 'عدد (PCS)',
            'کل ورود به سازمان': Number(entered.toFixed(1)),
            'کل مصرف / خروج ثبت‌شده': Number(consumed.toFixed(1)),
            'موجودی فعلی پس از مصرف': Number(onHand.toFixed(1)),
            'موجودی آزاد (ATP)': Number(available.toFixed(1)),
            'نقطه سفارش (حداقل)': minStock,
            'وضعیت کنترلی': statusLabel,
            'اسناد مرتبط (کاردکس)': docNos.join(' ، ') || '-',
          };
        })
        .filter(r => {
          if (!searchStr) return true;
          return Object.values(r).some(v => String(v).toLowerCase().includes(searchStr));
        });

      return res.json({
        success: true,
        reportType,
        rowCount: rows.length,
        columns,
        summary: {
          totalItems: rows.length,
          rawItems: rows.filter(r => r['سطح کالا (Tier)'].startsWith('۱')).length,
          wipItems: rows.filter(r => r['سطح کالا (Tier)'].startsWith('۲')).length,
          finishedItems: rows.filter(r => r['سطح کالا (Tier)'].startsWith('۳')).length,
        },
        data: rows,
      });
    }

    // 2. Custom Report: End-to-End Document & Lot Traceability (رهگیری از ورود کلاف و ذوب تا مصرف و محصول)
    if (reportType === 'END_TO_END_TRACEABILITY') {
      const columns = [
        'شماره سند رسمی',
        'نوع سند در زنجیره',
        'تاریخ سند',
        'کد کالا / قطعه',
        'نام کالا / قطعه',
        'مقدار',
        'واحد',
        'وزن (KG)',
        'شماره کلاف / لوت (Lot)',
        'شماره ذوب (Heat No)',
        'شماره دستور کار / مرجع',
        'انبار / ایستگاه',
        'توضیحات رهگیری',
      ];

      const docTypeMap: Record<string, string> = {
        OPENING_BALANCE: '۱. ورود اولیه / اول دوره به سازمان',
        RECEIPT_RAW_MATERIAL: '۱. رسید ورود مواد اولیه به انبار',
        ISSUE_RAW_MATERIAL: '۲. حواله مصرف در خط تولید (Backflush)',
        RECEIPT_FINISHED_GOODS: '۳. رسید تولید نیمه‌ساخته (WIP) / محصول نهایی',
        ISSUE_FINISHED_GOODS: '۴. حواله خروج محصول نهایی',
        DELIVERY_CUSTOMER: '۴. حواله ارسال به مشتری (ساپکو)',
        SHIPMENT_CUSTOMER: '۴. حواله بارنامه و ارسال به خودروساز',
        TRANSFER: 'انتقال بین‌انباری / بین‌ایستگاهی',
        ADJUSTMENT: 'تعدیل انبارگردانی',
        REVERSAL: 'سند اصلاحی / ابطال',
      };

      const whFilter = warehouseId ? String(warehouseId) : '';
      const rows: any[] = [];
      for (const doc of inventoryDocsStore) {
        if (doc.postingStatus !== 'POSTED') continue;
        if (whFilter && doc.warehouseId !== whFilter && doc.targetWarehouseId !== whFilter) continue;
        for (const line of doc.lines) {
          const matchedCoil = line.lotNumber
            ? physicalCoilsStore.find(c => c.coilId === line.lotNumber || c.coilPackNumber === line.lotNumber)
            : undefined;
          const row = {
            'شماره سند رسمی': doc.documentNumber,
            'نوع سند در زنجیره': docTypeMap[doc.documentType] || doc.documentType,
            'تاریخ سند': formatToJalali(doc.documentDate),
            'کد کالا / قطعه': line.partCode,
            'نام کالا / قطعه': line.partName,
            'مقدار': line.quantity,
            'واحد': line.unit,
            'وزن (KG)': line.quantityKg,
            'شماره کلاف / لوت (Lot)': line.lotNumber || matchedCoil?.coilId || '—',
            'شماره ذوب (Heat No)': line.heatNumber || matchedCoil?.heatNumber || '—',
            'شماره دستور کار / مرجع': doc.referenceNumber || doc.contractNumber || '-',
            'انبار / ایستگاه': doc.targetWarehouseName ? `${doc.warehouseName} ← ${doc.targetWarehouseName}` : doc.warehouseName,
            'توضیحات رهگیری': line.notes || doc.auditNote || '-',
          };
          if (
            !searchStr ||
            Object.values(row).some(v => String(v).toLowerCase().includes(searchStr))
          ) {
            rows.push(row);
          }
        }
      }

      return res.json({
        success: true,
        reportType,
        rowCount: rows.length,
        columns,
        summary: {
          totalDocuments: inventoryDocsStore.filter(d => d.postingStatus === 'POSTED').length,
          totalLines: rows.length,
        },
        data: rows,
      });
    }

    // 3. Custom Report: BOM Consumption vs Standard Engineering Norm
    if (reportType === 'BOM_BACKFLUSH_VARIANCE') {
      const columns = [
        'زیرفرآیند / محصول',
        'کد ماده اولیه / اتصال مصرفی',
        'نام ماده اولیه / اتصال',
        'ضریب مصرف استاندارد BOM',
        'واحد',
        'تیراژ تولید ثبت‌شده (عدد)',
        'مصرف استاندارد مجاز',
        'مصرف واقعی کسرشده از انبار',
        'انحراف مصرف',
        'شماره ذوب / لوت مصرفی',
      ];

      // Strictly inspect un-reversed posted ledger transactions (never fabricate zero issues as equal to BOM)
      const sumIssuedByCode = (partCode: string, keyword?: string) =>
        inventoryDocsStore
          .filter(
            d =>
              d.postingStatus === 'POSTED' &&
              (d.documentType === 'ISSUE_RAW_MATERIAL' || d.documentType === 'ISSUE_FINISHED_GOODS')
          )
          .flatMap(d => d.lines)
          .filter(
            l =>
              l.partCode === partCode &&
              (!keyword || (l.notes || '').includes(keyword) || (l.lotNumber || '').includes(keyword))
          )
          .reduce((s, l) => s + (Number(l.quantity) || 0), 0);

      const sumProducedByCode = (partCode: string) =>
        inventoryDocsStore
          .filter(d => d.postingStatus === 'POSTED' && d.documentType === 'RECEIPT_FINISHED_GOODS')
          .flatMap(d => d.lines)
          .filter(l => l.partCode === partCode)
          .reduce((s, l) => s + (Number(l.quantity) || 0), 0);

      const getDistinctLots = (partCode: string) => {
        const lots = inventoryDocsStore
          .filter(d => d.postingStatus === 'POSTED' && d.documentType === 'ISSUE_RAW_MATERIAL')
          .flatMap(d => d.lines)
          .filter(l => l.partCode === partCode && (l.heatNumber || l.lotNumber))
          .map(l => [l.heatNumber, l.lotNumber].filter(Boolean).join(' / '));
        return [...new Set(lots)].join(' ، ') || '—';
      };

      const mainProduced = sumProducedByCode('WIP-ECU-MAIN-BRK');
      const compProduced = sumProducedByCode('WIP-ECU-COMP-BRK');
      const fgProduced = sumProducedByCode('SAPCO-ASY-ECU-BRK-01');

      const mainCoilStd = Number((mainProduced * 0.98).toFixed(2));
      const compCoilStd = Number((compProduced * 0.47).toFixed(2));
      const totalCoilStd = mainCoilStd + compCoilStd;

      const coilIssuedTotal = sumIssuedByCode('RM-COIL-DC01A-2.0-1140');
      const mainCoilActual =
        totalCoilStd > 0 ? Number((coilIssuedTotal * (mainCoilStd / totalCoilStd)).toFixed(2)) : coilIssuedTotal;
      const compCoilActual =
        totalCoilStd > 0 ? Number((coilIssuedTotal * (compCoilStd / totalCoilStd)).toFixed(2)) : 0;

      const nutsActual = sumIssuedByCode('FST-NUT-WELD-M6');
      const boltsActual = sumIssuedByCode('FST-BOLT-WELD-M6-20');
      const mainForAsyActual = sumIssuedByCode('WIP-ECU-MAIN-BRK');

      const formatVariance = (actual: number, std: number, unit: string) => {
        const diff = Number((actual - std).toFixed(2));
        if (Math.abs(diff) < 0.05) return '۰ (منطبق با BOM)';
        return `${diff > 0 ? '+' : ''}${diff} ${unit}`;
      };

      const coilTrace = getDistinctLots('RM-COIL-DC01A-2.0-1140');

      const rows = [
        {
          'زیرفرآیند / محصول': 'صفحه براکت اصلی (WIP-ECU-MAIN-BRK)',
          'کد ماده اولیه / اتصال مصرفی': 'RM-COIL-DC01A-2.0-1140',
          'نام ماده اولیه / اتصال': 'رول ورق روغنی DC01A ضخامت ۲ عرض ۱۱۴۰',
          'ضریب مصرف استاندارد BOM': 0.98,
          'واحد': 'KG',
          'تیراژ تولید ثبت‌شده (عدد)': mainProduced,
          'مصرف استاندارد مجاز': mainCoilStd,
          'مصرف واقعی کسرشده از انبار': mainCoilActual,
          'انحراف مصرف': formatVariance(mainCoilActual, mainCoilStd, 'KG'),
          'شماره ذوب / لوت مصرفی': coilTrace,
        },
        {
          'زیرفرآیند / محصول': 'صفحه براکت اصلی (WIP-ECU-MAIN-BRK)',
          'کد ماده اولیه / اتصال مصرفی': 'FST-NUT-WELD-M6',
          'نام ماده اولیه / اتصال': 'مهره جوشی چهارگوش M6 (۱۵ عدد در قطعه)',
          'ضریب مصرف استاندارد BOM': 15,
          'واحد': 'PCS',
          'تیراژ تولید ثبت‌شده (عدد)': mainProduced,
          'مصرف استاندارد مجاز': mainProduced * 15,
          'مصرف واقعی کسرشده از انبار': nutsActual,
          'انحراف مصرف': formatVariance(nutsActual, mainProduced * 15, 'PCS'),
          'شماره ذوب / لوت مصرفی': getDistinctLots('FST-NUT-WELD-M6'),
        },
        {
          'زیرفرآیند / محصول': 'قطعه مکمل براکت (WIP-ECU-COMP-BRK)',
          'کد ماده اولیه / اتصال مصرفی': 'RM-COIL-DC01A-2.0-1140',
          'نام ماده اولیه / اتصال': 'رول ورق روغنی DC01A ضخامت ۲ عرض ۱۱۴۰',
          'ضریب مصرف استاندارد BOM': 0.47,
          'واحد': 'KG',
          'تیراژ تولید ثبت‌شده (عدد)': compProduced,
          'مصرف استاندارد مجاز': compCoilStd,
          'مصرف واقعی کسرشده از انبار': compCoilActual,
          'انحراف مصرف': formatVariance(compCoilActual, compCoilStd, 'KG'),
          'شماره ذوب / لوت مصرفی': coilTrace,
        },
        {
          'زیرفرآیند / محصول': 'قطعه مکمل براکت (WIP-ECU-COMP-BRK)',
          'کد ماده اولیه / اتصال مصرفی': 'FST-BOLT-WELD-M6-20',
          'نام ماده اولیه / اتصال': 'پیچ جوشی پایه فلنج‌دار M6×20 (۲ عدد در قطعه)',
          'ضریب مصرف استاندارد BOM': 2,
          'واحد': 'PCS',
          'تیراژ تولید ثبت‌شده (عدد)': compProduced,
          'مصرف استاندارد مجاز': compProduced * 2,
          'مصرف واقعی کسرشده از انبار': boltsActual,
          'انحراف مصرف': formatVariance(boltsActual, compProduced * 2, 'PCS'),
          'شماره ذوب / لوت مصرفی': getDistinctLots('FST-BOLT-WELD-M6-20'),
        },
        {
          'زیرفرآیند / محصول': 'مجموعه نهایی براکت ضدسرقت (SAPCO-ASY-ECU-BRK-01)',
          'کد ماده اولیه / اتصال مصرفی': 'WIP-ECU-MAIN-BRK + WIP-ECU-COMP-BRK',
          'نام ماده اولیه / اتصال': 'زیرمجموعه‌های براکت اصلی (۱ عدد) + قطعه مکمل (۱ عدد)',
          'ضریب مصرف استاندارد BOM': 1,
          'واحد': 'SET',
          'تیراژ تولید ثبت‌شده (عدد)': fgProduced,
          'مصرف استاندارد مجاز': fgProduced,
          'مصرف واقعی کسرشده از انبار': mainForAsyActual,
          'انحراف مصرف': formatVariance(mainForAsyActual, fgProduced, 'SET'),
          'شماره ذوب / لوت مصرفی': getDistinctLots('WIP-ECU-MAIN-BRK'),
        },
      ].filter(r => {
        if (!searchStr) return true;
        return Object.values(r).some(v => String(v).toLowerCase().includes(searchStr));
      });

      return res.json({
        success: true,
        reportType,
        rowCount: rows.length,
        columns,
        summary: { totalComponentsTracked: rows.length },
        data: rows,
      });
    }

    let reportCoils: PhysicalCoil[] = physicalCoilsStore;
    let reportBalances = balances;
    let reportContracts = contractsStore;

    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const [dbStock, dbContractsResult, dbCoilRows] = await Promise.all([
        queryDetailedStockBalancesFromDb(prisma, partsStore),
        queryContractsAndSapcoAccountFromDb(prisma),
        prisma.physicalCoil.findMany({
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
            material: { select: { grade: true } },
            warehouse: { select: { id: true, code: true, name: true } },
            warehouseLocation: { select: { code: true } },
            contractAllocations: {
              include: { contract: { select: { id: true, contractNumber: true } } },
              orderBy: { createdAt: 'asc' },
            },
          },
          orderBy: { receiptDate: 'asc' },
        }),
      ]);
      reportBalances = dbStock.balances;
      reportContracts = dbContractsResult.contracts;
      reportCoils = dbCoilRows.map((row: any) => {
        const appPart = partsStore.find(part => part.code === row.part?.partNumber);
        return {
          id: row.id,
          coilId: row.coilId,
          coilPackNumber: row.coilPackNumber,
          partId: appPart?.id || row.partId || '',
          partCode: row.part?.partNumber || '',
          partName: row.part?.name || '',
          materialGrade: row.material?.grade || '',
          heatNumber: row.heatNumber || '',
          thicknessMm: Number(row.thicknessMm),
          widthMm: Number(row.widthMm),
          originalWeightKg: Number(row.originalWeightKg),
          remainingWeightKg: Number(row.remainingWeightKg),
          warehouseId: row.warehouse?.code || row.warehouseId,
          warehouseName: row.warehouse?.name || '',
          warehouseLocationCode: row.warehouseLocation?.code || '',
          ownership: row.ownership,
          qualityStatus: row.qualityStatus,
          physicalStatus: row.physicalStatus,
          supplierName: row.supplierName || '',
          receiptDate: row.receiptDate instanceof Date ? row.receiptDate.toISOString() : String(row.receiptDate),
          allocations: (row.contractAllocations || []).map((allocation: any) => ({
            contractId: allocation.contractId,
            contractNumber: allocation.contract?.contractNumber || allocation.contractId,
            coilId: row.id,
            allocatedWeightKg: Number(allocation.allocatedWeightKg),
            ownership: allocation.ownership,
            notes: allocation.notes || undefined,
          })),
        } as PhysicalCoil;
      });
    }

    const reportData = buildCustomInventoryReport({
      reportType: reportType as any,
      coils: reportCoils,
      stockBalances: reportBalances,
      contracts: reportContracts,
      filters: {
        materialGrade: materialGrade ? String(materialGrade) : undefined,
        minThickness: minThickness ? Number(minThickness) : undefined,
        maxThickness: maxThickness ? Number(maxThickness) : undefined,
        minWidth: minWidth ? Number(minWidth) : undefined,
        maxWidth: maxWidth ? Number(maxWidth) : undefined,
        coilPackNumber: coilPackNumber ? String(coilPackNumber) : undefined,
        warehouseId: warehouseId ? String(warehouseId) : undefined,
        ownership: ownership ? (String(ownership) as StockOwnership) : undefined,
        contractId: contractId ? String(contractId) : undefined,
        search: search ? String(search) : undefined,
      },
    });

    res.json({
      success: true,
      reportType,
      rowCount: reportData.rows.length,
      columns: reportData.columns,
      summary: reportData.summary,
      data: reportData.rows,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ایجاد گزارش سفارشی انبار',
    });
  }
});

apiRouter.get('/inventory/report-configs', async (_req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const data = getFallbackSavedReportConfigs();
      return res.json({ success: true, count: data.length, data });
    }
    const records = await getPrismaClient().savedReportConfig.findMany({
      orderBy: { updatedAt: 'desc' },
    });
    const data: SavedReportConfig[] = records.map(record => ({
      id: record.id,
      name: record.name,
      reportType: record.reportType as SavedReportConfig['reportType'],
      selectedColumns: Array.isArray(record.selectedColumns) ? record.selectedColumns as string[] : [],
      groupBy: Array.isArray(record.groupBy) ? record.groupBy as string[] : [],
      filters: record.filters && typeof record.filters === 'object' && !Array.isArray(record.filters)
        ? record.filters as Record<string, any>
        : {},
      sortBy: record.sortBy || undefined,
      sortOrder: record.sortOrder === 'desc' ? 'desc' : 'asc',
      createdAt: record.createdAt.toISOString(),
    }));
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'خطا در دریافت پیکربندی گزارش‌ها',
    });
  }
});

apiRouter.post('/inventory/report-configs', async (req: Request, res: Response) => {
  try {
    const payload = req.body || {};
    const allowedReportTypes = new Set([
      'THREE_TIER_STOCK',
      'END_TO_END_TRACEABILITY',
      'BOM_BACKFLUSH_VARIANCE',
      'COILS_SUMMARY',
      'COIL_PACK_INQUIRY',
      'CONTRACT_STOCK',
      'WAREHOUSE_STOCK',
      'STOCK_BY_WAREHOUSE',
      'OWNERSHIP_REPORT',
      'CUSTOM',
    ]);
    if (typeof payload.name !== 'string' || !payload.name.trim() || !allowedReportTypes.has(payload.reportType)) {
      return res.status(400).json({ success: false, error: 'نام معتبر گزارش و نوع گزارش مجاز الزامی است.' });
    }

    if (!isDatabaseUrlConfigured()) {
      const data = saveFallbackReportConfig(payload);
      return res.status(201).json({ success: true, message: 'قالب گزارش سفارشی با موفقیت ذخیره شد.', data });
    }

    const id = typeof payload.id === 'string' && payload.id.trim()
      ? payload.id.trim()
      : `REP-CFG-${Date.now()}`;
    const selectedColumns = Array.isArray(payload.selectedColumns)
      ? payload.selectedColumns.filter((value: unknown): value is string => typeof value === 'string')
      : [];
    const groupBy = Array.isArray(payload.groupBy)
      ? payload.groupBy.filter((value: unknown): value is string => typeof value === 'string')
      : [];
    const filters = payload.filters && typeof payload.filters === 'object' && !Array.isArray(payload.filters)
      ? payload.filters
      : {};
    const sortBy = typeof payload.sortBy === 'string' && payload.sortBy.trim() ? payload.sortBy.trim() : null;
    const sortOrder = payload.sortOrder === 'desc' ? 'desc' : 'asc';

    const record = await getPrismaClient().savedReportConfig.upsert({
      where: { id },
      create: {
        id,
        name: payload.name.trim(),
        reportType: payload.reportType,
        selectedColumns,
        groupBy,
        filters,
        sortBy,
        sortOrder,
      },
      update: {
        name: payload.name.trim(),
        reportType: payload.reportType,
        selectedColumns,
        groupBy,
        filters,
        sortBy,
        sortOrder,
      },
    });

    const data: SavedReportConfig = {
      id: record.id,
      name: record.name,
      reportType: record.reportType as SavedReportConfig['reportType'],
      selectedColumns,
      groupBy,
      filters,
      sortBy: record.sortBy || undefined,
      sortOrder: record.sortOrder === 'desc' ? 'desc' : 'asc',
      createdAt: record.createdAt.toISOString(),
    };
    res.status(201).json({ success: true, message: 'پیکربندی گزارش در PostgreSQL ذخیره شد.', data });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'خطا در ذخیره پیکربندی گزارش در PostgreSQL',
    });
  }
});

apiRouter.delete('/inventory/report-configs/:id', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'], 'حذف قالب گزارش')) {
      return;
    }
    const { id } = req.params;
    if (!isDatabaseUrlConfigured()) {
      const deleted = deleteFallbackReportConfig(id);
      if (!deleted) {
        return res.status(404).json({ success: false, error: 'قالب گزارش ذخیره‌شده یافت نشد.' });
      }
      return res.json({ success: true, message: 'قالب گزارش ذخیره‌شده حذف شد.' });
    }

    await getPrismaClient().savedReportConfig.delete({ where: { id } });
    return res.json({ success: true, message: 'پیکربندی گزارش از PostgreSQL حذف شد.' });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'خطا در حذف پیکربندی گزارش',
    });
  }
});

/**
 * 16.15. Data Import & Export with Formula Injection Protection
 */
apiRouter.get('/inventory/import/templates/:type', (req: Request, res: Response) => {
  const { type } = req.params;
  const templates: Record<string, any> = {
    PARTS: {
      type: 'PARTS',
      title: 'قالب اکسل ورود کاتالوگ قطعات و ورق‌ها',
      columns: [
        { key: 'code', titlePersian: 'کد کالا / قطعه', required: true, example: 'SAPCO-DC04-0.8' },
        { key: 'name', titlePersian: 'شرح قطعه', required: true, example: 'کویل ورق روغنی کشش عمیق DC04 ضخامت ۰.۸' },
        { key: 'category', titlePersian: 'دسته کالا (RAW_MATERIAL / FINISHED_GOOD / WIP)', required: true, example: 'RAW_MATERIAL' },
        { key: 'unit', titlePersian: 'واحد سنجش (KG / PCS)', required: true, example: 'KG' },
        { key: 'materialGrade', titlePersian: 'گرید متریال', required: false, example: 'DC04' },
        { key: 'thicknessMm', titlePersian: 'ضخامت (mm)', required: false, example: '0.8' },
        { key: 'weightPerUnitKg', titlePersian: 'وزن واحد (kg)', required: false, example: '1' },
      ],
      sampleRows: [
        { code: 'SAPCO-DC04-0.8', name: 'کویل ورق روغنی DC04 ضخامت 0.8mm ساپکو', category: 'RAW_MATERIAL', unit: 'KG', materialGrade: 'DC04', thicknessMm: '0.8', weightPerUnitKg: '1' },
      ],
    },
    PHYSICAL_COILS: {
      type: 'PHYSICAL_COILS',
      title: 'قالب اکسل ورود کلاف‌های فیزیکی و شماره پکینگ',
      columns: [
        { key: 'coilId', titlePersian: 'شناسه کویل کارخانه / ساپکو', required: true, example: 'COIL-1403-9001' },
        { key: 'coilPackNumber', titlePersian: 'شماره پکینگ ساپکو', required: true, example: 'CP-4401' },
        { key: 'partCode', titlePersian: 'کد قطعه / ورق', required: true, example: 'SAPCO-DC04-0.8' },
        { key: 'materialGrade', titlePersian: 'گرید ورق', required: true, example: 'DC04' },
        { key: 'thicknessMm', titlePersian: 'ضخامت (mm)', required: true, example: '0.8' },
        { key: 'widthMm', titlePersian: 'عرض (mm)', required: true, example: '1250' },
        { key: 'weightKg', titlePersian: 'وزن فیزیکی (kg)', required: true, example: '14500' },
        { key: 'warehouseId', titlePersian: 'کد انبار', required: true, example: 'WH-RAW' },
        { key: 'ownership', titlePersian: 'مالکیت (SAPCO_SUPPLIER_OWNED / COMPANY_OWNED)', required: true, example: 'SAPCO_SUPPLIER_OWNED' },
        { key: 'contractNumber', titlePersian: 'شماره قرارداد ساپکو (اختیاری)', required: false, example: 'CNT-SAPCO-1403-Q3' },
      ],
      sampleRows: [
        { coilId: 'COIL-1403-9001', coilPackNumber: 'CP-4401', partCode: 'SAPCO-DC04-0.8', materialGrade: 'DC04', thicknessMm: '0.8', widthMm: '1250', weightKg: '14500', warehouseId: 'WH-RAW', ownership: 'SAPCO_SUPPLIER_OWNED', contractNumber: 'CNT-SAPCO-1403-Q3' },
      ],
    },
    OPENING_BALANCES: {
      type: 'OPENING_BALANCES',
      title: 'قالب اکسل سند موجودی اول دوره',
      columns: [
        { key: 'partCode', titlePersian: 'کد کالا', required: true, example: 'SAPCO-DC04-0.8' },
        { key: 'warehouseId', titlePersian: 'کد انبار', required: true, example: 'WH-RAW' },
        { key: 'quantity', titlePersian: 'مقدار اول دوره', required: true, example: '25000' },
        { key: 'unit', titlePersian: 'واحد', required: true, example: 'KG' },
        { key: 'ownership', titlePersian: 'مالکیت', required: true, example: 'SAPCO_SUPPLIER_OWNED' },
        { key: 'lotNumber', titlePersian: 'شماره بچ / پکینگ', required: false, example: 'CP-1001' },
      ],
      sampleRows: [
        { partCode: 'SAPCO-DC04-0.8', warehouseId: 'WH-RAW', quantity: '25000', unit: 'KG', ownership: 'SAPCO_SUPPLIER_OWNED', lotNumber: 'CP-1001' },
      ],
    },
    CONTRACTS: {
      type: 'CONTRACTS',
      title: 'قالب اکسل ورود قراردادها و سهمیه‌های مشتری/ساپکو',
      columns: [
        { key: 'contractNumber', titlePersian: 'شماره قرارداد', required: true, example: 'CNT-SAPCO-1403-Q4' },
        { key: 'title', titlePersian: 'عنوان / موضوع قرارداد', required: true, example: 'تأمین ورق DC04 و براکت رام' },
        { key: 'customerName', titlePersian: 'نام مشتری / طرف حساب', required: true, example: 'شرکت ساپکو' },
        { key: 'contractType', titlePersian: 'نوع قرارداد (HYBRID / SAPCO_CONSIGNMENT / CUSTOMER_SUPPLIED / PRODUCT_DELIVERY)', required: false, example: 'HYBRID' },
        { key: 'materialGrade', titlePersian: 'گرید مواد', required: true, example: 'DC04' },
        { key: 'allocatedWeightKg', titlePersian: 'سهمیه وزنی کل (کیلوگرم)', required: true, example: '120000' },
        { key: 'openingBalanceKg', titlePersian: 'موجودی اول دوره (kg)', required: false, example: '15000' },
        { key: 'startDate', titlePersian: 'تاریخ شروع (YYYY-MM-DD)', required: true, example: '2024-10-01' },
        { key: 'endDate', titlePersian: 'تاریخ پایان (YYYY-MM-DD)', required: true, example: '2025-01-20' },
      ],
      sampleRows: [
        { contractNumber: 'CNT-SAPCO-1403-Q4', title: 'سهمیه ورق DC04 پاییز ساپکو', customerName: 'شرکت ساپکو', contractType: 'HYBRID', materialGrade: 'DC04', allocatedWeightKg: '120000', openingBalanceKg: '15000', startDate: '2024-10-01', endDate: '2025-01-20' },
      ],
    },
    MACHINES: {
      type: 'MACHINES',
      title: 'قالب اکسل ورود لیست ماشین‌آلات و تجهیزات کارخانه',
      columns: [
        { key: 'code', titlePersian: 'کد ماشین', required: true, example: 'PRS-160T-01' },
        { key: 'name', titlePersian: 'نام ماشین', required: true, example: 'پرس ضربه‌ای ۱۶۰ تن شماره ۱' },
        { key: 'productionLine', titlePersian: 'خط تولید (SHEARING / PRESS / SPOT_WELD / CO2_WELD / PAINT / ASSEMBLY / PACKAGING)', required: false, example: 'PRESS' },
        { key: 'processType', titlePersian: 'فرآیند اصلی (اختیاری - مثلاً PUNCH_FORM / SHEARING / SPOT_WELD)', required: false, example: 'PUNCH_FORM' },
        { key: 'tonnage', titlePersian: 'تناژ (تن)', required: false, example: '160' },
        { key: 'location', titlePersian: 'سالن استقرار', required: false, example: 'سالن پرسکاری' },
        { key: 'status', titlePersian: 'وضعیت (ACTIVE / MAINTENANCE / BREAKDOWN / IDLE)', required: false, example: 'ACTIVE' },
        { key: 'bolsterSize', titlePersian: 'ابعاد میز (اختیاری)', required: false, example: '1200x800 mm' },
        { key: 'strokeLengthMm', titlePersian: 'کورس ضربه (mm)', required: false, example: '160' },
        { key: 'strokesPerMinute', titlePersian: 'سرعت ضربه (SPM)', required: false, example: '45' },
        { key: 'shearingMode', titlePersian: 'نوع گیوتین (COIL_TO_BAND / SHEET_TO_BLANK / BOTH)', required: false, example: '' },
        { key: 'toolingHeads', titlePersian: 'سری‌های پرس‌جوش (با کاما جدا شود)', required: false, example: '' },
        { key: 'maxConcurrentParts', titlePersian: 'ظرفیت هم‌زمان (خط رنگ)', required: false, example: '1' },
        { key: 'operatorName', titlePersian: 'اپراتور مسئول (اختیاری)', required: false, example: '' },
      ],
      sampleRows: [
        {
          code: 'PRS-160T-01',
          name: 'پرس ضربه‌ای ۱۶۰ تن شماره ۱',
          productionLine: 'PRESS',
          processType: 'PUNCH_FORM',
          tonnage: '160',
          location: 'سالن پرسکاری',
          status: 'ACTIVE',
          bolsterSize: '1200x800 mm',
          strokeLengthMm: '160',
          strokesPerMinute: '45',
          shearingMode: '',
          toolingHeads: '',
          maxConcurrentParts: '1',
          operatorName: '',
        },
        {
          code: 'GUI-COIL-01',
          name: 'گیوتین رول‌بازکن و برش باند شماره ۱',
          productionLine: 'SHEARING',
          processType: 'SHEARING',
          tonnage: '0',
          location: 'سالن برشکاری',
          status: 'ACTIVE',
          bolsterSize: '',
          strokeLengthMm: '',
          strokesPerMinute: '',
          shearingMode: 'COIL_TO_BAND',
          toolingHeads: '',
          maxConcurrentParts: '1',
          operatorName: '',
        },
        {
          code: 'SPT-WLD-01',
          name: 'پرس جوش چندمنظوره شماره ۱',
          productionLine: 'SPOT_WELD',
          processType: 'SPOT_WELD',
          tonnage: '0',
          location: 'سالن جوشکاری',
          status: 'ACTIVE',
          bolsterSize: '',
          strokeLengthMm: '',
          strokesPerMinute: '',
          shearingMode: '',
          toolingHeads: 'نقطه‌جوش, پیچ‌جوش, مهره‌جوش',
          maxConcurrentParts: '1',
          operatorName: '',
        },
      ],
    },
  };

  const tmpl = templates[type.toUpperCase()] || templates.PARTS;
  res.json({ success: true, data: tmpl });
});

apiRouter.get('/inventory/units', (_req: Request, res: Response) => {
  res.json({ success: true, count: unitsStore.length, data: unitsStore });
});

apiRouter.post('/inventory/units', async (req: Request, res: Response) => {
  const { symbol, title, description, conversionFactorToKg } = req.body;
  if (!symbol || !title) {
    return res.status(400).json({ success: false, error: 'نماد و عنوان واحد الزامی هستند.' });
  }
  const upperSymbol = symbol.trim().toUpperCase();
  const existing = unitsStore.find(u => u.symbol.toUpperCase() === upperSymbol);
  if (existing) {
    return res.json({ success: true, message: 'واحد قبلاً وجود داشت.', data: existing });
  }
  const newUnit: UnitDefinition = {
    id: `UNIT-${upperSymbol}`,
    symbol: upperSymbol,
    title: title.trim(),
    description: description || '',
    conversionFactorToKg: Number(conversionFactorToKg) || 1,
  };
  unitsStore.push(newUnit);
  await syncUnitsToPostgres([newUnit]);
  await persistInventoryAppState();
  res.status(201).json({ success: true, message: `واحد «${upperSymbol}» با موفقیت اضافه شد.`, data: newUnit });
});

apiRouter.get('/inventory/customers', (_req: Request, res: Response) => {
  res.json({ success: true, count: customersStore.length, data: customersStore });
});

apiRouter.post('/inventory/customers', async (req: Request, res: Response) => {
  const { code, name, contractType, phone, email } = req.body;
  if (!name) {
    return res.status(400).json({ success: false, error: 'نام مشتری الزامی است.' });
  }
  const custName = name.trim();
  const existing = customersStore.find(c => c.name.toLowerCase() === custName.toLowerCase());
  if (existing) {
    return res.json({ success: true, message: 'مشتری قبلاً وجود داشت.', data: existing });
  }
  const custCode = code || `CUST-${custName.replace(/\s+/g, '-').toUpperCase().slice(0, 15)}`;
  const newCust: CustomerDefinition = {
    id: custCode,
    code: custCode,
    name: custName,
    contractType: contractType || 'خرید قطعات و ورق',
    phone: phone || '',
    email: email || '',
  };
  customersStore.push(newCust);
  await syncCustomersToPostgres([newCust]);
  await persistInventoryAppState();
  res.status(201).json({ success: true, message: `مشتری «${custName}» با موفقیت ثبت شد.`, data: newCust });
});

apiRouter.post('/inventory/import/create-missing-master-data', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'WAREHOUSE_KEEPER', 'PRODUCTION_MANAGER'], 'ایجاد اطلاعات پایه از اکسل')) {
      return;
    }
    const { units = [], categories = [], parts = [], warehouses = [], customers = [] } = req.body;
    let addedCount = 0;
    const syncedParts: Part[] = [];

    // 1. Add missing units
    for (const u of units) {
      const sym = (u.symbol || u.title || '').toString().trim().toUpperCase();
      if (!sym) continue;
      if (!unitsStore.some(existing => existing.symbol.toUpperCase() === sym)) {
        unitsStore.push({
          id: `UNIT-${sym}`,
          symbol: sym,
          title: u.title || `واحد ${sym}`,
          description: 'تعریف‌شده به طور خودکار در زمان آپلود اکسل',
          conversionFactorToKg: 1,
        });
        addedCount++;
      }
    }

    // 2. Add missing warehouses
    for (const w of warehouses) {
      const code = (w.code || w.id || '').toString().trim();
      const name = (w.name || w.title || code).toString().trim();
      if (!code) continue;
      if (!warehousesStore.some(existing => existing.id.toUpperCase() === code.toUpperCase() || existing.code.toUpperCase() === code.toUpperCase())) {
        warehousesStore.push({
          id: code,
          code,
          name: name || `انبار ${code}`,
          type: 'RAW_MATERIALS',
          managerName: 'سرپرست انبار',
          locations: ['LOC-01', 'LOC-A1'],
        });
        addedCount++;
      }
    }

    // 3. Add missing customers
    for (const c of customers) {
      const name = (c.name || c.title || '').toString().trim();
      if (!name) continue;
      if (!customersStore.some(existing => existing.name.toLowerCase() === name.toLowerCase())) {
        const custCode = c.code || `CUST-${name.replace(/\s+/g, '-').toUpperCase().slice(0, 15)}`;
        customersStore.push({
          id: custCode,
          code: custCode,
          name,
          contractType: 'تامین قطعات و مواد',
          phone: '',
        });
        addedCount++;
      }
    }

    // 4. Add missing parts
    let postedOpeningDocsCount = 0;
    const openingDocsToPersistInDb: InventoryDocument[] = [];
    for (const p of parts) {
      const extracted = extractPartRowFields(p);
      const code = extracted.code || (p.code || p.partCode || '').toString().trim();
      const name = extracted.name || (p.name || p.partName || code).toString().trim();
      if (!code) continue;

      let foundPart = partsStore.find(existing => existing.code.toUpperCase() === code.toUpperCase());
      if (!foundPart) {
        const createdPart: Part = {
          id: `PRT-IMP-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          code,
          name: name || `قطعه کد ${code}`,
          category: extracted.category,
          unit: extracted.unit,
          weightPerUnitKg: extracted.weightPerUnitKg || 1,
          materialGrade: extracted.materialGrade || 'DC04',
          thicknessMm: extracted.thicknessMm || 0.8,
          carModel: extracted.carModel,
          sapcoCode: extracted.sapcoCode,
          minStock: extracted.minStock || 0,
          maxStock: extracted.maxStock,
          leadTimeDays: extracted.leadTimeDays,
          isDemo: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        partsStore.unshift(createdPart);
        syncedParts.push(createdPart);
        addedCount++;
        foundPart = createdPart;
      }
      const partObj: Part = foundPart;

      // Check if quantity / stock was supplied for this missing part row
      const initQty = extracted.openingQty;
      if (initQty > 0) {
        const whId = p.warehouseId || p.warehouseCode || (partObj.category === 'FINISHED_GOOD' ? 'WH-FINISHED' : 'WH-RAW');
        const wh = warehousesStore.find(w => w.id === whId || w.code === whId) || warehousesStore[0];
        const explicitLot = p.lotNumber ? String(p.lotNumber).trim() : '';
        const openDocId = `DOC-OPEN-AUTO-${Date.now()}-${postedOpeningDocsCount}`;
        const openDoc: InventoryDocument = {
          id: openDocId,
          documentNumber: `OB-${Math.floor(10000 + Math.random() * 90000)}-${postedOpeningDocsCount}`,
          documentType: 'OPENING_BALANCE',
          documentDate: new Date().toISOString(),
          documentStatus: 'DRAFT',
          postingStatus: 'UNPOSTED',
          warehouseId: wh.id,
          warehouseName: wh.name,
          ownership: p.ownership || 'COMPANY_OWNED',
          lines: [
            {
              id: `LINE-OPEN-${Date.now()}-${postedOpeningDocsCount}`,
              documentId: openDocId,
              lineNumber: 1,
              partId: partObj.id,
              partCode: partObj.code,
              partName: partObj.name,
              lotNumber: explicitLot || undefined,
              ownership: p.ownership || 'COMPANY_OWNED',
              locationCode: wh.locations?.[0] || undefined,
              quantity: initQty,
              unit: partObj.unit,
              quantityKg: partObj.unit === 'KG' ? initQty : initQty * (partObj.weightPerUnitKg || 1),
              qualityStatus: 'AVAILABLE',
            },
          ],
          totalQuantity: initQty,
          totalWeightKg: partObj.unit === 'KG' ? initQty : initQty * (partObj.weightPerUnitKg || 1),
          createdByUid: 'USR-AUTO-IMPORT',
          createdByName: 'ورود خودکار اکسل',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        if (isDatabaseUrlConfigured()) {
          // Defer posting until master data is persisted in PostgreSQL; DB is authoritative.
          openingDocsToPersistInDb.push(openDoc);
        } else {
          const postRes = atomicPostDocument(openDoc, inventoryDocsStore, reservationsStore, partsStore, {
            uid: 'USR-AUTO-IMPORT',
            displayName: 'ورود خودکار اکسل',
          }, serverQcHoldStore);
          if (postRes.success) {
            inventoryDocsStore.unshift(openDoc);
            if (postRes.auditRecord) auditLogsStore.unshift(postRes.auditRecord);
            applyPostedDocumentSideEffects(openDoc);
            postedOpeningDocsCount++;
          }
        }
      }
    }

    const pgErrors: string[] = [];
    const collectSyncRes = (syncRes: PostgresSyncResult) => {
      if (!syncRes.attempted) return;
      if (syncRes.error) {
        pgErrors.push(syncRes.error);
      } else if (syncRes.skippedMissingSchema) {
        pgErrors.push('جداول پایگاه داده PostgreSQL آماده نیستند؛ همگام‌سازی اطلاعات پایه متوقف شد.');
      }
    };
    collectSyncRes(await syncUnitsToPostgres(unitsStore));
    collectSyncRes(await syncWarehousesToPostgres(warehousesStore));
    collectSyncRes(await syncCustomersToPostgres(customersStore));
    if (syncedParts.length > 0) {
      collectSyncRes(await syncPartsToPostgres(syncedParts));
    }
    if (pgErrors.length > 0) {
      return res.status(500).json({
        success: false,
        error: `خطا در ذخیره‌سازی اطلاعات پایه در PostgreSQL: ${pgErrors.join(' | ')}`,
      });
    }
    if (isDatabaseUrlConfigured() && openingDocsToPersistInDb.length > 0) {
      const importUser = { uid: 'USR-AUTO-IMPORT', displayName: 'ورود خودکار اکسل' };
      for (const docToDb of openingDocsToPersistInDb) {
        const dbDocRes = await postDocumentInDbTransaction(docToDb, importUser);
        if (!dbDocRes.success) {
          return res.status(dbDocRes.statusCode || 500).json({
            success: false,
            error: dbDocRes.error || 'خطا در ثبت سند اول دوره در PostgreSQL',
            code: dbDocRes.errorCode,
          });
        }
        if (!dbDocRes.idempotentReplay) {
          inventoryDocsStore.unshift(docToDb);
          applyPostedDocumentSideEffects(docToDb);
          postedOpeningDocsCount++;
        }
      }
    }
    await persistInventoryAppState();
    const persistedTarget = isDatabaseUrlConfigured() ? 'POSTGRESQL' : 'HYBRID_DURABLE_DISK';

    res.json({
      success: true,
      persistedTarget,
      message:
        persistedTarget === 'POSTGRESQL'
          ? `تعداد ${addedCount} عنوان با موفقیت در پایگاه داده اصلی (PostgreSQL) و اطلاعات پایه سیستم افزوده شد.${
              postedOpeningDocsCount > 0 ? ` همچنین سند موجودی اول دوره برای ${postedOpeningDocsCount} کالا در انبار صادر شد.` : ''
            }`
          : `تعداد ${addedCount} عنوان با موفقیت در پایگاه داده پایدار محلی (Durable Disk Storage) افزوده شد.${
              postedOpeningDocsCount > 0 ? ` همچنین سند موجودی اول دوره برای ${postedOpeningDocsCount} کالا در انبار صادر شد.` : ''
            }`,
      addedCount,
      postedOpeningDocsCount,
      units: unitsStore,
      warehouses: warehousesStore,
      customers: customersStore,
      parts: partsStore,
      partsCount: partsStore.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت خودکار اطلاعات پایه',
    });
  }
});

apiRouter.post('/inventory/import/validate', (req: Request, res: Response) => {
  try {
    const { batchType, rows } = req.body;
    if (!batchType || !Array.isArray(rows)) {
      return res.status(400).json({ success: false, error: 'نوع دسته و ردیف‌های ورودی مشخص نشده است.' });
    }

    const validation = validateImportBatchRows(
      batchType,
      rows,
      partsStore,
      contractsStore,
      warehousesStore
    );

    // Detect missing master data elements
    const missingUnitsMap = new Map<string, { symbol: string; title: string; count: number }>();
    const missingCategoriesMap = new Map<string, { name: string; count: number }>();
    const missingPartsMap = new Map<string, { code: string; name: string; category?: string; unit?: string; count: number }>();
    const missingWarehousesMap = new Map<string, { code: string; name: string; count: number }>();
    const missingCustomersMap = new Map<string, { name: string; code?: string; count: number }>();

    const knownUnits = new Set(unitsStore.map(u => u.symbol.toUpperCase()));
    const knownParts = new Set(partsStore.map(p => p.code.toUpperCase()));
    const knownWhs = new Set(warehousesStore.map(w => w.id.toUpperCase()).concat(warehousesStore.map(w => w.code.toUpperCase())));
    const knownCusts = new Set(customersStore.map(c => c.name.toUpperCase()).concat(customersStore.map(c => c.code.toUpperCase())));
    const bTypeUpper = (batchType || '').toUpperCase();

    const isMachineBatch = bTypeUpper === 'MACHINES' || bTypeUpper === 'MACHINE_LIST';

    if (!isMachineBatch) {
      rows.forEach(row => {
        const extractedPart = extractPartRowFields(row);
        const unitVal = extractedPart.unit;
        if (unitVal && !knownUnits.has(unitVal)) {
          const existing = missingUnitsMap.get(unitVal) || { symbol: unitVal, title: `واحد ${unitVal}`, count: 0 };
          existing.count++;
          missingUnitsMap.set(unitVal, existing);
        }

        // Only report missing parts when importing COILS / OPENING_BALANCES / RECEIPTS / ISSUES
        // (When batchType is PARTS, the batch itself IS creating the parts!)
        if (bTypeUpper !== 'PARTS' && bTypeUpper !== 'ITEMS' && bTypeUpper !== 'ITEM_MASTER') {
          const partCodeVal = extractedPart.code;
          const partNameVal = extractedPart.name;
          if (partCodeVal && !knownParts.has(partCodeVal.toUpperCase())) {
            const existing = missingPartsMap.get(partCodeVal.toUpperCase()) || {
              code: partCodeVal,
              name: partNameVal || `کالا / ورق کد ${partCodeVal}`,
              category: extractedPart.category || 'RAW_MATERIAL',
              unit: unitVal || 'PCS',
              count: 0,
            };
            existing.count++;
            missingPartsMap.set(partCodeVal.toUpperCase(), existing);
          }
        }

        // Check warehouseId
        const whVal = (row['کد انبار'] || row['warehouseId'] || row['warehouseCode'] || '').toString().trim();
        const whNameVal = (row['نام انبار'] || row['warehouseName'] || '').toString().trim();
        if (whVal && !knownWhs.has(whVal.toUpperCase())) {
          const existing = missingWarehousesMap.get(whVal.toUpperCase()) || {
            code: whVal,
            name: whNameVal || `انبار ${whVal}`,
            count: 0,
          };
          existing.count++;
          missingWarehousesMap.set(whVal.toUpperCase(), existing);
        }

        // Check customerName for CONTRACTS or CUSTOMERS
        const custVal = (row['نام مشتری'] || row['customerName'] || row['طرف حساب'] || '').toString().trim();
        if (custVal && !knownCusts.has(custVal.toUpperCase())) {
          const existing = missingCustomersMap.get(custVal.toUpperCase()) || {
            name: custVal,
            code: `CUST-${custVal.replace(/\s+/g, '-').toUpperCase().slice(0, 15)}`,
            count: 0,
          };
          existing.count++;
          missingCustomersMap.set(custVal.toUpperCase(), existing);
        }
      });
    }

    const missingUnits = Array.from(missingUnitsMap.values());
    const missingCategories = Array.from(missingCategoriesMap.values());
    const missingParts = Array.from(missingPartsMap.values());
    const missingWarehouses = Array.from(missingWarehousesMap.values());
    const missingCustomers = Array.from(missingCustomersMap.values());

    const hasMissingMasterData =
      missingUnits.length > 0 ||
      missingCategories.length > 0 ||
      missingParts.length > 0 ||
      missingWarehouses.length > 0 ||
      missingCustomers.length > 0;

    res.json({
      success: true,
      batchType,
      totalRows: rows.length,
      validRowsCount: validation.validRows.length,
      invalidRowsCount: validation.invalidRows.length,
      errors: validation.invalidRows,
      preview: validation.validRows.slice(0, 5),
      missingMasterData: {
        units: missingUnits,
        categories: missingCategories,
        parts: missingParts,
        warehouses: missingWarehouses,
        customers: missingCustomers,
        hasMissingMasterData,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اعتبارسنجی ردیف‌های ورودی اکسل',
    });
  }
});

apiRouter.post('/inventory/import/confirm', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'WAREHOUSE_KEEPER', 'PRODUCTION_MANAGER'], 'تایید نهایی ورود اطلاعات از اکسل')) {
      return;
    }
    const idempotencyKey = req.body.idempotencyKey || req.body.batchId || `BATCH-${Date.now()}`;
    const { batchType, user } = req.body;
    const rows = req.body.rows || req.body.validRows;

    if (!batchType || !Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'نوع قالب اکسل (batchType) و لیست ردیف‌های ورودی الزامی است.',
      });
    }

    // Check idempotency
    const existingBatch = importBatchesStore.find(b => b.idempotencyKey === idempotencyKey);
    if (existingBatch) {
      return res.status(409).json({
        success: false,
        error: `این فایل اکسل قبلاً در تاریخ ${existingBatch.createdAt} با شماره پیگیری ${existingBatch.id} وارد سیستم شده است. جهت جلوگیری از تکرار، عملیات لغو گردید.`,
        batch: existingBatch,
      });
    }

    const validation = validateImportBatchRows(
      batchType,
      rows,
      partsStore,
      contractsStore,
      warehousesStore
    );

    const validRowsToImport = validation.validRows;

    if (validRowsToImport.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'هیچ ردیف معتبری برای ورود یافت نشد. لطفاً خطاهای جدول اعتبارسنجی اکسل را برطرف نمایید.',
        errors: validation.invalidRows,
      });
    }

    // Import valid rows into corresponding stores + PostgreSQL
    let importedCount = 0;
    const bTypeUpper = (batchType || '').toUpperCase();
    const partsToPersistInDb: Part[] = [];
    const coilsToPersistInDb: PhysicalCoil[] = [];
    const contractsToPersistInDb: SapcoContract[] = [];
    const openingDocsToPersistInDb: InventoryDocument[] = [];
    const pgErrors: string[] = [];

    const partsByCodeLower = new Map<string, number>();
    partsStore.forEach((p, idx) => partsByCodeLower.set(p.code.toLowerCase(), idx));

    const updatedExistingPartsForCascade: Array<{ part: Part; oldCode: string; oldName: string }> = [];

    if (bTypeUpper === 'PARTS' || bTypeUpper === 'ITEMS' || bTypeUpper === 'ITEM_MASTER') {
      for (const row of validRowsToImport) {
        const extracted = extractPartRowFields(row);
        const {
          code,
          name,
          category,
          unit,
          weightPerUnitKg,
          materialGrade,
          thicknessMm,
          carModel,
          sapcoCode,
          minStock,
          maxStock,
          leadTimeDays,
          openingQty,
        } = extracted;
        if (!code || !name) continue;

        const existingIdx = partsByCodeLower.get(code.toLowerCase()) ?? -1;
        const nowIso = new Date().toISOString();

        const newPart: Part = {
          id: existingIdx >= 0 ? partsStore[existingIdx].id : (row.id || `PRT-IMP-${Date.now()}-${importedCount}`),
          code,
          name,
          category,
          unit,
          weightPerUnitKg: weightPerUnitKg || 1,
          materialGrade: materialGrade || (existingIdx >= 0 ? partsStore[existingIdx].materialGrade : ''),
          thicknessMm: thicknessMm ?? (existingIdx >= 0 ? partsStore[existingIdx].thicknessMm : undefined),
          carModel: carModel ?? (existingIdx >= 0 ? partsStore[existingIdx].carModel : undefined),
          sapcoCode: sapcoCode ?? (existingIdx >= 0 ? partsStore[existingIdx].sapcoCode : undefined),
          minStock: minStock || (existingIdx >= 0 ? partsStore[existingIdx].minStock : 0),
          maxStock: maxStock ?? (existingIdx >= 0 ? partsStore[existingIdx].maxStock : undefined),
          leadTimeDays: leadTimeDays ?? (existingIdx >= 0 ? partsStore[existingIdx].leadTimeDays : undefined),
          isDemo: false,
          createdAt: existingIdx >= 0 ? partsStore[existingIdx].createdAt : nowIso,
          updatedAt: nowIso,
        };

        if (existingIdx >= 0) {
          const oldCode = partsStore[existingIdx].code;
          const oldName = partsStore[existingIdx].name;
          partsStore[existingIdx] = { ...partsStore[existingIdx], ...newPart };
          partsToPersistInDb.push(partsStore[existingIdx]);
          if (oldCode !== partsStore[existingIdx].code || oldName !== partsStore[existingIdx].name) {
            updatedExistingPartsForCascade.push({
              part: partsStore[existingIdx],
              oldCode,
              oldName,
            });
          }
        } else {
          partsStore.push(newPart);
          partsByCodeLower.set(code.toLowerCase(), partsStore.length - 1);
          partsToPersistInDb.push(newPart);
        }

        // Check if opening balance quantity was specified in Excel row
        if (openingQty > 0) {
          const whId = row.warehouseId || row['کد انبار'] || (newPart.category === 'FINISHED_GOOD' ? 'WH-FINISHED' : 'WH-RAW');
          const wh = warehousesStore.find(w => w.id === whId || w.code === whId) || warehousesStore[0];
          const explicitLot = String(row.lotNumber || row['شماره بچ / پکینگ'] || '').trim();
          const openDocId = `DOC-OPEN-CONF-${Date.now()}-${importedCount}`;
          const openDoc: InventoryDocument = {
            id: openDocId,
            documentNumber: `OB-${Math.floor(10000 + Math.random() * 90000)}-${importedCount}`,
            documentType: 'OPENING_BALANCE',
            documentDate: nowIso,
            documentStatus: 'DRAFT',
            postingStatus: 'UNPOSTED',
            warehouseId: wh.id,
            warehouseName: wh.name,
            ownership: row.ownership || 'COMPANY_OWNED',
            lines: [
              {
                id: `LINE-CONF-${Date.now()}-${importedCount}`,
                documentId: openDocId,
                lineNumber: 1,
                partId: newPart.id,
                partCode: newPart.code,
                partName: newPart.name,
                lotNumber: explicitLot || undefined,
                ownership: row.ownership || 'COMPANY_OWNED',
                locationCode: wh.locations?.[0] || undefined,
                quantity: openingQty,
                unit: newPart.unit,
                quantityKg: newPart.unit === 'KG' ? openingQty : openingQty * (newPart.weightPerUnitKg || 1),
                qualityStatus: 'AVAILABLE',
              },
            ],
            totalQuantity: openingQty,
            totalWeightKg: newPart.unit === 'KG' ? openingQty : openingQty * (newPart.weightPerUnitKg || 1),
            createdByUid: user?.uid || 'USR-OP',
            createdByName: user?.displayName || 'مدیر انبار',
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          if (isDatabaseUrlConfigured()) {
            openingDocsToPersistInDb.push(openDoc);
          } else {
            const postRes = atomicPostDocument(openDoc, inventoryDocsStore, reservationsStore, partsStore, {
              uid: user?.uid || 'USR-OP',
              displayName: user?.displayName || 'مدیر انبار',
            }, serverQcHoldStore);
            if (postRes.success) {
              inventoryDocsStore.unshift(openDoc);
              if (postRes.auditRecord) auditLogsStore.unshift(postRes.auditRecord);
              applyPostedDocumentSideEffects(openDoc);
            }
          }
        }
        importedCount++;
      }
    } else if (bTypeUpper === 'MACHINES' || bTypeUpper === 'MACHINE_LIST') {
      for (const row of validRowsToImport) {
        const extracted = extractMachineRowFields(row);
        if (!extracted.code || !extracted.name) continue;

        const inferredLine = extracted.productionLine || inferFactoryLineFromMachine(extracted);
        const lineStandard = getFactoryLineStandard(inferredLine);
        const normalizedCapabilities =
          inferredLine === 'PRESS'
            ? (Array.from(new Set([extracted.processType, ...PRESS_PROCESS_TYPES].filter(Boolean))) as any)
            : lineStandard.defaultCapabilities;

        // Match an existing hall by name or code if provided
        const matchedHall = extracted.location
          ? hallsStore.find(
              h =>
                h.name.trim().toLowerCase() === extracted.location.trim().toLowerCase() ||
                h.code.trim().toLowerCase() === extracted.location.trim().toLowerCase(),
            )
          : undefined;
        const resolvedLocation = matchedHall?.name || extracted.location || lineStandard.defaultHallName;

        const existingIdx = machinesStore.findIndex(
          m => m.code.trim().toUpperCase() === extracted.code.trim().toUpperCase(),
        );
        const machineRecord: Machine =
          existingIdx >= 0
            ? {
                ...machinesStore[existingIdx],
                code: extracted.code,
                name: extracted.name,
                productionLine: inferredLine,
                processType: extracted.processType,
                capabilities: normalizedCapabilities,
                tonnage: extracted.tonnage ?? machinesStore[existingIdx].tonnage ?? 0,
                bolsterSize: extracted.bolsterSize ?? machinesStore[existingIdx].bolsterSize ?? '',
                strokeLengthMm: extracted.strokeLengthMm ?? machinesStore[existingIdx].strokeLengthMm ?? 0,
                strokesPerMinute: extracted.strokesPerMinute ?? machinesStore[existingIdx].strokesPerMinute ?? 0,
                shearingMode:
                  inferredLine === 'SHEARING'
                    ? extracted.shearingMode || machinesStore[existingIdx].shearingMode || 'BOTH'
                    : undefined,
                toolingHeads:
                  inferredLine === 'SPOT_WELD'
                    ? extracted.toolingHeads || machinesStore[existingIdx].toolingHeads || []
                    : undefined,
                executionMode: lineStandard.executionMode,
                maxConcurrentParts:
                  extracted.maxConcurrentParts ??
                  machinesStore[existingIdx].maxConcurrentParts ??
                  lineStandard.defaultMaxConcurrentParts,
                hallId: matchedHall?.id || machinesStore[existingIdx].hallId || '',
                location: resolvedLocation,
                status: extracted.status || machinesStore[existingIdx].status || 'ACTIVE',
                operatorName: extracted.operatorName ?? machinesStore[existingIdx].operatorName ?? '',
                isDemo: false,
              }
            : {
                id: `MCH-IMP-${Date.now()}-${importedCount}`,
                code: extracted.code,
                name: extracted.name,
                productionLine: inferredLine,
                processType: extracted.processType,
                capabilities: normalizedCapabilities,
                tonnage: extracted.tonnage ?? 0,
                bolsterSize: extracted.bolsterSize || '',
                strokeLengthMm: extracted.strokeLengthMm ?? 0,
                strokesPerMinute: extracted.strokesPerMinute ?? 0,
                shearingMode: inferredLine === 'SHEARING' ? extracted.shearingMode || 'BOTH' : undefined,
                toolingHeads: inferredLine === 'SPOT_WELD' ? extracted.toolingHeads || [] : undefined,
                executionMode: lineStandard.executionMode,
                maxConcurrentParts: extracted.maxConcurrentParts ?? lineStandard.defaultMaxConcurrentParts,
                hallId: matchedHall?.id || '',
                location: resolvedLocation,
                status: extracted.status || 'ACTIVE',
                operatorName: extracted.operatorName || '',
                isDemo: false,
                createdAt: new Date().toISOString(),
              };

        if (existingIdx >= 0) {
          machinesStore[existingIdx] = machineRecord;
        } else {
          machinesStore.push(machineRecord);
        }
        await syncMachineToPostgres(machineRecord);
        importedCount++;
      }
      machinesStore = uniqueById(machinesStore);
    } else if (bTypeUpper === 'PHYSICAL_COILS' || bTypeUpper === 'COILS') {
      for (const row of validRowsToImport) {
        const coilPackNumber = normalizeExcelDigits(row.coilPackNumber || row['شماره پکینگ'] || row['شماره پکینگ ساپکو'] || '');
        const partCode = normalizeExcelDigits(row.partCode || row['کد قطعه / ورق'] || row['کد قطعه'] || row['کد کالا'] || '');
        const weightKg = parseExcelNumber(row.weightKg || row['originalWeightKg'] || row['وزن فیزیکی (kg)'] || row['وزن باسکول (kg)'], 0);
        if (!coilPackNumber || weightKg <= 0) continue;

        let part = partsStore.find(p => p.code.toLowerCase() === partCode.toLowerCase());
        if (!part && partCode) {
          part = {
            id: `PRT-COIL-${Date.now()}-${importedCount}`,
            code: partCode,
            name: row.partName || `کویل ورق ${partCode}`,
            category: 'RAW_MATERIAL',
            unit: 'KG',
            weightPerUnitKg: 1,
            materialGrade: row.materialGrade || 'DC04',
            thicknessMm: parseExcelNumber(row.thicknessMm, 0.8) || 0.8,
            isDemo: false,
          };
          partsStore.unshift(part);
          partsToPersistInDb.push(part);
        }
        const whId = row.warehouseId || row['کد انبار'] || 'WH-RAW';
        const wh = warehousesStore.find(w => w.id === whId || w.code === whId);

        const newCoil: PhysicalCoil = {
          id: `COIL-IMP-${Date.now()}-${importedCount}`,
          coilId: normalizeExcelDigits(row.coilId || row['شناسه کویل'] || row['شناسه کویل کارخانه / ساپکو'] || `COIL-${Date.now().toString().slice(-5)}-${importedCount}`),
          coilPackNumber,
          partId: part?.id || partCode,
          partCode: partCode || part?.code || 'RAW-SHEET',
          partName: part?.name || row.partName || 'ورق فولادی کلاف',
          materialGrade: row.materialGrade || row['گرید ورق'] || part?.materialGrade || 'DC04',
          thicknessMm: parseExcelNumber(row.thicknessMm || row['ضخامت (mm)'], part?.thicknessMm || 0.8) || 0.8,
          widthMm: parseExcelNumber(row.widthMm || row['عرض (mm)'], 1250) || 1250,
          originalWeightKg: weightKg,
          remainingWeightKg: weightKg,
          warehouseId: wh ? wh.id : 'WH-RAW',
          warehouseName: wh ? wh.name : 'انبار مرکزی رول و ورق مواد اولیه',
          warehouseLocationCode: row.warehouseLocationCode || 'LOC-RAW-A1',
          ownership: row.ownership || 'SAPCO_SUPPLIER_OWNED',
          qualityStatus: 'AVAILABLE',
          physicalStatus: 'AVAILABLE',
          receiptDate: new Date().toISOString(),
          allocations: row.contractNumber
            ? [
                {
                  contractId: row.contractNumber,
                  contractNumber: row.contractNumber,
                  coilId: `COIL-IMP-${Date.now()}-${importedCount}`,
                  allocatedWeightKg: weightKg,
                  ownership: row.ownership || 'SAPCO_SUPPLIER_OWNED',
                },
              ]
            : [],
        };
        physicalCoilsStore.push(newCoil);
        coilsToPersistInDb.push(newCoil);
        importedCount++;
      }
    } else if (bTypeUpper === 'CONTRACTS') {
      for (const row of validRowsToImport) {
        const contractNum = normalizeExcelDigits(row.contractNumber || row['شماره قرارداد'] || '');
        if (!contractNum) continue;

        const existingIdx = contractsStore.findIndex(c => c.contractNumber.toLowerCase() === contractNum.toLowerCase());
        const newContract: SapcoContract = {
          id: existingIdx >= 0 ? contractsStore[existingIdx].id : `CNT-${Date.now()}-${importedCount}`,
          contractNumber: contractNum,
          title: String(row.title || row['عنوان / موضوع قرارداد'] || contractNum).trim(),
          customerName: String(row.customerName || row['نام مشتری / طرف حساب'] || 'شرکت ساپکو').trim(),
          contractType: (row.contractType as any) || 'HYBRID',
          materialGrade: String(row.materialGrade || row['گرید مواد'] || 'DC04').trim(),
          allocatedWeightKg: parseExcelNumber(row.allocatedWeightKg || row['سهمیه وزنی کل (کیلوگرم)'], 0),
          openingBalanceKg: parseExcelNumber(row.openingBalanceKg || row['موجودی اول دوره (kg)'], 0),
          totalReceivedKg: 0,
          totalConsumedKg: 0,
          closingBalanceKg: parseExcelNumber(row.openingBalanceKg || row['موجودی اول دوره (kg)'], 0),
          associatedPartCodes: [],
          status: 'ACTIVE',
          startDate: row.startDate ? new Date(row.startDate).toISOString() : new Date().toISOString(),
          endDate: row.endDate ? new Date(row.endDate).toISOString() : new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString(),
        };
        if (existingIdx >= 0) {
          contractsStore[existingIdx] = { ...contractsStore[existingIdx], ...newContract };
          contractsToPersistInDb.push(contractsStore[existingIdx]);
        } else {
          contractsStore.push(newContract);
          contractsToPersistInDb.push(newContract);
        }
        importedCount++;
      }
    } else if (bTypeUpper === 'WAREHOUSES') {
      for (const row of validRowsToImport) {
        const code = normalizeExcelDigits(row.code || row['کد انبار'] || '');
        const name = String(row.name || row['نام انبار'] || '').trim();
        if (!code || !name) continue;

        const existingIdx = warehousesStore.findIndex(w => w.code.toLowerCase() === code.toLowerCase());
        const newWh: WarehouseDefinition = {
          id: code,
          code,
          name,
          type: row.type || row['نوع انبار'] || 'RAW_MATERIALS',
          managerName: row.managerName || row['مسوول انبار'] || '',
          locations: row.locations ? String(row.locations).split(',').map(s => s.trim()) : ['LOC-01'],
        };
        if (existingIdx >= 0) {
          warehousesStore[existingIdx] = newWh;
        } else {
          warehousesStore.push(newWh);
        }
        importedCount++;
      }
      const wRes = await syncWarehousesToPostgres(warehousesStore);
      if (wRes.attempted && wRes.error) pgErrors.push(wRes.error);
    } else if (bTypeUpper === 'CUSTOMERS') {
      for (const row of validRowsToImport) {
        const code = normalizeExcelDigits(row.code || row['کد مشتری'] || '');
        const name = String(row.name || row['نام مشتری'] || '').trim();
        if (!code || !name) continue;

        const existingIdx = customersStore.findIndex(c => c.code.toLowerCase() === code.toLowerCase());
        const newCust: CustomerDefinition = {
          id: code,
          code,
          name,
          contractType: row.contractType || row['نوع قرارداد'] || 'خرید قطعات پرسکاری',
          phone: row.phone || '',
          email: row.email || '',
        };
        if (existingIdx >= 0) {
          customersStore[existingIdx] = newCust;
        } else {
          customersStore.push(newCust);
        }
        importedCount++;
      }
      const cRes = await syncCustomersToPostgres(customersStore);
      if (cRes.attempted && cRes.error) pgErrors.push(cRes.error);
    } else if (bTypeUpper === 'UNITS') {
      for (const row of validRowsToImport) {
        const symbol = normalizeExcelDigits(row.symbol || row['رمز/نماد واحد'] || '').toUpperCase();
        const title = String(row.title || row['عنوان واحد'] || '').trim();
        if (!symbol || !title) continue;

        const existingIdx = unitsStore.findIndex(u => u.symbol.toLowerCase() === symbol.toLowerCase());
        const newUnit: UnitDefinition = {
          id: symbol,
          symbol,
          title,
          description: row.description || '',
          conversionFactorToKg: parseExcelNumber(row.conversionFactorToKg, 1) || 1,
        };
        if (existingIdx >= 0) {
          unitsStore[existingIdx] = newUnit;
        } else {
          unitsStore.push(newUnit);
        }
        importedCount++;
      }
      const uRes = await syncUnitsToPostgres(unitsStore);
      if (uRes.attempted && uRes.error) pgErrors.push(uRes.error);
    } else if (bTypeUpper === 'OPENING_BALANCES' || bTypeUpper === 'STOCK_COUNT') {
      for (const row of validRowsToImport) {
        const partCode = normalizeExcelDigits(row.partCode || row['کد کالا'] || row['کد قطعه'] || '');
        const qty = parseExcelNumber(row.quantity || row['مقدار اول دوره'] || row['مقدار'], 0);
        const whId = row.warehouseId || row['کد انبار'] || 'WH-RAW';
        if (!partCode || qty <= 0) continue;

        const part = partsStore.find(p => p.code.toLowerCase() === partCode.toLowerCase());
        const wh = warehousesStore.find(w => w.id === whId || w.code === whId) || warehousesStore[0];
        const explicitLot = String(row.lotNumber || row['شماره بچ / پکینگ'] || '').trim();
        const openDocId = `DOC-OPEN-${Date.now()}-${importedCount}`;

        const openDoc: InventoryDocument = {
          id: openDocId,
          documentNumber: `REC-OPEN-${Math.floor(1000 + Math.random() * 9000)}-${importedCount}`,
          documentType: 'OPENING_BALANCE',
          documentDate: new Date().toISOString(),
          documentStatus: 'DRAFT',
          postingStatus: 'UNPOSTED',
          warehouseId: wh ? wh.id : 'WH-RAW',
          warehouseName: wh ? wh.name : 'انبار مرکزی مواد اولیه',
          ownership: row.ownership || 'COMPANY_OWNED',
          lines: [
            {
              id: `LINE-${Date.now()}-${importedCount}`,
              documentId: openDocId,
              lineNumber: 1,
              partId: part ? part.id : partCode,
              partCode,
              partName: part ? part.name : partCode,
              lotNumber: explicitLot || undefined,
              ownership: row.ownership || 'COMPANY_OWNED',
              locationCode: wh?.locations?.[0] || undefined,
              quantity: qty,
              unit: part ? part.unit : 'PCS',
              quantityKg: part ? (part.unit === 'KG' ? qty : qty * (part.weightPerUnitKg || 1)) : qty,
              qualityStatus: 'AVAILABLE',
            },
          ],
          totalQuantity: qty,
          totalWeightKg: part ? (part.unit === 'KG' ? qty : qty * (part.weightPerUnitKg || 1)) : qty,
          createdByUid: user?.uid || 'USR-OP',
          createdByName: user?.displayName || 'مدیر انبار',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        if (isDatabaseUrlConfigured()) {
          openingDocsToPersistInDb.push(openDoc);
        } else {
          const postRes = atomicPostDocument(openDoc, inventoryDocsStore, reservationsStore, partsStore, {
            uid: user?.uid || 'USR-OP',
            displayName: user?.displayName || 'مدیر انبار',
          }, serverQcHoldStore);
          if (postRes.success) {
            inventoryDocsStore.unshift(openDoc);
            if (postRes.auditRecord) auditLogsStore.unshift(postRes.auditRecord);
            applyPostedDocumentSideEffects(openDoc);
          }
        }
        importedCount++;
      }
    }

    const handlePgSyncResult = (syncRes: PostgresSyncResult) => {
      if (!syncRes.attempted) return;
      if (syncRes.error) {
        pgErrors.push(syncRes.error);
      } else if (syncRes.skippedMissingSchema) {
        pgErrors.push('جداول پایگاه داده PostgreSQL آماده نیستند؛ همگام‌سازی فایل اکسل متوقف شد.');
      }
    };

    if (partsToPersistInDb.length > 0) {
      handlePgSyncResult(await syncPartsToPostgres(partsToPersistInDb));
    }
    if (contractsToPersistInDb.length > 0) {
      handlePgSyncResult(await syncContractsToPostgres(contractsToPersistInDb));
    }
    if (coilsToPersistInDb.length > 0) {
      handlePgSyncResult(await syncCoilsToPostgres(coilsToPersistInDb));
    }
    if (pgErrors.length > 0) {
      return res.status(500).json({
        success: false,
        error: `خطا در همگام‌سازی فایل اکسل با پایگاه داده اصلی PostgreSQL: ${pgErrors.join(' | ')}`,
      });
    }
    if (isDatabaseUrlConfigured() && openingDocsToPersistInDb.length > 0) {
      const postUser = { uid: user?.uid || 'USR-OP', displayName: user?.displayName || 'مدیر انبار' };
      for (const openDoc of openingDocsToPersistInDb) {
        const dbDocRes = await postDocumentInDbTransaction(openDoc, postUser);
        if (!dbDocRes.success) {
          return res.status(dbDocRes.statusCode || 500).json({
            success: false,
            error: dbDocRes.error || 'خطا در ثبت سند موجودی اول دوره در PostgreSQL',
            code: dbDocRes.errorCode,
          });
        }
        if (!dbDocRes.idempotentReplay) {
          inventoryDocsStore.unshift(openDoc);
          applyPostedDocumentSideEffects(openDoc);
        }
      }
    }
    for (const item of updatedExistingPartsForCascade) {
      await cascadePartUpdateAcrossSystem({
        part: item.part,
        oldCode: item.oldCode,
        oldName: item.oldName,
        recordAuditLog: false,
      });
    }
    if (partsToPersistInDb.length > 0) {
      skipDbPartsMergeAfterPull = false;
      lastLocalPartMutationMs = Date.now();
    }
    await persistInventoryAppState();
    invalidateAllApiReadCache();
    if (updatedExistingPartsForCascade.length > 0) {
      await persistProductionWipState();
    }

    const batchSummary: ImportBatchSummary = {
      id: `BATCH-${Date.now()}`,
      idempotencyKey,
      batchType,
      fileName: req.body.fileName || 'imported_file.xlsx',
      totalRows: rows.length,
      validRows: importedCount,
      errorRows: validation.invalidRows.length,
      status: validation.invalidRows.length > 0 ? 'PARTIAL' : 'COMPLETED',
      createdAt: new Date().toISOString(),
      createdByName: user?.displayName || 'مدیر سیستم',
    };

    importBatchesStore.unshift(batchSummary);
    const pgActive = isDatabaseUrlConfigured();
    const persistedTarget = pgActive ? 'POSTGRESQL' : 'HYBRID_DURABLE_DISK';
    const invalidNote = validation.invalidRows.length > 0 ? ` (${validation.invalidRows.length} ردیف دارای خطا نادیده گرفته شد)` : '';

    res.status(201).json({
      success: true,
      persistedTarget,
      message: pgActive
        ? `تعداد ${importedCount} ردیف با موفقیت در پایگاه داده اصلی (PostgreSQL) و کاتالوگ سیستم ثبت شد.${invalidNote}`
        : `تعداد ${importedCount} ردیف با موفقیت در پایگاه داده پایدار سرور و کاتالوگ سیستم ثبت شد.${invalidNote}`,
      batch: batchSummary,
      parts: partsStore,
      partsCount: partsStore.length,
      machines: machinesStore,
      machinesCount: machinesStore.length,
      errors: validation.invalidRows,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت نهایی ردیف‌های ورودی',
    });
  }
});

apiRouter.get('/inventory/export', async (req: Request, res: Response) => {
  try {
    const { dataset = 'STOCK_BALANCES' } = req.query;
    let rows: any[] = [];
    let headers: string[] = [];

    if (dataset === 'PHYSICAL_COILS') {
      headers = ['شناسه کویل', 'شماره پکینگ', 'کد ورق', 'نام ورق', 'گرید', 'ضخامت', 'عرض', 'وزن اولیه (kg)', 'وزن باقیمانده (kg)', 'انبار', 'مالکیت'];
      const coilsSource = isDatabaseUrlConfigured()
        ? (
            await getPrismaClient().physicalCoil.findMany({
              include: { part: true, material: true, warehouse: true },
              orderBy: { receiptDate: 'asc' },
            })
          ).map((c: any) => ({
            coilId: c.coilId,
            coilPackNumber: c.coilPackNumber,
            partCode: c.part?.partNumber || '',
            partName: c.part?.name || '',
            materialGrade: c.material?.grade || '',
            thicknessMm: Number(c.thicknessMm),
            widthMm: Number(c.widthMm),
            originalWeightKg: Number(c.originalWeightKg),
            remainingWeightKg: Number(c.remainingWeightKg),
            warehouseName: c.warehouse?.name || '',
            ownership: c.ownership,
          }))
        : physicalCoilsStore;
      rows = coilsSource.map(c => [
        sanitizeCsvValue(c.coilId),
        sanitizeCsvValue(c.coilPackNumber),
        sanitizeCsvValue(c.partCode),
        sanitizeCsvValue(c.partName),
        sanitizeCsvValue(c.materialGrade),
        sanitizeCsvValue(c.thicknessMm),
        sanitizeCsvValue(c.widthMm),
        sanitizeCsvValue(c.originalWeightKg),
        sanitizeCsvValue(c.remainingWeightKg),
        sanitizeCsvValue(c.warehouseName),
        sanitizeCsvValue(c.ownership),
      ]);
    } else {
      const { balances } = isDatabaseUrlConfigured()
        ? await queryDetailedStockBalancesFromDb(getPrismaClient(), partsStore)
        : calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore);
      headers = ['کد قطعه', 'نام قطعه', 'انبار', 'لوکیشن', 'پکینگ/بچ', 'مالکیت', 'موجودی فیزیکی', 'رزرو', 'مسدود', 'موجودی آزاد', 'واحد'];
      rows = balances.map(b => [
        sanitizeCsvValue(b.partCode),
        sanitizeCsvValue(b.partName),
        sanitizeCsvValue(b.warehouseName),
        sanitizeCsvValue(b.locationCode),
        sanitizeCsvValue(b.lotNumber || '-'),
        sanitizeCsvValue(b.ownership),
        sanitizeCsvValue(b.physicalQty),
        sanitizeCsvValue(b.reservedQty),
        sanitizeCsvValue(b.qualityBlockedQty),
        sanitizeCsvValue(b.availableQty),
        sanitizeCsvValue(b.unit),
      ]);
    }

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    const datasetStr = typeof dataset === 'string' ? dataset.toLowerCase() : 'inventory';
    res.setHeader('Content-Disposition', `attachment; filename="kpims_${datasetStr}_${Date.now()}.csv"`);
    res.send('\uFEFF' + csvContent); // Include UTF-8 BOM for Excel Persian display
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در صدور فایل اکسل/CSV',
    });
  }
});

// =========================================================================
// 17. PRODUCTION EXECUTION & WORK IN PROCESS (WIP) MODULE ENDPOINTS
// =========================================================================

/**
 * 17.1. Get WIP Dashboard Metrics & Bottlenecks
 */
apiRouter.get('/wip/dashboard', async (_req: Request, res: Response) => {
  try {
    const metrics = isDatabaseUrlConfigured()
      ? await getWipDashboardMetricsDb()
      : getWipDashboardMetrics();
    res.json({ success: true, data: metrics });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه داشبورد WIP',
    });
  }
});

/**
 * 17.1b. List Available Material / Coil Stock Balances for MO Material Loading
 */
apiRouter.get('/wip/material-sources', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const data = await listAvailableMaterialSourcesDb();
      return res.json({ success: true, count: data.length, data });
    }
    const { balances } = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);
    const data = balances
      .filter((b: any) => Number(b.availableQty || b.physicalQty || 0) > 0)
      .map((b: any, idx: number) => ({
        id: b.id || `FALLBACK-SB-${idx}`,
        partId: b.partId,
        partCode: b.partCode,
        partName: b.partName,
        partCategory: b.partCategory || 'RAW_MATERIAL',
        unitCode: b.unit || 'PCS',
        unitSymbol: b.unit || 'عدد',
        warehouseId: b.warehouseId,
        warehouseCode: b.warehouseCode || b.warehouseId,
        warehouseName: b.warehouseName || b.warehouseId,
        locationId: b.locationId || null,
        locationCode: b.locationCode || null,
        physicalCoilId: b.physicalCoilId || null,
        coilNumber: b.coilId || null,
        materialLotId: b.lotId || null,
        lotNumber: b.lotNumber || null,
        ownership: b.ownership || 'COMPANY_OWNED',
        contractId: b.contractId || null,
        contractNumber: b.contractNumber || null,
        quantityAvailable: Number(b.availableQty ?? b.physicalQty ?? 0),
        weightKgAvailable: Number(b.availableKg ?? b.physicalKg ?? 0),
      }));
    return res.json({ success: true, count: data.length, data });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لیست منابع موجودی مواد و کلاف',
    });
  }
});

/**
 * 17.2. Get All Manufacturing Orders (MOs)
 */
apiRouter.get('/wip/manufacturing-orders', async (_req: Request, res: Response) => {
  try {
    const orders = isDatabaseUrlConfigured()
      ? await listManufacturingOrdersDb()
      : getManufacturingOrdersList();
    res.json({ success: true, count: orders.length, data: orders });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت دستورات ساخت',
    });
  }
});

apiRouter.get('/wip/orders', async (_req: Request, res: Response) => {
  try {
    const orders = isDatabaseUrlConfigured()
      ? await listManufacturingOrdersDb()
      : getManufacturingOrdersList();
    res.json({ success: true, count: orders.length, data: orders });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت دستورات ساخت',
    });
  }
});

/**
 * 17.3. Get Single Manufacturing Order Details & Operations
 */
apiRouter.get('/wip/manufacturing-orders/:id', async (req: Request, res: Response) => {
  try {
    const mo = isDatabaseUrlConfigured()
      ? await getManufacturingOrderByIdDb(req.params.id)
      : getManufacturingOrderById(req.params.id);
    if (!mo) {
      return res.status(404).json({ success: false, error: 'دستور تولید یافت نشد.' });
    }
    res.json({ success: true, data: mo });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت جزئیات دستور تولید',
    });
  }
});

/**
 * 17.4. Create New Manufacturing Order from Approved Part Routing
 */
apiRouter.post('/wip/manufacturing-orders', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const rawPartId = typeof req.body?.partId === 'string' ? req.body.partId.trim() : undefined;
      const rawPartCode = typeof req.body?.partCode === 'string' ? req.body.partCode.trim() : undefined;
      const rawRoutingId = typeof req.body?.routingId === 'string' ? req.body.routingId.trim() : undefined;
      const catalogPart = partsStore.find(
        p =>
          (rawPartId && (p.id === rawPartId || p.code === rawPartId)) ||
          (rawPartCode && (p.code === rawPartCode || p.id === rawPartCode))
      );
      const catalogRoute = routingsStore.find(
        r =>
          (rawRoutingId && r.id === rawRoutingId) ||
          (rawPartId && (r.partId === rawPartId || r.partCode === rawPartId)) ||
          (rawPartCode && (r.partCode === rawPartCode || r.partId === rawPartCode))
      );

      const created = await createManufacturingOrderDb({
        partId: rawPartId || catalogPart?.id || catalogRoute?.partId,
        partCode: rawPartCode || catalogPart?.code || catalogRoute?.partCode,
        partName: req.body?.partName || catalogPart?.name || catalogRoute?.partName,
        routingId: rawRoutingId || catalogRoute?.id,
        parentMoId: req.body?.parentMoId,
        parentMoNumber: req.body?.parentMoNumber,
        bomId: req.body?.bomId,
        planId: typeof req.body?.planId === 'string' && req.body.planId.trim() ? req.body.planId.trim() : undefined,
        planLineId: typeof req.body?.planLineId === 'string' && req.body.planLineId.trim() ? req.body.planLineId.trim() : undefined,
        targetQuantity: Number(req.body?.targetQuantity),
        initialInputQuantity: req.body?.initialInputQuantity != null ? Number(req.body.initialInputQuantity) : 0,
        sourceStockBalanceId: typeof req.body?.sourceStockBalanceId === 'string' && req.body.sourceStockBalanceId.trim()
          ? req.body.sourceStockBalanceId.trim()
          : undefined,
        sourceWeightKg: req.body?.sourceWeightKg != null ? Number(req.body.sourceWeightKg) : undefined,
        startDate: req.body?.startDate,
        dueDate: req.body?.dueDate,
        notes: req.body?.notes,
        createdBy: req.body?.createdBy,
        createdByUserId: req.body?.createdByUserId,
        stepMachineOverrides: Array.isArray(req.body?.stepMachineOverrides) ? req.body.stepMachineOverrides : undefined,
        stepScheduleOverrides: Array.isArray(req.body?.stepScheduleOverrides) ? req.body.stepScheduleOverrides : undefined,
        allowCompatibilityWarnings: Boolean(req.body?.allowCompatibilityWarnings),
        fallbackParts: partsStore,
        fallbackMachines: machinesStore,
      });
      invalidateAllApiReadCache();
      return res.status(201).json({
        success: true,
        message: `دستور تولید ${created.moNumber} با موفقیت در پایگاه داده ایجاد شد.`,
        data: created,
      });
    }

    const result = await executePersistentWipMutation(() => createManufacturingOrder(req.body));
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
      });
    }
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ایجاد دستور ساخت',
    });
  }
});

/**
 * 17.4a. Analyze Cascading MO Delete + Full Inventory Rollback Impact (In-Memory Parity Helper)
 */
function analyzeMoRollbackImpact(moIdOrNumber: string, cascadeSubMos = true) {
  const root = getManufacturingOrderById(moIdOrNumber);
  if (!root) return null;

  const tree = cascadeSubMos ? collectDependentMoTree(root.id) : [root];
  const moIds = new Set(tree.map(m => m.id));
  const moNumbers = new Set(tree.map(m => m.moNumber));

  const docMatchesMo = (doc: InventoryDocument) => {
    if (doc.documentType === 'REVERSAL' || doc.documentStatus === 'CANCELLED' || doc.postingStatus === 'REVERSED') {
      return false;
    }
    const legacyProdOrderId = (doc as unknown as { productionOrderId?: string }).productionOrderId;
    if (legacyProdOrderId && moIds.has(legacyProdOrderId)) return true;
    if (doc.referenceNumber && (moNumbers.has(doc.referenceNumber) || moIds.has(doc.referenceNumber))) return true;
    if (
      Array.isArray(doc.documentFlowLinks) &&
      doc.documentFlowLinks.some(fl => moNumbers.has(fl.docNumber) || moIds.has(fl.docNumber))
    ) {
      return true;
    }
    const note = String(doc.auditNote || '');
    for (const num of moNumbers) {
      if (num && note.includes(num)) return true;
    }
    return (doc.lines || []).some(l => {
      const ln = String(l.notes || '');
      for (const num of moNumbers) {
        if (num && ln.includes(num)) return true;
      }
      return false;
    });
  };

  const linkedDocs = inventoryDocsStore.filter(docMatchesMo);
  const postedIssues = linkedDocs.filter(
    d => d.postingStatus === 'POSTED' && !['RECEIPT_FINISHED_GOODS', 'RECEIPT_RAW_MATERIAL', 'OPENING_BALANCE'].includes(d.documentType),
  );
  const postedReceipts = linkedDocs.filter(
    d => d.postingStatus === 'POSTED' && ['RECEIPT_FINISHED_GOODS', 'RECEIPT_RAW_MATERIAL'].includes(d.documentType),
  );
  const draftDocs = linkedDocs.filter(d => d.postingStatus !== 'POSTED');

  const { balances } = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);

  const restoredByKey = new Map<string, number>();
  const materialsToReturn: Array<{
    documentId: string;
    documentNumber: string;
    partId: string;
    partCode: string;
    partName: string;
    quantity: number;
    quantityKg: number;
    unit: string;
    warehouseId: string;
    warehouseName: string;
    lotNumber?: string;
  }> = [];

  for (const doc of postedIssues) {
    for (const line of doc.lines || []) {
      const qty = Number(line.quantity || 0);
      if (qty <= 0) continue;
      materialsToReturn.push({
        documentId: doc.id,
        documentNumber: doc.documentNumber,
        partId: line.partId,
        partCode: line.partCode,
        partName: line.partName,
        quantity: qty,
        quantityKg: Number(line.quantityKg || qty),
        unit: line.unit || 'PCS',
        warehouseId: doc.warehouseId,
        warehouseName: doc.warehouseName,
        lotNumber: line.lotNumber,
      });
      const k = `${line.partId}::${doc.warehouseId}`;
      restoredByKey.set(k, (restoredByKey.get(k) || 0) + qty);
    }
  }

  const outputsToDeduct: Array<{
    documentId: string;
    documentNumber: string;
    partId: string;
    partCode: string;
    partName: string;
    quantity: number;
    quantityKg: number;
    unit: string;
    warehouseId: string;
    warehouseName: string;
    lotNumber?: string;
    availableAfterIssueReturn: number;
    shortage: number;
  }> = [];
  const blockingErrors: string[] = [];

  for (const doc of postedReceipts) {
    for (const line of doc.lines || []) {
      const qty = Number(line.quantity || 0);
      if (qty <= 0) continue;
      const whMatches = balances.filter(b => b.partId === line.partId && b.warehouseId === doc.warehouseId);
      const currentWhQty = whMatches.reduce((s, b) => s + Number(b.physicalQty || 0), 0);
      const restoredForWh = restoredByKey.get(`${line.partId}::${doc.warehouseId}`) || 0;
      const available = Number((currentWhQty + restoredForWh).toFixed(3));
      const shortage = Math.max(0, Number((qty - available).toFixed(3)));
      outputsToDeduct.push({
        documentId: doc.id,
        documentNumber: doc.documentNumber,
        partId: line.partId,
        partCode: line.partCode,
        partName: line.partName,
        quantity: qty,
        quantityKg: Number(line.quantityKg || qty),
        unit: line.unit || 'PCS',
        warehouseId: doc.warehouseId,
        warehouseName: doc.warehouseName,
        lotNumber: line.lotNumber,
        availableAfterIssueReturn: available,
        shortage,
      });
      if (shortage > 0.001) {
        blockingErrors.push(
          `کالای «${line.partName} (${line.partCode})» به مقدار ${qty} ${line.unit || 'PCS'} پس از تولید (سند ${doc.documentNumber}) از انبار «${doc.warehouseName}» خارج یا ارسال شده است (موجودی قابل کسر: ${available}). ابتدا سند ارسال/خروج متناظر را ابطال کنید.`,
        );
      }
    }
  }

  const matchingTransfers = wipTransfersStore.filter(t => moIds.has(t.moId) || moNumbers.has(t.moNumber));
  const matchingLogs = productionLogsStore.filter(l => moIds.has(l.moId) || moNumbers.has(l.moNumber));
  const matchingReservations = reservationsStore.filter(
    r => (r.reservedFor && (moNumbers.has(r.reservedFor) || moIds.has(r.reservedFor))) || moIds.has((r as unknown as { moId?: string }).moId || ''),
  );
  const matchingTransactions = transactionsStore.filter(tx => {
    const ref = String(tx.referenceDoc || '');
    const note = String(tx.notes || '');
    for (const num of moNumbers) {
      if (num && (ref.includes(num) || note.includes(num))) return true;
    }
    return false;
  });

  return {
    rootMo: root,
    tree,
    moIds,
    moNumbers,
    postedIssues,
    postedReceipts,
    draftDocs,
    materialsToReturn,
    outputsToDeduct,
    matchingTransfers,
    matchingLogs,
    matchingReservations,
    matchingTransactions,
    blockingErrors,
  };
}

apiRouter.get('/wip/manufacturing-orders/:id/rollback-preview', async (req: Request, res: Response) => {
  try {
    const cascadeSubMos = req.query.cascadeSubMos !== 'false';
    if (isDatabaseUrlConfigured()) {
      const impact = await analyzeMoRollbackImpactDb(req.params.id, cascadeSubMos);
      if (!impact) {
        return res.status(404).json({ success: false, error: 'دستور تولید مورد نظر یافت نشد.' });
      }
      return res.json({
        success: true,
        data: {
          rootMoId: impact.rootMo.id,
          rootMoNumber: impact.rootMo.moNumber,
          canRollback: impact.blockingErrors.length === 0,
          blockingErrors: impact.blockingErrors,
          mosToDelete: impact.tree.map((m, idx) => ({
            id: m.id,
            moNumber: m.moNumber,
            partId: m.partId,
            partCode: m.partCode,
            partName: m.partName,
            targetQuantity: m.targetQuantity,
            initialInputQuantity: m.initialInputQuantity,
            completedQuantity: m.completedQuantity,
            status: m.status,
            isSubMo: idx > 0 || Boolean(m.parentMoId || m.parentMoNumber),
            operationsCount: (m.operations || []).length,
          })),
          materialsToReturn: impact.materialsToReturn,
          outputsToDeduct: impact.outputsToDeduct,
          draftDocsToCancel: impact.draftDocs.map((d: any) => ({
            id: d.id,
            documentNumber: d.documentNumber,
            documentType: d.documentType,
          })),
          wipTransfersCount: impact.transfersCount,
          productionLogsCount: impact.logsCount,
          reservationsCount: impact.reservationsCount,
          kardexTransactionsCount: impact.txsCount,
        },
      });
    }

    const impact = analyzeMoRollbackImpact(req.params.id, cascadeSubMos);
    if (!impact) {
      return res.status(404).json({ success: false, error: 'دستور تولید مورد نظر یافت نشد.' });
    }
    return res.json({
      success: true,
      data: {
        rootMoId: impact.rootMo.id,
        rootMoNumber: impact.rootMo.moNumber,
        canRollback: impact.blockingErrors.length === 0,
        blockingErrors: impact.blockingErrors,
        mosToDelete: impact.tree.map((m, idx) => ({
          id: m.id,
          moNumber: m.moNumber,
          partId: m.partId,
          partCode: m.partCode,
          partName: m.partName,
          targetQuantity: m.targetQuantity,
          initialInputQuantity: m.initialInputQuantity,
          completedQuantity: m.completedQuantity,
          status: m.status,
          isSubMo: idx > 0 || Boolean(m.parentMoId || m.parentMoNumber),
          operationsCount: (m.operations || []).length,
        })),
        materialsToReturn: impact.materialsToReturn,
        outputsToDeduct: impact.outputsToDeduct,
        draftDocsToCancel: impact.draftDocs.map(d => ({
          id: d.id,
          documentNumber: d.documentNumber,
          documentType: d.documentType,
        })),
        wipTransfersCount: impact.matchingTransfers.length,
        productionLogsCount: impact.matchingLogs.length,
        reservationsCount: impact.matchingReservations.length,
        kardexTransactionsCount: impact.matchingTransactions.length,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در پیش‌بینی بازگشت موجودی و حذف دستور تولید',
    });
  }
});

/**
 * 17.4c. Cascading Delete Manufacturing Order + Reversal of Consumed/Produced Inventory
 */
apiRouter.delete('/wip/manufacturing-orders/:id', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'حذف کامل دستور تولید و بازگشت موجودی به انبار')) {
      return;
    }

    const reasonRaw = req.body?.reason ?? req.query.reason;
    const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : '';
    if (!reason || reason.length < 3) {
      return res.status(400).json({
        success: false,
        error: 'ذکر دلیل ممیزی (حداقل ۳ کاراکتر) برای حذف دستور تولید و ابطال اسناد انبار الزامی است.',
      });
    }

    const cascadeSubMos = req.body?.cascadeSubMos !== false && req.query.cascadeSubMos !== 'false';

    if (isDatabaseUrlConfigured()) {
      const impact = await analyzeMoRollbackImpactDb(req.params.id, cascadeSubMos);
      if (!impact) {
        return res.status(404).json({ success: false, error: 'دستور تولید مورد نظر جهت حذف یافت نشد.' });
      }
      if (impact.blockingErrors.length > 0) {
        return res.status(409).json({
          success: false,
          error: impact.blockingErrors[0],
          blockingErrors: impact.blockingErrors,
        });
      }

      const summary = await deleteManufacturingOrderWithRollbackDb({
        moIdOrNumber: req.params.id,
        cascadeSubMos,
        reason,
        requestedUserId: req.body?.user?.uid,
      });

      const moIdSet = new Set(impact.moIds);
      const moNumSet = new Set(impact.moNumbers);
      clearFallbackWipIdempotencyByMoIds(moIdSet, moNumSet);

      return res.json({
        success: true,
        message: `دستور تولید «${summary.rootMoNumber}» و ${Math.max(0, summary.deletedMoCount - 1)} زیرمجموعه وابسته با موفقیت حذف و کلیه تراکنش‌های پایگاه داده بازگردانی شدند.`,
        summary,
      });
    }

    const impact = analyzeMoRollbackImpact(req.params.id, cascadeSubMos);
    if (!impact) {
      return res.status(404).json({ success: false, error: 'دستور تولید مورد نظر جهت حذف یافت نشد.' });
    }

    if (impact.blockingErrors.length > 0) {
      return res.status(409).json({
        success: false,
        error: impact.blockingErrors[0],
        blockingErrors: impact.blockingErrors,
      });
    }

    const revUser = {
      uid: req.body?.user?.uid || 'USR-ADMIN',
      displayName: req.body?.user?.displayName || 'مدیر تولید / سیستم',
    };

    const reversalDocsCreated: InventoryDocument[] = [];
    const docsToReverse = [...impact.postedIssues, ...impact.postedReceipts];

    for (const targetDoc of docsToReverse) {
      if (targetDoc.postingStatus === 'REVERSED') continue;
      const { balances } = calculateDetailedStockBalances(inventoryDocsStore, reservationsStore, partsStore, serverQcHoldStore);
      const revRes = createReversalDocument(
        targetDoc,
        `بازگشت خودکار موجودی بابت حذف دستور تولید ${impact.rootMo.moNumber}: ${reason}`,
        revUser,
        balances,
      );
      if (!revRes.success || !revRes.reversalDocument) {
        return res.status(409).json({
          success: false,
          error: revRes.error || `خطا در ابطال و بازگشت سند «${targetDoc.documentNumber}»`,
        });
      }

      reverseDocumentSideEffects(targetDoc);
      inventoryDocsStore.unshift(revRes.reversalDocument);
      reversalDocsCreated.push(revRes.reversalDocument);
      if (revRes.auditRecord) {
        auditLogsStore.unshift(revRes.auditRecord);
      }
    }

    let draftsCancelled = 0;
    for (const draftDoc of impact.draftDocs) {
      draftDoc.documentStatus = 'CANCELLED';
      draftDoc.auditNote = `${draftDoc.auditNote ? draftDoc.auditNote + ' | ' : ''}لغو بابت حذف ${impact.rootMo.moNumber}: ${reason}`;
      draftDoc.updatedAt = new Date().toISOString();
      draftsCancelled += 1;
    }

    const beforeReservations = reservationsStore.length;
    reservationsStore = reservationsStore.filter(
      r => !((r.reservedFor && (impact.moNumbers.has(r.reservedFor) || impact.moIds.has(r.reservedFor))) || impact.moIds.has((r as unknown as { moId?: string }).moId || '')),
    );
    const reservationsRemoved = beforeReservations - reservationsStore.length;

    const beforeTxs = transactionsStore.length;
    transactionsStore = transactionsStore.filter(tx => {
      const ref = String(tx.referenceDoc || '');
      const note = String(tx.notes || '');
      for (const num of impact.moNumbers) {
        if (num && (ref.includes(num) || note.includes(num))) return false;
      }
      return true;
    });
    const transactionsRemoved = beforeTxs - transactionsStore.length;

    const wipRemoved = deleteManufacturingOrdersFromWipEngine({
      moIds: impact.moIds,
      moNumbers: impact.moNumbers,
    });
    clearFallbackWipIdempotencyByMoIds(impact.moIds, impact.moNumbers);

    auditLogsStore.unshift({
      id: `AUD-MO-ROLLBACK-${Date.now()}`,
      action: 'CASCADE_DELETE_MO_ROLLBACK',
      entityName: 'ManufacturingOrder',
      entityId: impact.rootMo.id,
      user: revUser,
      details: `حذف کامل دستور تولید «${impact.rootMo.moNumber}» به همراه ${wipRemoved.deletedMoCount - 1} زیرمجموعه و ابطال جبرانی ${reversalDocsCreated.length} سند انبار (${impact.materialsToReturn.length} قلم بازگشت ماده/زیرمجموعه به انبار). دلیل: ${reason}`,
      timestamp: new Date().toISOString(),
    });

    await persistProductionWipState();
    await persistInventoryAppState();

    return res.json({
      success: true,
      message: `دستور تولید «${impact.rootMo.moNumber}» و ${Math.max(0, wipRemoved.deletedMoCount - 1)} زیرمجموعه وابسته با موفقیت حذف و کلیه موجودی‌های انبار به وضعیت قبل بازگردانده شدند.`,
      summary: {
        deletedMoNumbers: Array.from(impact.moNumbers),
        deletedMoCount: wipRemoved.deletedMoCount,
        deletedTransfersCount: wipRemoved.deletedTransfersCount,
        deletedLogsCount: wipRemoved.deletedLogsCount,
        reversalDocumentsCount: reversalDocsCreated.length,
        reversalDocumentNumbers: reversalDocsCreated.map(d => d.documentNumber),
        draftsCancelled,
        reservationsRemoved,
        transactionsRemoved,
        materialsReturnedCount: impact.materialsToReturn.length,
        outputsDeductedCount: impact.outputsToDeduct.length,
      },
    });
  } catch (error) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
      });
    }
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در حذف کامل دستور تولید و بازگشت موجودی',
    });
  }
});

/**
 * 17.4b. Load raw material / blanks into a Manufacturing Order operation
 */
apiRouter.post('/wip/manufacturing-orders/:id/load-material', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const updated = await loadMaterialIntoMoDb({
        moId: req.params.id,
        operationId: req.body?.operationId,
        quantity: Number(req.body?.quantity),
        sourceStockBalanceId: req.body?.sourceStockBalanceId,
        sourceWeightKg: req.body?.sourceWeightKg != null ? Number(req.body.sourceWeightKg) : undefined,
        sourceDeductQty: req.body?.sourceDeductQty != null ? Number(req.body.sourceDeductQty) : undefined,
        issueMode: req.body?.issueMode === 'BOM_COMPONENT_ISSUE' ? 'BOM_COMPONENT_ISSUE' : 'PRIMARY_INPUT',
        bomComponentId: req.body?.bomComponentId ? String(req.body.bomComponentId) : undefined,
        operatorName: req.body?.operatorName || 'انباردار / سرپرست خط',
        createdByUserId: req.body?.createdByUserId,
        notes: req.body?.notes,
        expectedVersion: req.body?.expectedVersion != null ? Number(req.body.expectedVersion) : undefined,
        idempotencyKey: String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined,
      });
      invalidateAllApiReadCache();
      return res.json({
        success: true,
        message: 'مواد اولیه / اقلام BOM با حواله انبار (MvT 261) به‌صورت اتمیک در دستور کار بارگذاری شد.',
        data: updated,
      });
    }

    const result = await executePersistentWipMutation(() =>
      loadMaterialIntoManufacturingOrder({
        moId: req.params.id,
        operationId: req.body?.operationId,
        quantity: Number(req.body?.quantity),
        operatorName: req.body?.operatorName || 'انباردار / سرپرست خط',
        notes: req.body?.notes,
      }),
    );
    if (!result.success) {
      return res.status(400).json(result);
    }
    await persistInventoryAppState();
    return res.json({
      success: true,
      message: 'مواد اولیه / بلنک با موفقیت در دستور کار بارگذاری شد.',
      data: result.data,
    });
  } catch (error) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
      });
    }
    const conflict = error instanceof Error && error.message.includes('WIP_SNAPSHOT_VERSION_CONFLICT');
    return res.status(conflict ? 409 : 500).json({
      success: false,
      conflict,
      error: error instanceof Error ? error.message : 'خطا در بارگذاری مواد به دستور ساخت',
    });
  }
});

/**
 * 17.5. Register Operation Input (Loading into machine from waiting queue)
 */
apiRouter.post('/wip/operations/input', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const updated = await registerOperationInputDb({
        moId: String(req.body?.moId || ''),
        operationId: String(req.body?.operationId || ''),
        quantity: Number(req.body?.quantity),
        operatorName: req.body?.operatorName,
        machineId: req.body?.machineId,
        notes: req.body?.notes,
        expectedVersion: req.body?.expectedVersion != null ? Number(req.body.expectedVersion) : undefined,
      });
      return res.json({
        success: true,
        message: 'ورودی مرحله با موفقیت ثبت شد و به پای دستگاه منتقل گردید.',
        data: updated,
      });
    }

    const result = await executePersistentWipMutation(() => registerOperationInput(req.body));
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.json({ success: true, message: 'ورودی مرحله با موفقیت ثبت شد و به پای دستگاه منتقل گردید.', data: result.data });
  } catch (error) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
      });
    }
    const conflict = error instanceof Error && error.message.includes('WIP_SNAPSHOT_VERSION_CONFLICT');
    return res.status(conflict ? 409 : 500).json({
      success: false,
      conflict,
      error: error instanceof Error ? error.message : 'خطا در ثبت ورودی مرحله',
    });
  }
});

/**
 * 17.6. Register Good Production, Scrap, Rework, Rejected Quantities
 */
apiRouter.post('/wip/operations/production', async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    const shiftId = typeof body.shiftId === 'string' ? body.shiftId.trim() : '';
    const createdByUserId = typeof body.createdByUserId === 'string' ? body.createdByUserId.trim() : undefined;
    if (idempotencyKey.length < 8 || idempotencyKey.length > 160) {
      return res.status(400).json({ success: false, error: 'کلید یکتای ثبت (idempotencyKey) با طول ۸ تا ۱۶۰ کاراکتر الزامی است.' });
    }
    if (!shiftId) {
      return res.status(400).json({ success: false, error: 'شناسه شیفت (shiftId) الزامی است.' });
    }

    if (!isDatabaseUrlConfigured()) {
      const resp = await postFallbackWipOperationProduction(
        body,
        partsStore,
        physicalCoilsStore,
        inventoryDocsStore,
        transactionsStore,
        reservationsStore,
        applyPostedDocumentSideEffects,
      );
      await persistProductionWipState();
      await persistInventoryAppState();
      return res.status(resp.duplicate ? 200 : 201).json(resp);
    }

    const posted = await postWipProductionDb({
      moId: typeof body.moId === 'string' ? body.moId.trim() : '',
      operationId: typeof body.operationId === 'string' ? body.operationId.trim() : '',
      idempotencyKey,
      relationalManufacturingOrderId: typeof body.relationalManufacturingOrderId === 'string'
        ? body.relationalManufacturingOrderId.trim()
        : undefined,
      relationalMachineId: typeof body.relationalMachineId === 'string'
        ? body.relationalMachineId.trim()
        : undefined,
      machineId: typeof body.machineId === 'string' ? body.machineId.trim() : undefined,
      shiftId,
      createdByUserId,
      operatorUserId: typeof body.operatorUserId === 'string' ? body.operatorUserId.trim() : undefined,
      reportDate: typeof body.reportDate === 'string' ? body.reportDate : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      goodQty: Number(body.goodQty) || 0,
      scrapQty: Number(body.scrapQty) || 0,
      reworkQty: Number(body.reworkQty) || 0,
      rejectedQty: Number(body.rejectedQty) || 0,
      scrapReason: typeof body.scrapReason === 'string' ? body.scrapReason : undefined,
      operatorName: typeof body.operatorName === 'string' ? body.operatorName : undefined,
      runTimeMinutes: body.runTimeMinutes != null && body.runTimeMinutes !== '' ? Number(body.runTimeMinutes) : undefined,
      downtimeMinutes: body.downtimeMinutes != null && body.downtimeMinutes !== '' ? Number(body.downtimeMinutes) : undefined,
      downtimeReason: typeof body.downtimeReason === 'string' ? body.downtimeReason : undefined,
      strokeCounterStart: body.strokeCounterStart != null && body.strokeCounterStart !== '' ? Number(body.strokeCounterStart) : undefined,
      strokeCounterEnd: body.strokeCounterEnd != null && body.strokeCounterEnd !== '' ? Number(body.strokeCounterEnd) : undefined,
      actualMaterialConsumedKg:
        body.actualMaterialConsumedKg != null && body.actualMaterialConsumedKg !== ''
          ? Number(body.actualMaterialConsumedKg)
          : undefined,
      allowOverproduction: Boolean(body.allowOverproduction),
      expectedVersion: body.expectedVersion != null ? Number(body.expectedVersion) : undefined,
    });

    return res.status(posted.duplicate ? 200 : 201).json({
      success: true,
      duplicate: posted.duplicate === true,
      message: posted.duplicate
        ? 'این گزارش قبلاً ثبت شده است؛ ثبت تکراری انجام نشد.'
        : 'گزارش تولید، گردش کاردکس و موجودی به‌صورت اتمیک ثبت شدند؛ انتقال سالم به مرحله بعد خودکار است.',
      data: posted.mo,
      report: posted.report,
      inventoryTransactionCount: posted.transactionCount ?? 0,
      inventoryPosted: true,
    });
  } catch (error) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
        inventoryPosted: false,
      });
    }
    const key = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
    if (key && isDatabaseUrlConfigured()) {
      const previous = await findWipProductionReportByKey(key).catch(() => null);
      if (previous) {
        return res.json({
          success: true,
          duplicate: true,
          message: 'این گزارش قبلاً توسط درخواست هم‌زمان دیگری ثبت شده است؛ ثبت تکراری انجام نشد.',
          report: previous,
          inventoryPosted: true,
        });
      }
    }
    const message = error instanceof Error ? error.message : 'خطا در ثبت اتمیک عملکرد تولید';
    const explicitStatus = typeof (error as any)?.statusCode === 'number' ? (error as any).statusCode : undefined;
    const status = explicitStatus || (/not found|missing|invalid|must |required|insufficient|mismatch|no validated|exactly one|does not match|changed during|conserve/i.test(message) ? 409 : 500);
    return res.status(status).json({ success: false, error: message, inventoryPosted: false });
  }
});

/**
 * 17.7. List All Inter-Operation Transfers
 */
apiRouter.get('/wip/transfers', async (_req: Request, res: Response) => {
  try {
    const data = isDatabaseUrlConfigured() ? await listWipTransfersDb() : wipTransfersStore;
    res.json({ success: true, count: data.length, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت حواله‌های انتقال',
    });
  }
});

/**
 * 17.8. Create Inter-Operation Transfer
 */
apiRouter.post('/wip/transfers', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const created = await createOperationTransferDb({
        moId: String(req.body?.moId || ''),
        fromOperationId: String(req.body?.fromOperationId || ''),
        toOperationId: String(req.body?.toOperationId || ''),
        quantity: Number(req.body?.quantity),
        dispatchedBy: req.body?.dispatchedBy,
        createdByUserId: req.body?.createdByUserId,
        notes: req.body?.notes,
        expectedVersion: req.body?.expectedVersion != null ? Number(req.body.expectedVersion) : undefined,
      });
      return res.status(201).json({
        success: true,
        message: 'حواله انتقال صادر شد و در وضعیت در حال انتقال (IN_TRANSIT) قرار گرفت.',
        data: created,
      });
    }

    const result = await executePersistentWipMutation(() => createOperationTransfer(req.body));
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.status(201).json({ success: true, message: 'حواله انتقال صادر شد و در وضعیت در حال انتقال قرار گرفت.', data: result.data });
  } catch (error) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
      });
    }
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در صدور حواله انتقال بین‌مراحل',
    });
  }
});

/**
 * 17.9. Approve & Receive Inter-Operation Transfer
 */
apiRouter.post('/wip/transfers/:id/approve', async (req: Request, res: Response) => {
  try {
    const { receivedBy, notes, expectedVersion, receivedByUserId } = req.body || {};
    if (isDatabaseUrlConfigured()) {
      const updated = await approveOperationTransferDb({
        transferId: req.params.id,
        receivedBy: receivedBy || 'سرپرست ایستگاه مقصد',
        createdByUserId: receivedByUserId,
        notes,
        expectedVersion: expectedVersion != null ? Number(expectedVersion) : undefined,
      });
      return res.json({
        success: true,
        message: 'حواله تحویل شد و به موجودی در انتظار ایستگاه مقصد اضافه گردید.',
        data: updated,
      });
    }

    const result = await executePersistentWipMutation(() => approveOperationTransfer({
      transferId: req.params.id,
      receivedBy: receivedBy || 'سرپرست ایستگاه مقصد',
      notes,
    }));
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.json({ success: true, message: 'حواله تحویل شد و به موجودی در انتظار ایستگاه مقصد اضافه گردید.', data: result.data });
  } catch (error) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
      });
    }
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تأیید و تحویل حواله انتقال',
    });
  }
});

/**
 * 17.10. Reject Inter-Operation Transfer
 */
apiRouter.post('/wip/transfers/:id/reject', async (req: Request, res: Response) => {
  try {
    const { rejectedBy, rejectionReason, expectedVersion, rejectedByUserId } = req.body || {};
    if (isDatabaseUrlConfigured()) {
      const updated = await rejectOperationTransferDb({
        transferId: req.params.id,
        rejectedBy: rejectedBy || 'بازرس کنترل کیفیت',
        createdByUserId: rejectedByUserId,
        rejectionReason: rejectionReason || 'مغایرت تعداد یا عدم انطباق کیفی در ورودی',
        expectedVersion: expectedVersion != null ? Number(expectedVersion) : undefined,
      });
      return res.json({
        success: true,
        message: 'حواله رد شد و قطعات به مرحله مبدأ بازگردانده شدند.',
        data: updated,
      });
    }

    const result = await executePersistentWipMutation(() => rejectOperationTransfer({
      transferId: req.params.id,
      rejectedBy: rejectedBy || 'بازرس کنترل کیفیت',
      rejectionReason: rejectionReason || 'مغایرت تعداد یا عدم انطباق کیفی در ورودی',
    }));
    if (!result.success) {
      return res.status(400).json(result);
    }
    return res.json({ success: true, message: 'حواله رد شد و قطعات به مرحله مبدأ بازگردانده شدند.', data: result.data });
  } catch (error) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
      });
    }
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در رد حواله انتقال',
    });
  }
});

/**
 * 17.11. Run Mathematical Reconciliation Audit for Manufacturing Order
 */
apiRouter.get('/wip/reconciliation/:moId', async (req: Request, res: Response) => {
  try {
    const audit = isDatabaseUrlConfigured()
      ? await calculateMoReconciliationDb(req.params.moId)
      : calculateMoReconciliation(req.params.moId);
    if (!audit) {
      return res.status(404).json({ success: false, error: 'دستور تولید جهت بازرسی تراز یافت نشد.' });
    }
    res.json({ success: true, data: audit });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در انجام موازنه پایستگی قطعات',
    });
  }
});

/**
 * 17.12. Get WIP Activity Logs
 */
apiRouter.get('/wip/logs', async (_req: Request, res: Response) => {
  try {
    const data = isDatabaseUrlConfigured() ? await listProductionActivityLogsDb() : productionLogsStore;
    res.json({ success: true, count: data.length, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت لاگ فعالیت‌های کارگاهی',
    });
  }
});

// =========================================================================
// 18. PRODUCTION PLANNING ENGINE & MACHINE ASSIGNMENT ENDPOINTS
// =========================================================================

/**
 * 18.1. Get Planning Dashboard Metrics
 */
apiRouter.get('/planning/dashboard-metrics', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const [readModel, openOrdersCount, proposals, planVsActualReport] = await Promise.all([
        getRelationalPlanningReadModel(),
        prisma.customerOrder.count({ where: { documentStatus: { notIn: ['CLOSED', 'CANCELLED'] } } }),
        prisma.productionPlanProposal.findMany({ select: { status: true } }),
        getUnifiedPlanVsActualReportDb({}).catch(() => null),
      ]);
      const requirements = readModel.requirements || [];
      const totalGrossDemandPieces = requirements.reduce(
        (sum: number, r: any) => sum + Number(r.grossDemandQty ?? r.grossDemandQuantity ?? 0),
        0,
      );
      const totalNetProductionRequirementsPieces = requirements.reduce(
        (sum: number, r: any) => sum + Number(r.netProductionRequirement ?? r.netToProduceQuantity ?? 0),
        0,
      );
      const totalMaterialShortageKg = requirements.reduce((sum: number, r: any) => sum + Number(r.materialShortageKg || 0), 0);
      const activeSuggestionsCount = proposals.filter((p: any) => p.status === 'DRAFT').length;
      const approvedPlansCount = proposals.filter((p: any) => p.status === 'APPROVED' || p.status === 'RELEASED').length;
      const averageMachineCapacityUtilizationPercent = Number(
        readModel.capacitySummary?.averageUtilizationPercent ?? 0,
      );
      const criticalPartsRequiringImmediateAction = requirements
        .filter((r: any) => Number(r.netProductionRequirement ?? r.netToProduceQuantity ?? 0) > 0 || r.hasMaterialShortage)
        .map((r: any) => ({
          partCode: r.partCode,
          partName: r.partName,
          netShortage: Number(r.netProductionRequirement ?? r.netToProduceQuantity ?? 0),
          dueDate: r.demandLines?.[0]?.dueDate || new Date().toISOString(),
          hasMaterialShortage: Boolean(r.hasMaterialShortage),
        }));

      const pvaRows = planVsActualReport?.data || [];
      const pvaSummary = planVsActualReport?.summary || {
        totalPlannedQuantity: pvaRows.reduce((s: number, r: any) => s + Number(r.plannedQuantity || 0), 0),
        totalActualProducedQuantity: pvaRows.reduce((s: number, r: any) => s + Number(r.actualProducedQuantity || 0), 0),
        totalActualScrapQuantity: pvaRows.reduce((s: number, r: any) => s + Number(r.actualScrapQuantity || 0), 0),
        totalRemainingQuantity: pvaRows.reduce((s: number, r: any) => s + Number(r.remainingQuantity || 0), 0),
        overallAchievementRatePercent: 0,
        mpsRowsCount: pvaRows.filter((r: any) => r.planSource === 'MPS_PLAN').length,
        standaloneRowsCount: pvaRows.filter((r: any) => r.planSource === 'STANDALONE_MO').length,
        carryoverRowsCount: pvaRows.filter((r: any) => r.isOverdueCarryover).length,
        activeProposalsCount: activeSuggestionsCount,
      };

      return res.json({
        success: true,
        source: 'postgresql',
        data: {
          totalOpenOrdersCount: openOrdersCount,
          totalGrossDemandPieces,
          totalNetProductionRequirementsPieces,
          totalMaterialShortageKg,
          activeSuggestionsCount,
          approvedPlansCount,
          infeasiblePlansCount: requirements.filter(
            (r: any) =>
              !r.routeId ||
              r.hasMaterialShortage ||
              (Array.isArray(r.route) && r.route.some((s: any) => s.machineSelectionStatus === 'NO_ELIGIBLE_MACHINE')),
          ).length,
          averageMachineCapacityUtilizationPercent,
          criticalPartsRequiringImmediateAction,
          // Synchronized Plan vs Actual aggregates for Planning & Reports modules
          totalPlannedProductionPieces: pvaSummary.totalPlannedQuantity,
          totalActualProducedPieces: pvaSummary.totalActualProducedQuantity,
          totalActualScrapPieces: pvaSummary.totalActualScrapQuantity,
          totalRemainingPlannedPieces: pvaSummary.totalRemainingQuantity,
          overallPlanAchievementRatePercent: pvaSummary.overallAchievementRatePercent,
          planVsActualSummary: pvaSummary,
          planVsActualRows: pvaRows,
          planVsActualSyncedAt: planVsActualReport?.meta?.generatedAt || new Date().toISOString(),
        },
      });
    }
    const metrics = getPlanningDashboardMetrics();
    const fallbackPva = getFallbackPlanVsActual({});
    const pvaRows = fallbackPva?.data || [];
    const totalPlannedProductionPieces = pvaRows.reduce((s: number, r: any) => s + Number(r.plannedQuantity || 0), 0);
    const totalActualProducedPieces = pvaRows.reduce((s: number, r: any) => s + Number(r.actualProducedQuantity || 0), 0);
    const totalActualScrapPieces = pvaRows.reduce((s: number, r: any) => s + Number(r.actualScrapQuantity || 0), 0);
    const totalRemainingPlannedPieces = pvaRows.reduce((s: number, r: any) => s + Number(r.remainingQuantity || 0), 0);
    const overallPlanAchievementRatePercent =
      totalPlannedProductionPieces > 0
        ? Math.round((totalActualProducedPieces / totalPlannedProductionPieces) * 1000) / 10
        : 0;
    res.json({
      success: true,
      data: {
        ...metrics,
        totalPlannedProductionPieces,
        totalActualProducedPieces,
        totalActualScrapPieces,
        totalRemainingPlannedPieces,
        overallPlanAchievementRatePercent,
        planVsActualSummary: {
          totalPlannedQuantity: totalPlannedProductionPieces,
          totalActualProducedQuantity: totalActualProducedPieces,
          totalActualScrapQuantity: totalActualScrapPieces,
          totalRemainingQuantity: totalRemainingPlannedPieces,
          overallAchievementRatePercent: overallPlanAchievementRatePercent,
          mpsRowsCount: pvaRows.filter((r: any) => r.planSource === 'MPS_PLAN').length,
          standaloneRowsCount: pvaRows.filter((r: any) => r.planSource === 'STANDALONE_MO').length,
          carryoverRowsCount: pvaRows.filter((r: any) => r.isOverdueCarryover).length,
        },
        planVsActualRows: pvaRows,
        planVsActualSyncedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه معیارهای برنامه‌ریزی تولید',
    });
  }
});

/**
 * 18.2. Get Multi-Stage Net Requirements (Gross Demand, Available FG, WIP Credit, Material Shortage)
 */
apiRouter.get('/planning/read-model', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const data = await getRelationalPlanningReadModel();
      return res.json({ success: true, source: 'postgresql', data });
    }
    const data = getFallbackPlanningReadModel(partsStore, routingsStore, machinesStore, inventoryDocsStore, reservationsStore);
    return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', data });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بارگذاری مدل relational برنامه‌ریزی',
    });
  }
});

apiRouter.get('/planning/proposals', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const data = await listRelationalPlanProposals();
      return res.json({ success: true, count: data.length, source: 'postgresql', data });
    }
    const data = listFallbackProposals(partsStore, routingsStore, machinesStore, inventoryDocsStore, reservationsStore);
    return res.json({ success: true, count: data.length, source: 'in-memory-parity', data });
  } catch (error) {
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در دریافت پیشنهادهای برنامه' });
  }
});

apiRouter.get('/planning/proposals/:id', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const relData = await getRelationalPlanProposal(req.params.id);
      if (!relData) return res.status(404).json({ success: false, error: 'پیشنهاد برنامه در PostgreSQL یافت نشد.' });
      return res.json({ success: true, source: 'postgresql', data: relData });
    }
    const data = getFallbackProposal(req.params.id);
    if (!data) return res.status(404).json({ success: false, error: 'پیشنهاد برنامه یافت نشد.' });
    return res.json({ success: true, data });
  } catch (error) {
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در دریافت جزئیات پیشنهاد برنامه' });
  }
});

apiRouter.post('/planning/proposals/regenerate', async (req: Request, res: Response) => {
  try {
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;
    if (isDatabaseUrlConfigured()) {
      const data = await createRelationalPlanProposal(notes);
      return res.status(201).json({ success: true, message: 'پیشنهاد نسخه ۱ از داده‌های relational ایجاد شد.', data });
    }
    const data = createFallbackProposal(notes, partsStore, routingsStore, machinesStore, inventoryDocsStore, reservationsStore);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: 'پیشنهاد نسخه ۱ از اطلاعات جاری ایجاد شد.', data });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'خطا در تولید پیشنهاد برنامه';
    return res.status(/وجود ندارد|پوشش می‌دهند|مسیر تولید ناقص|تاییدشده هنوز صادر نشده/i.test(message) ? 409 : 500).json({ success: false, error: message });
  }
});

apiRouter.post('/planning/proposals/:id/revise', async (req: Request, res: Response) => {
  try {
    const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
    const note = typeof req.body?.note === 'string' ? req.body.note : 'اصلاح دستی پیشنهاد برنامه';
    if (isDatabaseUrlConfigured()) {
      const rel = await getRelationalPlanProposal(req.params.id);
      if (!rel) return res.status(404).json({ success: false, error: 'پیشنهاد برنامه در PostgreSQL یافت نشد.' });
      const data = await reviseRelationalPlanProposal(req.params.id, changes, note);
      return res.status(201).json({ success: true, message: `نسخه ${data.version} به‌صورت پیش‌نویس ایجاد شد.`, data });
    }
    const data = reviseFallbackProposal(req.params.id, changes, note);
    await persistInventoryAppState();
    return res.status(201).json({ success: true, message: `نسخه ${data.version} به‌صورت پیش‌نویس ایجاد شد.`, data });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'خطا در اصلاح پیشنهاد برنامه';
    return res.status(/یافت نشد/i.test(message) ? 404 : 400).json({ success: false, error: message });
  }
});

apiRouter.post('/planning/proposals/:id/approve', async (req: Request, res: Response) => {
  try {
    const approvedBy = typeof req.body?.approvedBy === 'string' && req.body.approvedBy.trim() ? req.body.approvedBy.trim() : 'کاربر تاییدکننده';
    if (isDatabaseUrlConfigured()) {
      const rel = await getRelationalPlanProposal(req.params.id);
      if (!rel) return res.status(404).json({ success: false, error: 'پیشنهاد برنامه در PostgreSQL یافت نشد.' });
      const data = await approveRelationalPlanProposal(req.params.id, approvedBy);
      return res.json({ success: true, message: 'پیشنهاد در PostgreSQL تایید شد.', data });
    }
    const data = approveFallbackProposal(req.params.id, approvedBy);
    await persistInventoryAppState();
    return res.json({ success: true, message: 'پیشنهاد با موفقیت تأیید شد.', data });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'خطا در تایید پیشنهاد';
    return res.status(/یافت نشد/i.test(message) ? 404 : 409).json({ success: false, error: message });
  }
});

apiRouter.post('/planning/proposals/:id/release', async (req: Request, res: Response) => {
  try {
    const releasedBy = typeof req.body?.releasedBy === 'string' && req.body.releasedBy.trim() ? req.body.releasedBy.trim() : 'کاربر صادرکننده';
    if (isDatabaseUrlConfigured()) {
      const rel = await getRelationalPlanProposal(req.params.id);
      if (!rel) return res.status(404).json({ success: false, error: 'پیشنهاد برنامه در PostgreSQL یافت نشد.' });
      const data = await releaseRelationalPlanProposal(req.params.id, releasedBy);
      return res.status(data.replayed ? 200 : 201).json({
        success: true,
        message: data.replayed ? 'این پیشنهاد قبلاً صادر شده است؛ دستورهای ساخت قبلی بازگردانده شدند.' : 'برنامه تولید و دستورهای ساخت به‌صورت تراکنشی در PostgreSQL صادر شدند.',
        data,
      });
    }
    const data = await releaseFallbackProposal(req.params.id, releasedBy, partsStore, routingsStore);
    await persistProductionWipState();
    await persistInventoryAppState();
    return res.status(data.replayed ? 200 : 201).json({
      success: true,
      message: data.replayed ? 'این پیشنهاد قبلاً صادر شده است؛ دستورهای ساخت قبلی بازگردانده شدند.' : 'برنامه تولید و دستورهای ساخت با موفقیت صادر شدند.',
      data,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'خطا در صدور برنامه تولید';
    return res.status(/یافت نشد/i.test(message) ? 404 : 409).json({ success: false, error: message });
  }
});

apiRouter.post('/planning/proposals/:id/approve-and-release', async (req: Request, res: Response) => {
  try {
    const actor = typeof req.body?.actor === 'string' && req.body.actor.trim()
      ? req.body.actor.trim()
      : (typeof req.body?.releasedBy === 'string' && req.body.releasedBy.trim() ? req.body.releasedBy.trim() : 'مدیر برنامه‌ریزی تولید');

    if (isDatabaseUrlConfigured()) {
      const rel = await getRelationalPlanProposal(req.params.id);
      if (!rel) return res.status(404).json({ success: false, error: 'پیشنهاد برنامه در PostgreSQL یافت نشد.' });
      if (rel.status === 'DRAFT') {
        await approveRelationalPlanProposal(req.params.id, actor);
      }
      const data = await releaseRelationalPlanProposal(req.params.id, actor);
      const moNumbers = (data.manufacturingOrders || []).map((m: any) => m.moNumber);
      return res.status(data.replayed ? 200 : 201).json({
        success: true,
        message: data.replayed
          ? `این پیشنهاد قبلاً صادر شده است (برنامه ${data.plan?.planNumber}).`
          : `پیشنهاد تأیید و برنامه «${data.plan?.planNumber}» به همراه ${moNumbers.length} دستور کار [${moNumbers.join('، ')}] در PostgreSQL صادر شد.`,
        data,
      });
    }

    const fb = getFallbackProposal(req.params.id);
    if (!fb) {
      return res.status(404).json({ success: false, error: 'پیشنهاد برنامه یافت نشد.' });
    }
    if (fb.status === 'DRAFT') {
      approveFallbackProposal(req.params.id, actor);
    }
    const data = await releaseFallbackProposal(req.params.id, actor, partsStore, routingsStore);
    await persistProductionWipState();
    await persistInventoryAppState();
    const moNumbers = (data.manufacturingOrders || []).map((m: any) => m.moNumber);
    return res.status(data.replayed ? 200 : 201).json({
      success: true,
      message: data.replayed
        ? `این پیشنهاد قبلاً صادر شده است (برنامه ${data.plan?.planNumber}).`
        : `پیشنهاد تأیید و برنامه «${data.plan?.planNumber}» با دستور کارهای [${moNumbers.join('، ')}] به WIP صادر شد.`,
      data,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'خطا در تأیید و صدور فوری دستور کار';
    return res.status(/یافت نشد/i.test(message) ? 404 : 409).json({ success: false, error: message });
  }
});

/**
 * 18.2b Live Multi-Scenario Industrial Engine (12 Real Automotive-Stamping Scenarios + Live KPIs)
 */
const getScenarioStores = () => ({
  parts: partsStore,
  machines: machinesStore,
  routings: routingsStore,
  dies: diesStore,
  contracts: contractsStore,
  physicalCoils: physicalCoilsStore,
  inventoryDocs: inventoryDocsStore,
  reservations: reservationsStore,
  transactions: transactionsStore,
  auditLogs: auditLogsStore,
});

apiRouter.get('/scenarios/catalog', (_req: Request, res: Response) => {
  try {
    const data = getScenarioSelectors(getScenarioStores());
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت فهرست سناریوهای صنعتی',
    });
  }
});

apiRouter.get('/scenarios/kpi-snapshot', (_req: Request, res: Response) => {
  try {
    const data = getIndustrialKpiSnapshot(getScenarioStores());
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه شاخص‌های کلیدی تولید و موجودی',
    });
  }
});

apiRouter.post('/scenarios/evaluate', (req: Request, res: Response) => {
  try {
    const scenarioId = String(req.body?.scenarioId || 'PROD_ORDER') as ScenarioId;
    if (!SCENARIO_CATALOG.some(c => c.id === scenarioId)) {
      return res.status(400).json({ success: false, error: 'شناسه سناریو معتبر نیست.' });
    }
    const evaluation = evaluateIndustrialScenario(
      {
        scenarioId,
        partIdOrCode: req.body?.partIdOrCode,
        coilId: req.body?.coilId,
        quantity: req.body?.quantity,
        machineId: req.body?.machineId,
      },
      getScenarioStores(),
    );
    res.json({ success: true, data: evaluation });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ارزیابی سناریو',
    });
  }
});

apiRouter.post('/scenarios/mrp-feasibility', (req: Request, res: Response) => {
  try {
    const data = simulateMrpFeasibility(
      {
        partIdOrCode: req.body?.partIdOrCode,
        proposedQty: Number(req.body?.proposedQty) || 5000,
        targetDueDate: req.body?.targetDueDate ? String(req.body.targetDueDate) : undefined,
        deductExistingFgAndWip: req.body?.deductExistingFgAndWip !== false,
      },
      getScenarioStores(),
    );
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای شبیه‌ساز امکان‌سنجی MRP',
    });
  }
});

apiRouter.post('/scenarios/execute', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      return res.status(410).json({
        success: false,
        error:
          'اجرای مستقیم سناریوی حافظه‌ای در حالت اتصال به PostgreSQL غیرفعال است تا از دستکاری اسنپ‌شات WIP و انبار جلوگیری شود. لطفاً عملیات تولید و WIP را از مسیرهای رسمی relational (/api/wip/*) ثبت کنید.',
      });
    }
    const scenarioId = String(req.body?.scenarioId || 'PROD_ORDER') as ScenarioId;
    if (!SCENARIO_CATALOG.some(c => c.id === scenarioId)) {
      return res.status(400).json({ success: false, error: 'شناسه سناریو معتبر نیست.' });
    }
    const result = await executeIndustrialScenario(
      {
        scenarioId,
        partIdOrCode: req.body?.partIdOrCode,
        coilId: req.body?.coilId,
        quantity: req.body?.quantity,
        machineId: req.body?.machineId,
        userName: req.body?.userName,
      },
      getScenarioStores(),
    );
    await persistInventoryAppState();
    await persistProductionWipState();
    res.status(201).json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'خطا در اجرای سناریوی صنعتی';
    res.status(/یافت نشد|معتبر نیست|ثبت نشده/i.test(msg) ? 409 : 500).json({
      success: false,
      error: msg,
    });
  }
});

apiRouter.get('/planning/net-requirements', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const readModel = await getRelationalPlanningReadModel();
      return res.json({
        success: true,
        count: readModel.requirements.length,
        data: readModel.requirements,
        source: 'postgresql',
        generatedAt: readModel.generatedAt,
      });
    }
    const requirements = calculateNetRequirements();
    res.json({ success: true, count: requirements.length, data: requirements, source: 'memory-fallback' });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه خالص احتیاجات تولید',
    });
  }
});

/**
 * 18.3. Get All Proposed Production Plan Suggestions
 */
apiRouter.get('/planning/suggestions', (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      return res.status(409).json({
        success: false,
        code: 'RELATIONAL_PLAN_LIFECYCLE_PENDING',
        error: 'در حالت پایگاه داده PostgreSQL، پیشنهادهای برنامه‌ریزی از مسیر /api/planning/proposals خوانده می‌شوند.',
      });
    }
    res.json({ success: true, count: planSuggestionsStore.length, data: planSuggestionsStore });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت برنامه‌های پیشنهادی',
    });
  }
});

/**
 * 18.4. Get Single Suggestion Details
 */
apiRouter.get('/planning/suggestions/:id', (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      return res.status(409).json({
        success: false,
        code: 'RELATIONAL_PLAN_LIFECYCLE_PENDING',
        error: 'در حالت پایگاه داده PostgreSQL، پیشنهادهای برنامه‌ریزی از مسیر /api/planning/proposals خوانده می‌شوند.',
      });
    }
    const suggestion = planSuggestionsStore.find(s => s.id === req.params.id);
    if (!suggestion) {
      return res.status(404).json({ success: false, error: 'برنامه پیشنهادی یافت نشد.' });
    }
    res.json({ success: true, data: suggestion });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت جزئیات برنامه',
    });
  }
});

/**
 * 18.5. Regenerate Suggestions Based on Fresh Demand and WIP
 */
apiRouter.post('/planning/suggestions/regenerate', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      return res.status(409).json({
        success: false,
        code: 'RELATIONAL_PLAN_LIFECYCLE_PENDING',
        error: 'در حالت پایگاه داده PostgreSQL از مسیر /api/planning/proposals/regenerate استفاده کنید.',
      });
    }
    planSuggestionsStore.length = 0; // Clear
    const fresh = generateProductionPlanSuggestions();
    planSuggestionsStore.push(...fresh);
    await persistInventoryAppState();
    res.json({ success: true, message: 'برنامه‌ریزی تولید بر مبنای آخرین سفارشات و وضعیت WIP مجدداً محاسبه شد.', data: fresh });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بازتولید محاسبات برنامه‌ریزی',
    });
  }
});

/**
 * 18.6. Approve Proposed Plan
 */
apiRouter.post('/planning/suggestions/:id/approve', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      return res.status(409).json({
        success: false,
        code: 'RELATIONAL_PLAN_LIFECYCLE_PENDING',
        error: 'در حالت پایگاه داده PostgreSQL از مسیر /api/planning/proposals/:id/approve استفاده کنید.',
      });
    }
    const approvedBy = req.body.approvedBy || 'مهندس حسینی (مدیر تولید)';
    const result = approvePlanSuggestion(req.params.id, approvedBy);
    if (!result.success) return res.status(400).json(result);
    await persistInventoryAppState();
    res.json({ success: true, message: 'برنامه پیشنهادی با موفقیت تأیید شد و آماده صدور به سالن تولید گردید.', data: result.data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تأیید برنامه تولید',
    });
  }
});

/**
 * 18.7. Release Approved Plan to Official Manufacturing Order
 */
apiRouter.post('/planning/suggestions/:id/release-mo', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      return res.status(409).json({
        success: false,
        code: 'RELATIONAL_PLAN_LIFECYCLE_PENDING',
        error: 'در حالت پایگاه داده PostgreSQL از مسیر /api/planning/proposals/:id/release استفاده کنید.',
      });
    }
    const releasedBy = req.body.releasedBy || 'مهندس حسینی (مدیر تولید)';
    const result = releasePlanToManufacturingOrder(req.params.id, releasedBy);
    if (!result.success) return res.status(400).json(result);
    await persistProductionWipState();
    await persistInventoryAppState();
    res.status(201).json({
      success: true,
      message: `برنامه با موفقیت به دستور ساخت رسمی شماره ${result.mo?.moNumber} تبدیل و مراحل عملیاتی صادر شدند.`,
      mo: result.mo,
      plan: result.plan,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در صدور دستور کار از روی برنامه',
    });
  }
});

/**
 * 18.8. Revise Plan Operations / Versioning
 */
apiRouter.post('/planning/suggestions/:id/revise', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      return res.status(409).json({
        success: false,
        code: 'RELATIONAL_PLAN_LIFECYCLE_PENDING',
        error: 'در حالت پایگاه داده PostgreSQL از مسیر /api/planning/proposals/:id/revise استفاده کنید.',
      });
    }
    const { modifiedOperations, note } = req.body;
    const result = revisePlanVersion(req.params.id, modifiedOperations, note || 'اصلاح دستی تخصیص ماشین‌آلات');
    if (!result.success) return res.status(400).json(result);
    await persistInventoryAppState();
    res.json({ success: true, message: `نسخه برنامه به ${result.data?.planVersion} ارتقا یافت و ذخیره شد.`, data: result.data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت ویرایش نسخه برنامه',
    });
  }
});

/**
 * 18.9. Dynamic Machine Eligibility Evaluation
 */
apiRouter.post('/planning/evaluate-machine-eligibility', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const candidateMachines = await evaluateRelationalMachineEligibility(req.body || {});
      return res.json({ success: true, source: 'postgresql', data: candidateMachines });
    }
    const candidateMachines = evaluateMachineEligibility(req.body);
    return res.json({ success: true, source: 'memory-fallback', data: candidateMachines });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ارزیابی شرایط ماشین‌آلات',
    });
  }
});

/**
 * 18.9b. Machine Capacity Timeline, Shift Availability, Conflict Detection & Planner-Controlled Assignments
 */
apiRouter.get('/planning/machine-capacity', async (req: Request, res: Response) => {
  try {
    const filters = {
      date: typeof req.query.date === 'string' && req.query.date ? req.query.date : undefined,
      hall: typeof req.query.hall === 'string' && req.query.hall ? req.query.hall : undefined,
      machineId: typeof req.query.machineId === 'string' && req.query.machineId ? req.query.machineId : undefined,
      onlyConflicts: req.query.onlyConflicts === 'true',
    };
    if (isDatabaseUrlConfigured()) {
      const data = await getRelationalMachineCapacity(filters);
      return res.json({ success: true, source: 'postgresql', data });
    }
    const data = getFallbackMachineCapacity(machinesStore, filters, diesStore);
    return res.json({ success: true, source: 'memory-fallback', data });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت ظرفیت و برنامه شیفت ماشین‌آلات',
    });
  }
});

apiRouter.post('/planning/machine-assignments', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const created = await createRelationalMachineAssignment({
        productionOperationId: req.body?.productionOperationId,
        machineId: req.body?.machineId,
        shiftId: req.body?.shiftId,
        assignedDate: req.body?.assignedDate,
        assignedOperatorId: req.body?.assignedOperatorId,
        notes: req.body?.notes,
        allowConflictOverride: Boolean(req.body?.allowConflictOverride),
        actor: typeof req.body?.actor === 'string' ? req.body.actor : undefined,
      });
      return res.status(201).json({
        success: true,
        source: 'postgresql',
        message: 'تخصیص ماشین و شیفت با موفقیت ثبت شد.',
        data: created,
      });
    }
    const created = createFallbackMachineAssignment(req.body || {}, machinesStore, diesStore);
    await persistProductionWipState();
    return res.status(201).json({
      success: true,
      source: 'memory-fallback',
      message: 'تخصیص ماشین و شیفت ثبت شد.',
      data: created,
    });
  } catch (error: any) {
    const status = Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت تخصیص ماشین',
      conflicts: error?.conflicts,
    });
  }
});

apiRouter.put('/planning/machine-assignments/:id', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const updated = await updateRelationalMachineAssignment(req.params.id, {
        machineId: req.body?.machineId,
        shiftId: req.body?.shiftId,
        assignedDate: req.body?.assignedDate,
        status: req.body?.status,
        assignedOperatorId: req.body?.assignedOperatorId,
        notes: req.body?.notes,
        allowConflictOverride: Boolean(req.body?.allowConflictOverride),
        actor: typeof req.body?.actor === 'string' ? req.body.actor : undefined,
      });
      return res.json({
        success: true,
        source: 'postgresql',
        message: 'زمان‌بندی و تخصیص ماشین بروزرسانی شد.',
        data: updated,
      });
    }
    const updated = updateFallbackMachineAssignment(req.params.id, req.body || {}, machinesStore, diesStore);
    await persistProductionWipState();
    return res.json({
      success: true,
      source: 'memory-fallback',
      message: 'زمان‌بندی و تخصیص ماشین بروزرسانی شد.',
      data: updated,
    });
  } catch (error: any) {
    const status = Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بروزرسانی تخصیص ماشین',
      conflicts: error?.conflicts,
    });
  }
});

apiRouter.post('/planning/machine-assignments/:id/cancel', async (req: Request, res: Response) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    const actor = typeof req.body?.actor === 'string' ? req.body.actor : undefined;
    if (isDatabaseUrlConfigured()) {
      const result = await cancelRelationalMachineAssignment(req.params.id, reason, actor);
      return res.json({
        success: true,
        source: 'postgresql',
        replayed: result.replayed,
        message: result.replayed ? 'این تخصیص قبلاً لغو شده است.' : 'تخصیص ماشین با حفظ سابقه ممیزی لغو شد.',
        data: result.assignment,
      });
    }
    const result = cancelFallbackMachineAssignment(req.params.id, reason);
    await persistProductionWipState();
    return res.json({
      success: true,
      source: 'memory-fallback',
      replayed: result.replayed,
      message: result.replayed ? 'این تخصیص قبلاً لغو شده است.' : 'تخصیص ماشین لغو شد.',
      data: result.assignment,
    });
  } catch (error: any) {
    const status = Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در لغو تخصیص ماشین',
    });
  }
});

/**
 * 18.10. KPIMS P3: Shop-Floor Production Execution, Lifecycle Control, Downtime & KPIs
 */
apiRouter.get('/shop-floor/execution-board', async (req: Request, res: Response) => {
  try {
    const filters = {
      moId: typeof req.query.moId === 'string' && req.query.moId ? req.query.moId : undefined,
      machineId: typeof req.query.machineId === 'string' && req.query.machineId ? req.query.machineId : undefined,
      shiftId: typeof req.query.shiftId === 'string' && req.query.shiftId ? req.query.shiftId : undefined,
      executionState:
        typeof req.query.executionState === 'string' && req.query.executionState ? req.query.executionState : undefined,
      search: typeof req.query.search === 'string' && req.query.search ? req.query.search : undefined,
    };

    if (isDatabaseUrlConfigured()) {
      const data = await getRelationalShopFloorBoard(filters);
      return res.json({ success: true, ...data });
    }
    const data = getFallbackShopFloorBoard(machinesStore, operatorsStore, filters);
    return res.json({ success: true, ...data });
  } catch (error: any) {
    const status = error instanceof WipServiceError ? error.statusCode : Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت تابلوی اجرای کارگاه',
    });
  }
});

apiRouter.post('/shop-floor/operations/:operationId/start', async (req: Request, res: Response) => {
  try {
    const operationId = req.params.operationId;
    const body = req.body || {};
    if (isDatabaseUrlConfigured()) {
      const result = await startShopFloorOperation({
        operationId,
        idempotencyKey: body.idempotencyKey,
        machineId: typeof body.machineId === 'string' && body.machineId.trim() ? body.machineId.trim() : undefined,
        shiftId: typeof body.shiftId === 'string' && body.shiftId.trim() ? body.shiftId.trim() : undefined,
        operatorUserId: typeof body.operatorUserId === 'string' && body.operatorUserId.trim() ? body.operatorUserId.trim() : undefined,
        operatorName: typeof body.operatorName === 'string' ? body.operatorName : undefined,
        moveWaitingToInProgress: body.moveWaitingToInProgress !== false,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        expectedVersion: body.expectedVersion != null ? Number(body.expectedVersion) : undefined,
      });
      return res.json({
        success: true,
        source: 'postgresql',
        duplicate: result.duplicate,
        message: result.duplicate ? 'درخواست تکراری شروع عملیات؛ وضعیت فعلی بازگردانده شد.' : 'عملیات تولید روی ماشین آغاز شد.',
        data: result.operation,
        executionState: result.executionState,
      });
    }

    const result = startFallbackOperation({ ...body, operationId }, machinesStore);
    if (!result.duplicate) await persistProductionWipState();
    return res.json({
      success: true,
      source: 'memory-fallback',
      duplicate: result.duplicate,
      message: result.duplicate ? 'درخواست تکراری شروع عملیات.' : 'عملیات تولید روی ماشین آغاز شد.',
      data: result.operation,
      executionState: result.executionState,
    });
  } catch (error: any) {
    const status = error instanceof WipServiceError ? error.statusCode : Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      conflict: error instanceof WipServiceError ? error.conflict : status === 409,
      error: error instanceof Error ? error.message : 'خطا در شروع عملیات کارگاه',
    });
  }
});

apiRouter.post('/shop-floor/operations/:operationId/pause', async (req: Request, res: Response) => {
  try {
    const operationId = req.params.operationId;
    const body = req.body || {};
    if (isDatabaseUrlConfigured()) {
      const result = await pauseShopFloorOperation({
        operationId,
        idempotencyKey: body.idempotencyKey,
        reason: body.reason,
        isDowntime: Boolean(body.isDowntime),
        operatorUserId: typeof body.operatorUserId === 'string' && body.operatorUserId.trim() ? body.operatorUserId.trim() : undefined,
        operatorName: typeof body.operatorName === 'string' ? body.operatorName : undefined,
        expectedVersion: body.expectedVersion != null ? Number(body.expectedVersion) : undefined,
      });
      return res.json({
        success: true,
        source: 'postgresql',
        duplicate: result.duplicate,
        message: result.duplicate ? 'درخواست تکراری توقف عملیات.' : 'عملیات موقتاً متوقف (PAUSED) شد.',
        data: result.operation,
        executionState: result.executionState,
      });
    }

    const result = pauseFallbackOperation({ ...body, operationId });
    if (!result.duplicate) await persistProductionWipState();
    return res.json({
      success: true,
      source: 'memory-fallback',
      duplicate: result.duplicate,
      message: result.duplicate ? 'درخواست تکراری توقف عملیات.' : 'عملیات موقتاً متوقف شد.',
      data: result.operation,
      executionState: result.executionState,
    });
  } catch (error: any) {
    const status = error instanceof WipServiceError ? error.statusCode : Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      conflict: error instanceof WipServiceError ? error.conflict : status === 409,
      error: error instanceof Error ? error.message : 'خطا در توقف عملیات کارگاه',
    });
  }
});

apiRouter.post('/shop-floor/operations/:operationId/resume', async (req: Request, res: Response) => {
  try {
    const operationId = req.params.operationId;
    const body = req.body || {};
    if (isDatabaseUrlConfigured()) {
      const result = await resumeShopFloorOperation({
        operationId,
        idempotencyKey: body.idempotencyKey,
        machineId: typeof body.machineId === 'string' && body.machineId.trim() ? body.machineId.trim() : undefined,
        shiftId: typeof body.shiftId === 'string' && body.shiftId.trim() ? body.shiftId.trim() : undefined,
        downtimeMinutesOverride:
          body.downtimeMinutesOverride != null && body.downtimeMinutesOverride !== ''
            ? Number(body.downtimeMinutesOverride)
            : undefined,
        operatorUserId: typeof body.operatorUserId === 'string' && body.operatorUserId.trim() ? body.operatorUserId.trim() : undefined,
        operatorName: typeof body.operatorName === 'string' ? body.operatorName : undefined,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        expectedVersion: body.expectedVersion != null ? Number(body.expectedVersion) : undefined,
      });
      return res.json({
        success: true,
        source: 'postgresql',
        duplicate: result.duplicate,
        message: result.duplicate ? 'درخواست تکراری ادامه عملیات.' : 'اجرای عملیات از سر گرفته شد.',
        data: result.operation,
        executionState: result.executionState,
        loggedDowntimeMinutes: (result as any).loggedDowntimeMinutes ?? 0,
      });
    }

    const result = resumeFallbackOperation({ ...body, operationId }, machinesStore);
    if (!result.duplicate) await persistProductionWipState();
    return res.json({
      success: true,
      source: 'memory-fallback',
      duplicate: result.duplicate,
      message: result.duplicate ? 'درخواست تکراری ادامه عملیات.' : 'اجرای عملیات از سر گرفته شد.',
      data: result.operation,
      executionState: result.executionState,
      loggedDowntimeMinutes: result.loggedDowntimeMinutes ?? 0,
    });
  } catch (error: any) {
    const status = error instanceof WipServiceError ? error.statusCode : Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      conflict: error instanceof WipServiceError ? error.conflict : status === 409,
      error: error instanceof Error ? error.message : 'خطا در ازسرگیری عملیات کارگاه',
    });
  }
});

apiRouter.post('/shop-floor/operations/:operationId/complete', async (req: Request, res: Response) => {
  try {
    const operationId = req.params.operationId;
    const body = req.body || {};
    if (isDatabaseUrlConfigured()) {
      const result = await completeShopFloorOperation({
        operationId,
        idempotencyKey: body.idempotencyKey,
        operatorUserId: typeof body.operatorUserId === 'string' && body.operatorUserId.trim() ? body.operatorUserId.trim() : undefined,
        operatorName: typeof body.operatorName === 'string' ? body.operatorName : undefined,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        expectedVersion: body.expectedVersion != null ? Number(body.expectedVersion) : undefined,
      });
      return res.json({
        success: true,
        source: 'postgresql',
        duplicate: result.duplicate,
        message: result.duplicate ? 'درخواست تکراری تکمیل عملیات.' : 'عملیات تولید تکمیل و بسته شد.',
        data: result.operation,
        executionState: result.executionState,
      });
    }

    const result = completeFallbackOperation({ ...body, operationId });
    if (!result.duplicate) await persistProductionWipState();
    return res.json({
      success: true,
      source: 'memory-fallback',
      duplicate: result.duplicate,
      message: result.duplicate ? 'درخواست تکراری تکمیل عملیات.' : 'عملیات تولید تکمیل شد.',
      data: result.operation,
      executionState: result.executionState,
    });
  } catch (error: any) {
    const status = error instanceof WipServiceError ? error.statusCode : Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      conflict: error instanceof WipServiceError ? error.conflict : status === 409,
      error: error instanceof Error ? error.message : 'خطا در تکمیل عملیات کارگاه',
    });
  }
});

apiRouter.post('/shop-floor/operations/:operationId/report', async (req: Request, res: Response) => {
  try {
    const operationId = req.params.operationId;
    const body = req.body || {};
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    const shiftId = typeof body.shiftId === 'string' ? body.shiftId.trim() : '';
    if (idempotencyKey.length < 8 || idempotencyKey.length > 160) {
      return res.status(400).json({ success: false, error: 'کلید یکتای ثبت (idempotencyKey) با طول ۸ تا ۱۶۰ کاراکتر الزامی است.' });
    }
    if (!shiftId) {
      return res.status(400).json({ success: false, error: 'شناسه شیفت (shiftId) الزامی است.' });
    }

    if (!isDatabaseUrlConfigured()) {
      const resolvedMo =
        (typeof body.moId === 'string' && body.moId.trim()) ||
        manufacturingOrdersStore.find(m => m.operations?.some(o => o.id === operationId))?.id ||
        '';
      const resp = await postFallbackWipOperationProduction(
        { ...body, operationId, moId: resolvedMo, autoCompleteOperation: body.autoCompleteOperation === true },
        partsStore,
        physicalCoilsStore,
        inventoryDocsStore,
        transactionsStore,
        reservationsStore,
        applyPostedDocumentSideEffects,
      );
      if (!resp.duplicate) {
        await persistProductionWipState();
        await persistInventoryAppState();
      }
      return res.status(resp.duplicate ? 200 : 201).json({ source: 'memory-fallback', ...resp });
    }

    const posted = await recordShopFloorProductionReport({
      operationId,
      moId: typeof body.moId === 'string' ? body.moId.trim() : undefined,
      idempotencyKey,
      machineId: typeof body.machineId === 'string' && body.machineId.trim() ? body.machineId.trim() : undefined,
      shiftId,
      createdByUserId: typeof body.createdByUserId === 'string' ? body.createdByUserId.trim() : undefined,
      operatorUserId: typeof body.operatorUserId === 'string' ? body.operatorUserId.trim() : undefined,
      operatorName: typeof body.operatorName === 'string' ? body.operatorName : undefined,
      goodQty: Number(body.goodQty) || 0,
      scrapQty: Number(body.scrapQty) || 0,
      reworkQty: Number(body.reworkQty) || 0,
      rejectedQty: Number(body.rejectedQty) || 0,
      scrapReason: typeof body.scrapReason === 'string' ? body.scrapReason : undefined,
      runTimeMinutes: body.runTimeMinutes != null && body.runTimeMinutes !== '' ? Number(body.runTimeMinutes) : undefined,
      downtimeMinutes: body.downtimeMinutes != null && body.downtimeMinutes !== '' ? Number(body.downtimeMinutes) : undefined,
      downtimeReason: typeof body.downtimeReason === 'string' ? body.downtimeReason : undefined,
      strokeCounterStart: body.strokeCounterStart != null && body.strokeCounterStart !== '' ? Number(body.strokeCounterStart) : undefined,
      strokeCounterEnd: body.strokeCounterEnd != null && body.strokeCounterEnd !== '' ? Number(body.strokeCounterEnd) : undefined,
      actualMaterialConsumedKg:
        body.actualMaterialConsumedKg != null && body.actualMaterialConsumedKg !== ''
          ? Number(body.actualMaterialConsumedKg)
          : undefined,
      allowOverproduction: Boolean(body.allowOverproduction),
      autoCompleteOperation: body.autoCompleteOperation === true,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      reportDate: typeof body.reportDate === 'string' ? body.reportDate : undefined,
      expectedVersion: body.expectedVersion != null ? Number(body.expectedVersion) : undefined,
    });

    return res.status(posted.duplicate ? 200 : 201).json({
      success: true,
      source: 'postgresql',
      duplicate: posted.duplicate === true,
      message: posted.duplicate
        ? 'این گزارش قبلاً ثبت شده است؛ ثبت تکراری انجام نشد.'
        : 'گزارش تولید کارگاه، مصرف مواد و گردش WIP به‌صورت اتمیک ثبت شدند.',
      data: posted.mo,
      report: posted.report,
      inventoryTransactionCount: posted.transactionCount ?? 0,
      inventoryPosted: true,
    });
  } catch (error: any) {
    if (error instanceof WipServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        conflict: error.conflict,
        error: error.message,
        inventoryPosted: false,
      });
    }
    const status = Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      conflict: status === 409,
      error: error instanceof Error ? error.message : 'خطا در ثبت گزارش تولید کارگاه',
      inventoryPosted: false,
    });
  }
});

apiRouter.post('/shop-floor/downtime', async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    if (isDatabaseUrlConfigured()) {
      const result = await recordShopFloorDowntime({
        machineId: typeof body.machineId === 'string' ? body.machineId.trim() : '',
        idempotencyKey: body.idempotencyKey,
        reason: typeof body.reason === 'string' ? body.reason : '',
        durationMinutes: Number(body.durationMinutes),
        shiftId: typeof body.shiftId === 'string' && body.shiftId.trim() ? body.shiftId.trim() : undefined,
        productionOperationId:
          typeof body.productionOperationId === 'string' && body.productionOperationId.trim()
            ? body.productionOperationId.trim()
            : undefined,
        operatorUserId: typeof body.operatorUserId === 'string' && body.operatorUserId.trim() ? body.operatorUserId.trim() : undefined,
        operatorName: typeof body.operatorName === 'string' ? body.operatorName : undefined,
        markMachineBreakdown: Boolean(body.markMachineBreakdown),
        notes: typeof body.notes === 'string' ? body.notes : undefined,
      });
      return res.status(result.duplicate ? 200 : 201).json({
        success: true,
        source: 'postgresql',
        duplicate: result.duplicate,
        message: result.duplicate ? 'درخواست تکراری ثبت توقف.' : 'توقف ماشین در کارگاه با موفقیت ثبت شد.',
        data: result.downtimeEvent,
      });
    }

    const result = recordFallbackDowntime(body, machinesStore);
    if (!result.duplicate) await persistProductionWipState();
    return res.status(result.duplicate ? 200 : 201).json({
      success: true,
      source: 'memory-fallback',
      duplicate: result.duplicate,
      message: result.duplicate ? 'درخواست تکراری ثبت توقف.' : 'توقف ماشین در کارگاه ثبت شد.',
      data: result.downtimeEvent,
    });
  } catch (error: any) {
    const status = error instanceof WipServiceError ? error.statusCode : Number(error?.statusCode || 500);
    return res.status(status).json({
      success: false,
      conflict: error instanceof WipServiceError ? error.conflict : status === 409,
      error: error instanceof Error ? error.message : 'خطا در ثبت توقف کارگاه',
    });
  }
});

/**
 * 18.10. Get Customer Orders
 */
function mapRelationalCustomerOrder(row: any): CustomerOrder {
  const lines = (row.orderLines || []).map((line: any) => {
    const orderedQuantity = Number(line.orderedQty);
    const deliveredQuantity = Number(line.deliveredQty);
    return {
      id: line.id,
      orderId: row.id,
      partId: line.partId,
      partCode: line.part?.partNumber || '',
      partName: line.part?.name || '',
      orderedQuantity,
      deliveredQuantity,
      remainingQuantity: Math.max(0, orderedQuantity - deliveredQuantity),
      dueDate: line.requestedDate.toISOString().slice(0, 10),
      unitPriceRials: line.unitPrice == null ? undefined : Number(line.unitPrice),
    };
  });
  const status: CustomerOrder['status'] = row.documentStatus === 'CANCELLED'
    ? 'CANCELLED'
    : row.documentStatus === 'CLOSED'
      ? 'FULFILLED'
      : lines.some((line: any) => line.deliveredQuantity > 0 && line.remainingQuantity > 0)
        ? 'PARTIALLY_FULFILLED'
        : 'OPEN';
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    customerName: row.customer?.name || '',
    contractNumber: row.customerContractNumber || '',
    orderDate: row.orderDate.toISOString().slice(0, 10),
    dueDate: row.requestedDeliveryDate.toISOString().slice(0, 10),
    priority: Math.min(3, Math.max(1, Number(row.priority) || 2)) as 1 | 2 | 3,
    status,
    lines,
    notes: row.notes || undefined,
    createdAt: row.createdAt.toISOString(),
  };
}

async function resolveRelationalOrderLines(tx: any, inputLines: any[], orderId?: string) {
  if (!Array.isArray(inputLines) || inputLines.length === 0) {
    throw new Error('سفارش باید حداقل یک ردیف قطعه داشته باشد.');
  }
  const result = [];
  for (let index = 0; index < inputLines.length; index++) {
    const line = inputLines[index];
    const orderedQty = Number(line.orderedQuantity ?? line.orderedQty);
    const deliveredQty = Number(line.deliveredQuantity ?? line.deliveredQty ?? 0);
    if (!Number.isFinite(orderedQty) || orderedQty <= 0 || !Number.isFinite(deliveredQty) || deliveredQty < 0 || deliveredQty > orderedQty) {
      throw new Error(`تعداد سفارش/تحویل در ردیف ${index + 1} معتبر نیست.`);
    }
    const partIdentifier = String(line.partId || line.partCode || '').trim();
    if (!partIdentifier) throw new Error(`قطعه ردیف ${index + 1} مشخص نشده است.`);
    const part = await tx.part.findFirst({
      where: { OR: [{ id: partIdentifier }, { partNumber: partIdentifier }], active: true },
      select: { id: true, partNumber: true },
    });
    if (!part) throw new Error(`قطعه «${partIdentifier}» در اطلاعات پایه فعال یافت نشد.`);
    result.push({
      partId: part.id,
      lineNumber: index + 1,
      orderedQty,
      deliveredQty,
      unitPrice: line.unitPriceRials == null ? undefined : Number(line.unitPriceRials),
      requestedDate: new Date(line.dueDate || line.requestedDate || new Date(Date.now() + 7 * 86400000).toISOString()),
      status: deliveredQty >= orderedQty ? 'COMPLETED' : deliveredQty > 0 ? 'PARTIALLY_FULFILLED' : 'PENDING',
    });
  }
  return result;
}

/**
 * 18.10. Get Customer Orders
 */
apiRouter.get('/planning/customer-orders', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const prisma = getPrismaClient();
      const rows = await prisma.customerOrder.findMany({
        include: { customer: true, orderLines: { include: { part: true }, orderBy: { lineNumber: 'asc' } } },
        orderBy: [{ orderDate: 'desc' }, { createdAt: 'desc' }],
      });
      if (rows.length > 0) {
        const data = rows.map(mapRelationalCustomerOrder);
        customerOrdersStore.splice(0, customerOrdersStore.length, ...data);
        return res.json({ success: true, count: data.length, data, source: 'postgresql' });
      }
    }
    return res.json({ success: true, count: customerOrdersStore.length, data: customerOrdersStore, source: isDatabaseUrlConfigured() ? 'postgresql-snapshot' : 'memory-fallback' });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت سفارشات مشتری',
    });
  }
});

/**
 * 18.11. Create Customer Order
 */
apiRouter.post('/planning/customer-orders', async (req: Request, res: Response) => {
  try {
    const payload = req.body || {};
    const rawOrderNumber = String(payload.orderNumber || '').trim();
    const orderNumber =
      rawOrderNumber ||
      `SO-1405-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 90)}`;
    const priority = Number(payload.priority ?? 2) as 1 | 2 | 3;
    if (![1, 2, 3].includes(priority)) return res.status(400).json({ success: false, error: 'اولویت سفارش باید ۱، ۲ یا ۳ باشد.' });

    if (isDatabaseUrlConfigured()) {
      try {
        const prisma = getPrismaClient();
        const created = await prisma.$transaction(async (tx: any) => {
          const rawCode = String(payload.customerCode || '').trim();
          const rawName = String(payload.customerName || '').trim();
          const customerIdentifier = rawCode || rawName || 'CUST-SAPCO';
          let customer = await tx.customer.findFirst({
            where: {
              OR: [
                { id: customerIdentifier },
                { code: customerIdentifier },
                { name: customerIdentifier },
                ...(rawName ? [{ name: rawName }] : []),
              ],
              active: true,
            },
          });
          if (!customer && !rawCode) {
            if (rawName.includes('ساپکو') || customerIdentifier.includes('SAPCO')) {
              customer = await tx.customer.findFirst({
                where: {
                  OR: [{ code: 'CUST-SAPCO' }, { name: { contains: 'ساپکو' } }],
                  active: true,
                },
              });
            }
            if (!customer && payload.contractNumber) {
              const contractRow = await tx.materialContract.findUnique({
                where: { contractNumber: String(payload.contractNumber).trim() },
                include: { supplierCustomer: true },
              });
              if (contractRow?.supplierCustomer?.active) {
                customer = contractRow.supplierCustomer;
              }
            }
            if (!customer && rawName) {
              customer = await tx.customer.findFirst({
                where: { name: { contains: rawName }, active: true },
              });
            }
            if (!customer && rawName) {
              const storeMatch = customersStore.find(
                c => c.name === rawName || c.code === rawName || c.id === rawName
              );
              const fallbackCode = storeMatch?.code || `CUST-${Date.now().toString().slice(-6)}`;
              customer = await tx.customer.upsert({
                where: { code: fallbackCode },
                create: {
                  id: storeMatch?.id || fallbackCode,
                  code: fallbackCode,
                  name: storeMatch?.name || rawName,
                  active: true,
                },
                update: {},
              });
            }
          }
          if (!customer) throw new Error(`مشتری «${customerIdentifier}» در اطلاعات پایه فعال یافت نشد.`);
          const orderLines = await resolveRelationalOrderLines(tx, payload.lines, undefined);
          return tx.customerOrder.create({
            data: {
              orderNumber,
              customerId: customer.id,
              orderDate: new Date(payload.orderDate || new Date().toISOString()),
              requestedDeliveryDate: new Date(payload.dueDate || new Date(Date.now() + 7 * 86400000).toISOString()),
              customerContractNumber: payload.contractNumber || null,
              priority,
              documentStatus: payload.status === 'CANCELLED' ? 'CANCELLED' : 'CONFIRMED',
              notes: payload.notes || null,
              orderLines: { create: orderLines },
            },
            include: { customer: true, orderLines: { include: { part: true }, orderBy: { lineNumber: 'asc' } } },
          });
        }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 });
        const data = mapRelationalCustomerOrder(created);
        customerOrdersStore.unshift(data);
        planSuggestionsStore.length = 0;
        planSuggestionsStore.push(...generateProductionPlanSuggestions());
        await persistInventoryAppState();
        return res.status(201).json({ success: true, message: 'سفارش مشتری در PostgreSQL ثبت شد.', data, source: 'postgresql' });
      } catch (_dbOrderErr: any) {
        const msg = _dbOrderErr instanceof Error ? _dbOrderErr.message : '';
        if (msg !== 'HYBRID_DISK_MODE_ACTIVE' && !/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout|connect/i.test(msg)) {
          throw _dbOrderErr;
        }
        // Fall through to snapshot store persistence only when DB is unreachable / offline disk mode
      }
    }

    if (customerOrdersStore.some(o => o.orderNumber === orderNumber)) {
      return res.status(409).json({ success: false, error: 'شماره سفارش مشتری قبلاً ثبت شده است.' });
    }

    if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
      return res.status(400).json({ success: false, error: 'حداقل یک ردیف قطعه برای ثبت سفارش مشتری الزامی است.' });
    }

    const orderId = `ORD-2026-${String(customerOrdersStore.length + 1).padStart(3, '0')}`;
    const defaultDueDate = String(payload.dueDate || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
    const normalizedLines = [];
    for (let index = 0; index < payload.lines.length; index++) {
      const line = payload.lines[index] || {};
      const orderedQuantity = Number(line.orderedQuantity ?? line.orderedQty);
      const deliveredQuantity = Number(line.deliveredQuantity ?? line.deliveredQty ?? 0);
      if (
        !Number.isFinite(orderedQuantity) ||
        orderedQuantity <= 0 ||
        !Number.isFinite(deliveredQuantity) ||
        deliveredQuantity < 0 ||
        deliveredQuantity > orderedQuantity
      ) {
        return res.status(400).json({
          success: false,
          error: `تعداد سفارش/تحویل در ردیف ${index + 1} معتبر نیست.`,
        });
      }
      const partIdentifier = String(line.partId || line.partCode || '').trim();
      if (!partIdentifier) {
        return res.status(400).json({
          success: false,
          error: `قطعه ردیف ${index + 1} مشخص نشده است.`,
        });
      }
      const part = partsStore.find(p => p.id === partIdentifier || p.code === partIdentifier);
      if (!part) {
        return res.status(400).json({
          success: false,
          error: `قطعه «${partIdentifier}» در اطلاعات پایه فعال یافت نشد.`,
        });
      }
      normalizedLines.push({
        id: `ORDL-${orderId}-${index + 1}`,
        orderId,
        partId: part.id,
        partCode: part.code,
        partName: part.name,
        orderedQuantity,
        deliveredQuantity,
        remainingQuantity: orderedQuantity - deliveredQuantity,
        dueDate: String(line.dueDate || line.requestedDate || defaultDueDate).slice(0, 10),
        unitPriceRials: line.unitPriceRials == null ? undefined : Number(line.unitPriceRials),
      });
    }

    const newOrder: CustomerOrder = {
      id: orderId,
      orderNumber,
      customerName: payload.customerName || 'ساپکو',
      contractNumber: payload.contractNumber || '',
      orderDate: payload.orderDate || new Date().toISOString().slice(0, 10),
      dueDate: defaultDueDate,
      priority,
      status: payload.status || 'OPEN',
      lines: normalizedLines,
      notes: payload.notes,
      createdAt: new Date().toISOString(),
    };
    customerOrdersStore.unshift(newOrder);
    planSuggestionsStore.length = 0;
    planSuggestionsStore.push(...generateProductionPlanSuggestions());
    await persistInventoryAppState();
    res.status(201).json({ success: true, message: 'سفارش مشتری ثبت شد.', data: newOrder, source: isDatabaseUrlConfigured() ? 'postgresql-snapshot' : 'memory-fallback' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'خطا در ثبت سفارش مشتری';
    const statusCode = (error as any)?.code === 'P2002' ? 409 : (message.includes('یافت نشد') || message.includes('معتبر نیست') || message.includes('الزامی') ? 400 : 500);
    res.status(statusCode).json({ success: false, error: statusCode === 409 ? 'شماره سفارش مشتری قبلاً ثبت شده است.' : message });
  }
});

/**
 * 18.12. Update Customer Order (Edit Order, Status & Track Quantity Revisions)
 */
apiRouter.put('/planning/customer-orders/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const payload = req.body || {};
    if (isDatabaseUrlConfigured()) {
      try {
        const prisma = getPrismaClient();
        const updated = await prisma.$transaction(async (tx: any) => {
          const current = await tx.customerOrder.findFirst({
            where: { OR: [{ id }, { orderNumber: id }] },
            include: { customer: true, orderLines: { include: { part: true }, orderBy: { lineNumber: 'asc' } } },
          });
          if (!current) return null;
          const data: any = {};
          if (payload.orderNumber !== undefined) data.orderNumber = String(payload.orderNumber).trim();
          if (payload.orderDate !== undefined) data.orderDate = new Date(payload.orderDate);
          if (payload.dueDate !== undefined) data.requestedDeliveryDate = new Date(payload.dueDate);
          if (payload.contractNumber !== undefined) data.customerContractNumber = payload.contractNumber || null;
          if (payload.priority !== undefined) {
            const priority = Number(payload.priority);
            if (![1, 2, 3].includes(priority)) throw new Error('اولویت سفارش باید ۱، ۲ یا ۳ باشد.');
            data.priority = priority;
          }
          if (payload.notes !== undefined) data.notes = payload.notes || null;
          if (payload.status !== undefined) {
            data.documentStatus = payload.status === 'CANCELLED' ? 'CANCELLED' : payload.status === 'FULFILLED' ? 'CLOSED' : 'CONFIRMED';
          }
          if (Array.isArray(payload.lines)) {
            const resolved = await resolveRelationalOrderLines(tx, payload.lines, current.id);
            await tx.customerOrderLine.deleteMany({ where: { orderId: current.id } });
            data.orderLines = { create: resolved };
          }
          return tx.customerOrder.update({
            where: { id: current.id },
            data,
            include: { customer: true, orderLines: { include: { part: true }, orderBy: { lineNumber: 'asc' } } },
          });
        }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 });
        if (updated) {
          const data = mapRelationalCustomerOrder(updated);
          const idx = customerOrdersStore.findIndex(order => order.id === data.id);
          if (idx >= 0) customerOrdersStore[idx] = data;
          else customerOrdersStore.unshift(data);
          planSuggestionsStore.length = 0;
          planSuggestionsStore.push(...generateProductionPlanSuggestions());
          await persistInventoryAppState();
          return res.json({ success: true, message: `سفارش شماره «${data.orderNumber}» در PostgreSQL به‌روزرسانی شد.`, data, source: 'postgresql' });
        }
      } catch (_dbUpdateErr: any) {
        const msg = _dbUpdateErr instanceof Error ? _dbUpdateErr.message : '';
        if (msg !== 'HYBRID_DISK_MODE_ACTIVE' && !/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout|connect/i.test(msg)) {
          throw _dbUpdateErr;
        }
      }
    }

    const idx = customerOrdersStore.findIndex(o => o.id === id || o.orderNumber === id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'سفارش فروش مورد نظر یافت نشد.' });
    const current = customerOrdersStore[idx];
    if (payload.priority !== undefined && ![1, 2, 3].includes(Number(payload.priority))) {
      return res.status(400).json({ success: false, error: 'اولویت سفارش باید ۱، ۲ یا ۳ باشد.' });
    }
    let updatedLines = current.lines;
    if (Array.isArray(payload.lines)) {
      if (payload.lines.length === 0) {
        return res.status(400).json({ success: false, error: 'حداقل یک ردیف قطعه برای سفارش مشتری الزامی است.' });
      }
      updatedLines = [];
      for (let i = 0; i < payload.lines.length; i++) {
        const line = payload.lines[i] || {};
        const orderedQuantity = Number(line.orderedQuantity ?? line.orderedQty);
        const deliveredQuantity = Number(line.deliveredQuantity ?? line.deliveredQty ?? 0);
        if (
          !Number.isFinite(orderedQuantity) ||
          orderedQuantity <= 0 ||
          !Number.isFinite(deliveredQuantity) ||
          deliveredQuantity < 0 ||
          deliveredQuantity > orderedQuantity
        ) {
          return res.status(400).json({ success: false, error: `تعداد سفارش/تحویل در ردیف ${i + 1} معتبر نیست.` });
        }
        const partIdentifier = String(line.partId || line.partCode || '').trim();
        const part = partsStore.find(p => p.id === partIdentifier || p.code === partIdentifier);
        if (!part) {
          return res.status(400).json({ success: false, error: `قطعه «${partIdentifier || '-'}» در اطلاعات پایه فعال یافت نشد.` });
        }
        updatedLines.push({
          id: line.id || `ORDL-${current.id}-${i + 1}`,
          orderId: current.id,
          partId: part.id,
          partCode: part.code,
          partName: part.name,
          orderedQuantity,
          deliveredQuantity,
          remainingQuantity: orderedQuantity - deliveredQuantity,
          dueDate: String(line.dueDate || line.requestedDate || payload.dueDate || current.dueDate).slice(0, 10),
          unitPriceRials: line.unitPriceRials == null ? undefined : Number(line.unitPriceRials),
        });
      }
    }
    const updatedOrder: CustomerOrder = { ...current, ...payload, id: current.id, lines: updatedLines };
    customerOrdersStore[idx] = updatedOrder;
    planSuggestionsStore.length = 0;
    planSuggestionsStore.push(...generateProductionPlanSuggestions());
    await persistInventoryAppState();
    res.json({ success: true, message: `سفارش شماره «${updatedOrder.orderNumber}» به‌روزرسانی شد.`, data: updatedOrder, source: isDatabaseUrlConfigured() ? 'postgresql-snapshot' : 'memory-fallback' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'خطا در ویرایش سفارش مشتری';
    const statusCode = (error as any)?.code === 'P2002' ? 409 : (message.includes('یافت نشد') || message.includes('معتبر نیست') ? 400 : 500);
    res.status(statusCode).json({ success: false, error: statusCode === 409 ? 'شماره سفارش مشتری قبلاً ثبت شده است.' : message });
  }
});

/**
 * 18.13. SAP S/4HANA Immutable Reversal / Cancellation for Customer Order (No hard DELETE allowed)
 */
apiRouter.post('/planning/customer-orders/:id/reverse', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'ابطال سند سفارش مشتری')) {
      return;
    }
    const { id } = req.params;
    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      return res.status(400).json({ success: false, error: 'ذکر دلیل ممیزی برای ابطال سفارش مشتری الزامی است.' });
    }

    const idx = customerOrdersStore.findIndex(o => o.id === id || o.orderNumber === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'سفارش فروش مورد نظر یافت نشد.' });
    }

    const target = customerOrdersStore[idx];
    if (target.status === 'CANCELLED') {
      return res.status(409).json({ success: false, error: `سفارش «${target.orderNumber}» قبلاً ابطال شده است.` });
    }
    const hasDelivered = (target.lines || []).some(l => Number(l.deliveredQuantity || 0) > 0);
    if (hasDelivered) {
      return res.status(409).json({
        success: false,
        error: `سفارش «${target.orderNumber}» دارای حواله خروج ۶۰۱ و تحویل ثبت‌شده است؛ ابتدا اسناد خروج انبار را ابطال (۶۰۲) کنید.`,
      });
    }

    const previousStatus = target.status;
    target.status = 'CANCELLED';
    target.notes = `${target.notes ? target.notes + ' | ' : ''}[سند ابطال‌شده]: ${reason}`;

    auditLogsStore.unshift({
      id: `AUD-SO-REV-${Date.now()}`,
      action: 'CUSTOMER_ORDER_CANCEL',
      entityName: 'CustomerOrder',
      entityId: target.orderNumber,
      user: {
        uid: req.body?.user?.uid || 'USR-ADMIN',
        displayName: req.body?.user?.displayName || 'برنامه‌ریز ارشد / مدیر فروش',
      },
      details: `ابطال غیرتخریبی سفارش مشتری ${target.orderNumber} (وضعیت قبلی: ${previousStatus}). علت: ${reason}`,
      timestamp: new Date().toISOString(),
    });

    planSuggestionsStore.length = 0;
    planSuggestionsStore.push(...generateProductionPlanSuggestions());
    await persistInventoryAppState();

    return res.json({
      success: true,
      message: `سفارش «${target.orderNumber}» با ثبت در تاریخچه ممیزی ابطال شد و نیازمندی MRP بازمحاسبه گردید.`,
      data: target,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ابطال سفارش مشتری',
    });
  }
});

apiRouter.delete('/planning/customer-orders/:id', async (req: Request, res: Response) => {
  return res.status(405).json({
    success: false,
    error: 'حذف مستقیم سفارش مشتری در معماری تراکنشی SAP S/4HANA ممنوع است؛ لطفاً از عملیات «ابطال سند (Reversal)» با ذکر علت ممیزی استفاده نمایید.',
  });
});

// =========================================================================
// 19. MANAGEMENT REPORTING & CONTROL MODULE ENDPOINTS
// =========================================================================

function extractReportFilters(req: Request): ReportFilterParams {
  return {
    startDate: req.query.startDate as string | undefined,
    endDate: req.query.endDate as string | undefined,
    partId: req.query.partId as string | undefined,
    customerId: req.query.customerId as string | undefined,
    customerName: req.query.customerName as string | undefined,
    machineId: req.query.machineId as string | undefined,
    processType: req.query.processType as any,
    status: req.query.status as string | undefined,
  };
}

// 19.0 Dashboard Summary — PostgreSQL is the sole source of truth.
apiRouter.get('/reports/dashboard-summary', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const summary = getFallbackDashboardSummary(filters, {
        parts: partsStore,
        machines: machinesStore,
        inventoryDocs: inventoryDocsStore,
        reservations: reservationsStore,
        routings: routingsStore,
        qcHolds: serverQcHoldStore,
      });
      return res.json({
        success: true,
        source: 'IN_MEMORY_RELATIONAL_PARITY',
        meta: {
          generatedAt: new Date().toISOString(),
          appliedFilters: filters,
        },
        data: summary,
      });
    }

    const filters = extractReportFilters(req);
    const prisma = getPrismaClient();
    const relationalMoCount = await prisma.manufacturingOrder.count().catch(() => 0);
    if (relationalMoCount === 0) {
      const summary = getFallbackDashboardSummary(filters, {
        parts: partsStore,
        machines: machinesStore,
        inventoryDocs: inventoryDocsStore,
        reservations: reservationsStore,
        routings: routingsStore,
        qcHolds: serverQcHoldStore,
      });
      return res.json({
        success: true,
        source: 'POSTGRESQL_SNAPSHOT_PARITY',
        meta: {
          generatedAt: new Date().toISOString(),
          appliedFilters: filters,
        },
        data: summary,
      });
    }
    const now = new Date();
    const dateWhere = filters.startDate || filters.endDate
      ? {
          gte: filters.startDate ? new Date(filters.startDate) : undefined,
          lte: filters.endDate ? new Date(filters.endDate + 'T23:59:59.999Z') : undefined,
        }
      : undefined;

    const [
      customerOrders,
      planLines,
      activeManufacturingOrders,
      finalOperationsByOrder,
      productionTotals,
      scrapWeight,
      finishedGoodsBalances,
      rawMaterialBalances,
      wipRows,
    ] = await Promise.all([
      prisma.customerOrder.findMany({
        where: {
          documentStatus: { not: 'CANCELLED' },
          ...(filters.customerId ? { customerId: filters.customerId } : {}),
          ...(filters.customerName ? { customer: { is: { name: { contains: filters.customerName, mode: 'insensitive' } } } } : {}),
        },
        select: {
          id: true,
          orderLines: {
            where: {
              ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
              ...(dateWhere ? { requestedDate: dateWhere } : {}),
            },
            select: { orderedQty: true, deliveredQty: true, requestedDate: true },
          },
        },
      }),
      prisma.productionPlanLine.findMany({
        where: {
          plan: { is: { status: { not: 'CANCELLED' } } },
          ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
          ...(dateWhere ? { plannedEndDate: dateWhere } : {}),
        },
        select: { plannedQty: true },
      }),
      prisma.manufacturingOrder.findMany({
        where: {
          status: { in: ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'SUSPENDED'] },
          ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
          ...(dateWhere ? { scheduledEndDate: dateWhere } : {}),
        },
        select: {
          id: true,
          targetQty: true,
          completedQty: true,
          scheduledEndDate: true,
          part: { select: { materialId: true, weightGrossKg: true } },
        },
      }),
      prisma.manufacturingOrder.findMany({
        where: {
          status: { not: 'CANCELLED' },
          ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
        },
        select: {
          operations: {
            orderBy: { stepNumber: 'desc' },
            take: 1,
            select: { id: true },
          },
        },
      }),
      prisma.productionReport.aggregate({
        where: {
          postingStatus: 'POSTED',
          documentStatus: 'CONFIRMED',
          ...(dateWhere ? { reportDate: dateWhere } : {}),
          ...(filters.partId ? { manufacturingOrder: { is: { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } } } : {}),
        },
        _sum: { scrapQuantity: true },
      }),
      prisma.productionScrap.aggregate({
        where: {
          productionReport: {
            is: {
              postingStatus: 'POSTED',
              documentStatus: 'CONFIRMED',
              ...(dateWhere ? { reportDate: dateWhere } : {}),
            },
          },
          ...(filters.partId ? { productionOperation: { is: { manufacturingOrder: { is: { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } } } } } : {}),
        },
        _sum: { weightKg: true },
      }),
      prisma.stockBalance.findMany({
        where: {
          qualityStatus: 'AVAILABLE',
          part: { is: { category: 'FINISHED_GOOD' } },
          ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
        },
        select: { quantityAvailable: true, part: { select: { unit: { select: { code: true } } } } },
      }),
      prisma.stockBalance.findMany({
        where: {
          qualityStatus: 'AVAILABLE',
          part: { is: { category: 'RAW_MATERIAL' } },
        },
        select: { weightKgAvailable: true, part: { select: { materialId: true } } },
      }),
      getDatabaseWipReportRows(filters),
    ]);

    const activeOrders = customerOrders.filter((order: any) =>
      order.orderLines.some((line: any) => Number(line.orderedQty) > Number(line.deliveredQty))
    );
    const totalGrossDemandPieces = customerOrders.reduce((sum: number, order: any) =>
      sum + order.orderLines.reduce((lineSum: number, line: any) =>
        lineSum + Math.max(0, Number(line.orderedQty) - Number(line.deliveredQty)), 0), 0
    );
    const finalOperationIds = finalOperationsByOrder
      .map((order: any) => order.operations[0]?.id)
      .filter((id: string | undefined): id is string => Boolean(id));
    const finalOperationProduction = finalOperationIds.length
      ? await prisma.productionReport.aggregate({
          where: {
            productionOperationId: { in: finalOperationIds },
            postingStatus: 'POSTED',
            documentStatus: 'CONFIRMED',
            ...(dateWhere ? { reportDate: dateWhere } : {}),
          },
          _sum: { goodQuantity: true },
        })
      : { _sum: { goodQuantity: null } };
    const unifiedPlanReport = await getUnifiedPlanVsActualReportDb(filters).catch(() => null);
    const totalPlannedProductionPieces = Math.max(
      planLines.reduce((sum: number, line: any) => sum + Number(line.plannedQty), 0),
      Number(unifiedPlanReport?.summary?.totalPlannedQuantity || 0),
    );
    // Count only the last operation of each MO to avoid counting the same parts at every routing stage.
    const totalActualProducedPieces = Math.max(
      Number(finalOperationProduction._sum.goodQuantity || 0),
      Number(unifiedPlanReport?.summary?.totalActualProducedQuantity || 0),
    );
    const totalScrapPieces = Math.max(
      Number(productionTotals._sum.scrapQuantity || 0),
      Number(unifiedPlanReport?.summary?.totalActualScrapQuantity || 0),
    );
    const totalScrapWeightKg = Number(scrapWeight._sum.weightKg || 0);

    const demandByMaterial = new Map<string, number>();
    for (const order of activeManufacturingOrders as any[]) {
      const materialId = order.part.materialId;
      const remaining = Math.max(0, Number(order.targetQty) - Number(order.completedQty));
      const requiredKg = remaining * Number(order.part.weightGrossKg || 0);
      if (materialId && requiredKg > 0) demandByMaterial.set(materialId, (demandByMaterial.get(materialId) || 0) + requiredKg);
    }
    const availableByMaterial = new Map<string, number>();
    for (const balance of rawMaterialBalances as any[]) {
      const materialId = balance.part.materialId;
      if (materialId) availableByMaterial.set(materialId, (availableByMaterial.get(materialId) || 0) + Number(balance.weightKgAvailable));
    }
    let totalMaterialShortageKg = 0;
    for (const [materialId, requiredKg] of demandByMaterial) {
      totalMaterialShortageKg += Math.max(0, requiredKg - (availableByMaterial.get(materialId) || 0));
    }

    const totalWipQuantityPieces = wipRows.reduce((sum: number, row: any) => sum + row.totalActiveWipQty, 0);
    const stagnantWipItemsCount = wipRows.filter((row: any) =>
      row.totalActiveWipQty > 0 && now.getTime() - new Date(row.lastActivityAt).getTime() >= 72 * 60 * 60 * 1000
    ).length;
    const totalFinishedGoodsStockPieces = finishedGoodsBalances.reduce((sum: number, balance: any) =>
      sum + (balance.part.unit.code === 'PCS' ? Number(balance.quantityAvailable) : 0), 0);

    const delayedOrderIds = new Set<string>();
    for (const order of customerOrders as any[]) {
      if (order.orderLines.some((line: any) =>
        Number(line.orderedQty) > Number(line.deliveredQty) &&
        line.requestedDate.getTime() < now.getTime()
      )) delayedOrderIds.add(order.id);
    }
    const delayedManufacturingOrdersCount = activeManufacturingOrders.filter((order: any) =>
      Number(order.targetQty) > Number(order.completedQty) && order.scheduledEndDate.getTime() < now.getTime()
    ).length;

    const summary = {
      activeCustomerOrdersCount: activeOrders.length,
      totalGrossDemandPieces,
      totalPlannedProductionPieces,
      totalActualProducedPieces,
      overallPlanAchievementRatePercent: totalPlannedProductionPieces > 0
        ? Math.round((totalActualProducedPieces / totalPlannedProductionPieces) * 1000) / 10
        : 0,
      totalDelayedOrdersCount: delayedOrderIds.size + delayedManufacturingOrdersCount,
      totalMaterialShortageKg: Math.round(totalMaterialShortageKg * 1000) / 1000,
      totalWipQuantityPieces,
      totalFinishedGoodsStockPieces,
      totalScrapPieces,
      totalScrapWeightKg,
      // No utilization percentage is asserted until a real working-time calendar is available.
      averageMachineUtilizationPercent: 0,
      reliableMachinesCount: 0,
      activeManufacturingOrdersCount: activeManufacturingOrders.length,
      stagnantWipItemsCount,
      lastUpdatedTimestamp: now.toISOString(),
    };

    res.json({
      success: true,
      source: 'POSTGRESQL_CUSTOMER_ORDERS_PRODUCTION_PLANS_MANUFACTURING_ORDERS_REPORTS_STOCK_BALANCES_AND_WIP_TRANSFERS',
      meta: {
        generatedAt: now.toISOString(),
        appliedFilters: filters,
        notes: [
          'تولید واقعی و ضایعات فقط از گزارش‌های تولید قطعی و ثبت‌شده محاسبه می‌شود.',
          'کمبود مواد بر اساس وزن ناخالص سفارش‌های ساخت باز و موجودی آزاد مواد هم‌گرید برآورد می‌شود.',
          'درصد بهره‌برداری ماشین‌آلات تا زمان ثبت تقویم واقعی ظرفیت، صفر و تعداد ماشین قابل اتکا صفر گزارش می‌شود.',
        ],
      },
      data: summary,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در بارگذاری خلاصه مدیریتی' });
  }
});

// 19.0.1 Persist real calendar date & shift on a ProductionOperation (replaces weekday-only scheduling)
apiRouter.patch('/wip/operations/:operationId/schedule', async (req: Request, res: Response) => {
  try {
    const operationId = String(req.params.operationId || '').trim();
    if (!operationId) {
      return res.status(400).json({ success: false, error: 'شناسه عملیات الزامی است.' });
    }
    const updated = await updateOperationScheduleDb(operationId, {
      startDate: typeof req.body?.startDate === 'string' ? req.body.startDate : undefined,
      endDate: typeof req.body?.endDate === 'string' ? req.body.endDate : undefined,
      shiftName: typeof req.body?.shiftName === 'string' ? req.body.shiftName : undefined,
      notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
    });
    return res.json({
      success: true,
      message: 'تاریخ اجرای عملیات با موفقیت در پایگاه داده ثبت و در تمام بخش‌ها همگام‌سازی شد.',
      data: updated,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در به‌روزرسانی تاریخ اجرای عملیات',
    });
  }
});

// 19.0.2 Unified MPS (Monthly / Weekly / Daily) + MRP + Carryover + Standalone MO Sync API
apiRouter.get('/planning/mps-schedule', async (req: Request, res: Response) => {
  try {
    const rawHorizon = String(req.query.horizon || 'ALL').toUpperCase();
    const horizon: MpsHorizon | 'ALL' =
      rawHorizon === 'DAILY' || rawHorizon === 'WEEKLY' || rawHorizon === 'MONTHLY' ? rawHorizon : 'ALL';
    const date = typeof req.query.date === 'string' && req.query.date.trim() ? req.query.date.trim() : undefined;
    const data = await getUnifiedMpsScheduleDb({ horizon, date });
    return res.json({ success: true, data });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت برنامه جامع تولید (MPS)',
    });
  }
});

// 19.0.3 Create Persisted MPS Plan (Monthly / Weekly / Daily)
apiRouter.post('/planning/mps-plans', async (req: Request, res: Response) => {
  try {
    const rawHorizon = String(req.body?.horizon || 'WEEKLY').toUpperCase();
    const horizon: MpsHorizon =
      rawHorizon === 'DAILY' || rawHorizon === 'WEEKLY' || rawHorizon === 'MONTHLY' ? rawHorizon : 'WEEKLY';
    const result = await createMpsPlanDb({
      title: String(req.body?.title || ''),
      horizon,
      startDate: String(req.body?.startDate || new Date().toISOString().slice(0, 10)),
      endDate: String(req.body?.endDate || req.body?.startDate || new Date().toISOString().slice(0, 10)),
      notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      autoApprove: req.body?.autoApprove !== false,
      autoIssueMo: Boolean(req.body?.autoIssueMo),
      createdBy: typeof req.body?.createdBy === 'string' ? req.body.createdBy : undefined,
      lines: Array.isArray(req.body?.lines) ? req.body.lines : [],
    });
    return res.status(201).json({
      success: true,
      message: `برنامه تولید ${result.plan.planNumber} با موفقیت ثبت شد${result.issuedMos.length > 0 ? ` و ${result.issuedMos.length} دستور کار صادر گردید` : ''}.`,
      data: result,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت برنامه تولید (MPS)',
    });
  }
});

// 19.0.4 Issue a Linked Manufacturing Order Directly from an MPS Plan Line
apiRouter.post('/planning/mps-plans/:planLineId/issue-mo', async (req: Request, res: Response) => {
  try {
    const planLineId = String(req.params.planLineId || '').trim();
    const mo = await issueMoFromMpsLineDb(planLineId, {
      quantity: req.body?.quantity != null ? Number(req.body.quantity) : undefined,
      startDate: typeof req.body?.startDate === 'string' ? req.body.startDate : undefined,
      dueDate: typeof req.body?.dueDate === 'string' ? req.body.dueDate : undefined,
      createdBy: typeof req.body?.createdBy === 'string' ? req.body.createdBy : undefined,
      notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
    });
    return res.status(201).json({
      success: true,
      message: `دستور کار ${mo.moNumber} با اتصال مستقیم به برنامه MPS صادر شد.`,
      data: mo,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در صدور دستور کار از برنامه MPS',
    });
  }
});

// 19.1 Plan vs Actual (Unified MPS Plans + Standalone MOs vs Actual Shop-Floor Output)
apiRouter.get('/reports/plan-vs-actual', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackPlanVsActual(filters);
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const planSource = typeof req.query.planSource === 'string' ? req.query.planSource.toUpperCase() : 'ALL';
    const horizon = typeof req.query.horizon === 'string' ? req.query.horizon.toUpperCase() : 'ALL';
    const report = await getUnifiedPlanVsActualReportDb({ ...filters, planSource, horizon });
    return res.json({
      success: true,
      ...report,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش برنامه در برابر واقعی' });
  }
});

// 19.2 Customer Order Fulfillment
apiRouter.get('/reports/customer-order-fulfillment', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getCustomerOrderFulfillmentReport(filters);
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const prisma = getPrismaClient();
    const relationalOrderCount = await prisma.customerOrder.count().catch(() => 0);
    if (relationalOrderCount === 0) {
      const report = getCustomerOrderFulfillmentReport(filters);
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    const orders = await prisma.customerOrder.findMany({
      where: {
        ...(filters.customerId ? { customerId: filters.customerId } : {}),
        ...(filters.customerName ? { customer: { is: { name: { contains: filters.customerName, mode: 'insensitive' } } } } : {}),
        ...(filters.status === 'CANCELLED' ? { documentStatus: 'CANCELLED' } : {}),
      },
      include: {
        customer: { select: { name: true } },
        orderLines: {
          where: filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : undefined,
          include: { part: { select: { id: true, partNumber: true, name: true } } },
          orderBy: { lineNumber: 'asc' },
        },
      },
      orderBy: [{ requestedDeliveryDate: 'asc' }, { orderNumber: 'asc' }],
    });
    const references = orders.flatMap((order: any) => [order.orderNumber, order.id]);
    const deliveryDocuments = references.length
      ? await prisma.inventoryDocument.findMany({
          where: {
            postingStatus: 'POSTED',
            referenceType: 'CUSTOMER_ORDER',
            referenceNumber: { in: references },
          },
          include: { lines: { select: { partId: true, quantity: true } } },
        })
      : [];
    const deliveredByOrderPart = new Map<string, number>();
    for (const doc of deliveryDocuments) {
      for (const line of doc.lines) {
        const key = `${doc.referenceNumber}|${line.partId}`;
        deliveredByOrderPart.set(key, (deliveredByOrderPart.get(key) || 0) + Number(line.quantity));
      }
    }

    const now = Date.now();
    const data = orders.flatMap((order: any) => order.orderLines.map((line: any) => {
      const dueDate = line.requestedDate;
      const dueTime = dueDate.getTime();
      const deliveredQuantity = deliveredByOrderPart.get(`${order.orderNumber}|${line.partId}`) ??
        deliveredByOrderPart.get(`${order.id}|${line.partId}`) ?? Number(line.deliveredQty);
      const orderedQuantity = Number(line.orderedQty);
      const remainingQuantity = Math.max(0, orderedQuantity - deliveredQuantity);
      const isDelayed = now > dueTime && remainingQuantity > 0;
      const daysOverdue = isDelayed ? Math.floor((now - dueTime) / (24 * 3600 * 1000)) : 0;
      const fulfillmentPercent = orderedQuantity > 0 ? Math.round((deliveredQuantity / orderedQuantity) * 1000) / 10 : 0;
      const status = remainingQuantity <= 0
        ? 'FULFILLED'
        : isDelayed ? 'DELAYED'
        : deliveredQuantity > 0 ? 'PARTIALLY_FULFILLED'
        : order.documentStatus === 'CANCELLED' ? 'CANCELLED'
        : order.documentStatus === 'DRAFT' ? 'OPEN'
        : 'ACTIVE';
      return {
        orderId: order.id,
        orderLineId: line.id,
        orderNumber: order.orderNumber,
        contractNumber: order.customerContractNumber || '—',
        customerName: order.customer.name,
        partId: line.partId,
        partCode: line.part.partNumber,
        partName: line.part.name,
        orderedQuantity,
        deliveredQuantity,
        remainingQuantity,
        fulfillmentPercent,
        dueDate: dueDate.toISOString(),
        status,
        daysOverdue,
        isDelayed,
      };
    })).filter((row: any) => {
      const date = new Date(row.dueDate).getTime();
      return (!filters.startDate || date >= new Date(filters.startDate).getTime()) &&
        (!filters.endDate || date <= new Date(filters.endDate + 'T23:59:59.999Z').getTime()) &&
        (!filters.status || filters.status === 'ALL' || row.status === filters.status);
    });
    res.json({
      success: true,
      source: 'POSTGRESQL_CUSTOMER_ORDERS_AND_POSTED_DELIVERY_DOCUMENTS',
      meta: {
        reportTitle: 'گزارش تحقق سفارشات مشتری بر اساس اسناد تحویل ثبت‌شده',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: filters,
        note: 'تحویل بر اساس اسناد POSTED با مرجع سفارش مشتری محاسبه می‌شود؛ در صورت ثبت نکردن referenceNumber سفارش روی سند تحویل، مقدار تحویل در گزارش لحاظ نخواهد شد.',
      },
      data,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش تحقق سفارشات' });
  }
});

// 19.3 Production Backlog
apiRouter.get('/reports/production-backlog', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackProductionBacklog(filters, {
        parts: partsStore,
        inventoryDocs: inventoryDocsStore,
        reservations: reservationsStore,
        qcHolds: serverQcHoldStore,
      });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const prisma = getPrismaClient();
    const orders = await prisma.manufacturingOrder.findMany({
      where: {
        status: { in: ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'SUSPENDED'] },
        ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
        ...(filters.customerId ? { planLine: { is: { customerOrder: { is: { customerId: filters.customerId } } } } } : {}),
        ...(filters.startDate || filters.endDate ? {
          scheduledEndDate: {
            ...(filters.startDate ? { gte: new Date(filters.startDate) } : {}),
            ...(filters.endDate ? { lte: new Date(filters.endDate + 'T23:59:59.999Z') } : {}),
          },
        } : {}),
      },
      include: {
        part: { select: { id: true, partNumber: true, name: true, carModel: true, weightGrossKg: true, materialId: true } },
        planLine: {
          include: {
            customerOrder: { include: { customer: { select: { name: true } } } },
          },
        },
      },
      orderBy: [{ scheduledEndDate: 'asc' }, { priority: 'desc' }],
    });
    const materialIds = [...new Set(orders.map((order: any) => order.part.materialId).filter(Boolean))];
    const rawParts = materialIds.length
      ? await prisma.part.findMany({
          where: { materialId: { in: materialIds }, category: 'RAW_MATERIAL', active: true },
          select: { id: true, materialId: true },
        })
      : [];
    const rawPartIds = rawParts.map((part: any) => part.id);
    const rawBalances = rawPartIds.length
      ? await prisma.stockBalance.findMany({
          where: { partId: { in: rawPartIds }, qualityStatus: 'AVAILABLE' },
          select: { partId: true, weightKgAvailable: true },
        })
      : [];
    const availableByMaterial = new Map<string, number>();
    for (const rawPart of rawParts) {
      const materialId = rawPart.materialId;
      if (!materialId) continue;
      const available = rawBalances.filter((balance: any) => balance.partId === rawPart.id)
        .reduce((sum: number, balance: any) => sum + Number(balance.weightKgAvailable), 0);
      availableByMaterial.set(materialId, (availableByMaterial.get(materialId) || 0) + available);
    }

    const now = Date.now();
    const data = orders.map((order: any) => {
      const backlogQuantity = Math.max(0, Number(order.targetQty) - Number(order.completedQty));
      const dueDate = order.scheduledEndDate;
      const daysOverdue = now > dueDate.getTime() && backlogQuantity > 0
        ? Math.floor((now - dueDate.getTime()) / (24 * 3600 * 1000))
        : 0;
      const requiredRawMaterialKg = Number((backlogQuantity * Number(order.part.weightGrossKg || 0)).toFixed(3));
      const availableRawMaterialKg = order.part.materialId ? (availableByMaterial.get(order.part.materialId) || 0) : 0;
      const materialAvailabilityStatus = requiredRawMaterialKg <= 0
        ? 'SHORTAGE'
        : availableRawMaterialKg >= requiredRawMaterialKg
          ? 'AVAILABLE'
          : availableRawMaterialKg > 0 ? 'PARTIAL' : 'SHORTAGE';
      const urgencyLevel = order.priority >= 3 || daysOverdue > 5
        ? 'CRITICAL'
        : order.priority >= 2 || daysOverdue > 0 || backlogQuantity > 1000
          ? 'HIGH'
          : 'MEDIUM';
      return {
        orderNumber: order.moNumber,
        customerName: order.planLine?.customerOrder?.customer?.name || '—',
        contractNumber: order.planLine?.customerOrder?.customerContractNumber || '—',
        partId: order.part.id,
        partCode: order.part.partNumber,
        partName: order.part.name,
        carModel: order.part.carModel || undefined,
        backlogQuantity,
        dueDate: dueDate.toISOString(),
        daysOverdue,
        urgencyLevel,
        requiredRawMaterialKg,
        materialAvailabilityStatus,
        availableRawMaterialKg: Number(availableRawMaterialKg.toFixed(3)),
        materialAvailabilityNote: !order.part.materialId || requiredRawMaterialKg <= 0
          ? 'برای این قطعه گرید ماده یا وزن ناخالص استاندارد ثبت نشده است.'
          : undefined,
      };
    }).filter((row: any) => row.backlogQuantity > 0);
    if (data.length === 0) {
      const report = getFallbackProductionBacklog(filters, {
        parts: partsStore,
        inventoryDocs: inventoryDocsStore,
        reservations: reservationsStore,
        qcHolds: serverQcHoldStore,
      });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    res.json({
      success: true,
      source: 'POSTGRESQL_MANUFACTURING_ORDERS_PART_MASTER_AND_RAW_MATERIAL_STOCK',
      meta: {
        reportTitle: 'گزارش معوقات دستورات ساخت و کفایت موجودی ماده اولیه',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: filters,
        note: 'برآورد ماده اولیه بر اساس وزن ناخالص قطعه و موجودی قابل‌استفاده اقلام خام هم‌گرید است؛ جایگزین انفجار BOM چندماده‌ای نیست.',
      },
      data,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش معوقات تولید' });
  }
});

async function getDatabaseWipReportRows(filters: ReportFilterParams) {
  const prisma = getPrismaClient();
  const orders = await prisma.manufacturingOrder.findMany({
    where: {
      status: { in: ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'SUSPENDED'] },
      ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
    },
    include: {
      part: { select: { id: true, partNumber: true, name: true } },
      operations: {
        where: {
          ...(filters.processType ? { operation: { is: { processType: filters.processType } } } : {}),
          ...(filters.machineId ? { plannedMachineId: filters.machineId } : {}),
        },
        include: {
          operation: { select: { code: true, name: true, processType: true } },
          plannedMachine: { select: { id: true, code: true, name: true, hallLocation: true } },
          reports: { orderBy: { reportDate: 'desc' }, take: 1, select: { reportDate: true } },
        },
        orderBy: { stepNumber: 'asc' },
      },
    },
    orderBy: [{ scheduledEndDate: 'asc' }, { priority: 'desc' }],
  });
  const moIds = orders.map((order: any) => order.id);
  const transfers = moIds.length
    ? await prisma.productionTransfer.findMany({
        where: { manufacturingOrderId: { in: moIds }, status: { in: ['DISPATCHED', 'RECEIVED'] } },
        include: {
          fromWarehouse: { select: { code: true, name: true } },
          toWarehouse: { select: { code: true, name: true } },
        },
        orderBy: { dispatchedAt: 'asc' },
      })
    : [];

  const rows: any[] = [];
  for (const order of orders) {
    for (const operation of order.operations) {
      const inboundTransfers = transfers.filter((transfer: any) =>
        transfer.toStageOperationId === operation.id && transfer.status === 'RECEIVED'
      );
      const outboundTransfers = transfers.filter((transfer: any) =>
        transfer.fromStageOperationId === operation.id
      );
      const receivedQty = inboundTransfers.reduce((sum: number, transfer: any) => sum + Number(transfer.quantity), 0);
      const transferredQty = outboundTransfers.reduce((sum: number, transfer: any) => sum + Number(transfer.quantity), 0);
      const inputQty = Number(operation.inputQty);
      const goodOutputQty = Number(operation.outputGoodQty);
      const scrapQty = Number(operation.outputScrapQty);
      const waitingInputQty = Math.max(0, receivedQty - inputQty);
      const inProgressQty = Math.max(0, inputQty - goodOutputQty - scrapQty);
      const readyForTransferQty = Math.max(0, goodOutputQty - transferredQty);
      const totalActiveWipQty = waitingInputQty + inProgressQty + readyForTransferQty;
      const activities = [
        operation.startDate,
        operation.reports[0]?.reportDate,
        ...inboundTransfers.map((transfer: any) => transfer.receivedAt || transfer.dispatchedAt),
        ...outboundTransfers.map((transfer: any) => transfer.receivedAt || transfer.dispatchedAt),
      ].filter(Boolean).map((date: any) => new Date(date).getTime());
      const lastActivityAt = new Date(activities.length ? Math.max(...activities) : order.updatedAt).toISOString();
      const warehouseLocation = operation.plannedMachine
        ? [operation.plannedMachine.hallLocation, operation.plannedMachine.code, operation.plannedMachine.name].filter(Boolean).join(' / ')
        : inboundTransfers[inboundTransfers.length - 1]?.toWarehouse?.name || 'موقعیت ثبت نشده';
      if (totalActiveWipQty > 0 || transferredQty > 0) {
        rows.push({
          partId: order.part.id,
          partCode: order.part.partNumber,
          partName: order.part.name,
          moId: order.id,
          moNumber: order.moNumber,
          stepNumber: operation.stepNumber,
          stepCode: operation.operation.code,
          stepName: operation.operation.name,
          processType: operation.operation.processType,
          machineId: operation.plannedMachineId,
          machineName: operation.plannedMachine?.name,
          warehouseLocation,
          waitingInputQty,
          inProgressQty,
          readyForTransferQty,
          transferredQty,
          totalActiveWipQty,
          lastActivityAt,
          dataBasis: 'PRODUCTION_OPERATION_COUNTERS_AND_TRANSFER_LEDGER',
        });
      }
    }
  }
  return rows;
}

// 19.4 WIP by Part & Operation
apiRouter.get('/reports/wip-by-part-operation', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getWipByPartAndOperationReport(filters);
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const data = await getDatabaseWipReportRowsDb({
      partId: filters.partId,
      processType: filters.processType,
      machineId: filters.machineId,
    });
    return res.json({
      success: true,
      source: 'POSTGRESQL_PRODUCTION_OPERATIONS_AND_TRANSFERS',
      meta: {
        reportTitle: 'گزارش موجودی کار در جریان ساخت به تفکیک قطعه و مرحله',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: filters,
        note: 'موجودی مرحله به‌صورت مستقیم از شمارنده‌های پایدار مراحل عملیات و حواله‌های انتقال در PostgreSQL محاسبه می‌شود.',
      },
      data,
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش WIP' });
  }
});

// 19.5 WIP Aging
apiRouter.get('/reports/wip-aging', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getWipAgingReport(filters);
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const rows = await getDatabaseWipReportRowsDb({
      partId: filters.partId,
      processType: filters.processType,
      machineId: filters.machineId,
    });
    const now = Date.now();
    const data = rows.filter((row: any) => row.totalActiveWipQty > 0).map((row: any) => {
      const idleHours = Math.max(0, Math.round((now - new Date(row.lastActivityAt).getTime()) / (3600 * 1000)));
      const idleDays = Math.round((idleHours / 24) * 10) / 10;
      const ageCategory = idleDays > 7 ? 'OVER_7_DAYS_STAGNANT' : idleDays >= 3 ? '3_TO_7_DAYS' : idleDays >= 1 ? '1_TO_3_DAYS' : 'UNDER_24_HOURS';
      const statusSeverity = idleDays > 7 ? 'CRITICAL' : idleDays >= 3 ? 'ATTENTION' : 'NORMAL';
      return {
        moNumber: row.moNumber,
        partCode: row.partCode,
        partName: row.partName,
        stepNumber: row.stepNumber,
        stepName: row.stepName,
        warehouseLocation: row.warehouseLocation,
        quantityInStation: row.totalActiveWipQty,
        lastActivityDate: row.lastActivityAt,
        idleHours,
        idleDays,
        ageCategory,
        statusSeverity,
      };
    }).sort((a: any, b: any) => b.idleHours - a.idleHours);
    return res.json({
      success: true,
      source: 'POSTGRESQL_PRODUCTION_OPERATIONS_AND_TRANSFERS',
      meta: {
        reportTitle: 'گزارش سن‌یابی و ماندگاری اقلام در جریان ساخت',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: filters,
      },
      data,
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش سن‌یابی WIP' });
  }
});

// 19.6 Material Consumption vs Standard
apiRouter.get('/reports/material-consumption-vs-standard', (_req: Request, res: Response) => {
  return res.status(409).json({
    success: false,
    source: 'BOM_VARIANCE_DISABLED_UNTIL_VERSIONED_BOM_RECONCILIATION',
    error:
      'گزارش انحراف مصرف استاندارد BOM تا اتصال نسخه تأییدشده BOM به مصرف واقعی غیرفعال است؛ از گزارش مصرف واقعی (/api/reports/material-consumption-actual) استفاده کنید.',
    replacementEndpoint: '/api/reports/material-consumption-actual',
    data: [],
  });
});

// 19.6a Actual Material Consumption from Posted Inventory Transactions and Production Reports
apiRouter.get('/reports/material-consumption-actual', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackMaterialConsumptionActual(filters, {
        parts: partsStore,
        inventoryDocs: inventoryDocsStore,
        physicalCoils: physicalCoilsStore,
      });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }

    const filters = extractReportFilters(req);
    const prisma = getPrismaClient();
    const transactionDate: any = {};
    if (filters.startDate) transactionDate.gte = new Date(filters.startDate);
    if (filters.endDate) transactionDate.lte = new Date(filters.endDate + 'T23:59:59.999Z');

    const transactions = await prisma.inventoryTransaction.findMany({
      where: {
        postingStatus: 'POSTED',
        transactionType: 'OUTBOUND',
        weightKgSigned: { lt: 0 },
        manufacturingOrderId: { not: null },
        productionOperationId: { not: null },
        productionReportId: null,
        documentId: { not: null },
        document: { is: { isReversed: false } },
        ...(Object.keys(transactionDate).length ? { transactionDate } : {}),
      },
      include: {
        part: { select: { partNumber: true, name: true, material: { select: { grade: true } } } },
        manufacturingOrder: {
          select: {
            id: true,
            moNumber: true,
            partId: true,
            part: { select: { partNumber: true, name: true } },
          },
        },
        productionOperation: {
          select: {
            id: true,
            stepNumber: true,
            operation: { select: { code: true, name: true, processType: true } },
          },
        },
        physicalCoil: { select: { coilId: true, coilPackNumber: true, heatNumber: true, material: { select: { grade: true } } } },
        materialLot: { select: { lotNumber: true, heatNumber: true, material: { select: { grade: true } } } },
      },
      orderBy: [{ transactionDate: 'desc' }],
      take: 10000,
    });

    const operationIds = [...new Set(transactions.map((row: any) => row.productionOperationId).filter(Boolean))] as string[];
    const reportDate: any = {};
    if (filters.startDate) reportDate.gte = new Date(filters.startDate);
    if (filters.endDate) reportDate.lte = new Date(filters.endDate + 'T23:59:59.999Z');
    const productionReports = operationIds.length
      ? await prisma.productionReport.findMany({
          where: {
            productionOperationId: { in: operationIds },
            postingStatus: 'POSTED',
            ...(Object.keys(reportDate).length ? { reportDate } : {}),
            ...(filters.machineId ? { machineId: filters.machineId } : {}),
          },
          include: {
            machine: { select: { code: true, name: true } },
            operatorUser: { select: { fullName: true } },
            scraps: { select: { quantity: true, weightKg: true } },
          },
          orderBy: [{ reportDate: 'asc' }],
          take: 10000,
        })
      : [];

    const reportsByOperation = new Map<string, any[]>();
    for (const report of productionReports) {
      const rows = reportsByOperation.get(report.productionOperationId) || [];
      rows.push(report);
      reportsByOperation.set(report.productionOperationId, rows);
    }

    const grouped = new Map<string, any>();
    const seenReportIdsByGroup = new Map<string, Set<string>>();
    for (const tx of transactions as any[]) {
      const mo = tx.manufacturingOrder;
      const operation = tx.productionOperation;
      if (!mo || !operation) continue;
      if (filters.partId && mo.partId !== filters.partId && mo.part.partNumber !== filters.partId) continue;
      if (filters.processType && operation.operation.processType !== filters.processType) continue;

      const operationReports = reportsByOperation.get(operation.id) || [];
      if (filters.machineId && operationReports.length === 0) continue;
      const key = [mo.id, operation.id, tx.partId].join('|');
      let item = grouped.get(key);
      let seenReports = seenReportIdsByGroup.get(key);
      if (!item) {
        item = {
          moId: mo.id,
          moNumber: mo.moNumber,
          productPartCode: mo.part.partNumber,
          productPartName: mo.part.name,
          operationId: operation.id,
          operationStep: operation.stepNumber,
          operationCode: operation.operation.code,
          operationName: operation.operation.name,
          processType: operation.operation.processType,
          materialCode: tx.part.partNumber,
          materialName: tx.part.name,
          materialGrade: tx.part.material?.grade || tx.physicalCoil?.material?.grade || tx.materialLot?.material?.grade || '—',
          actualIssuedMaterialKg: 0,
          actualProducedGoodQty: 0,
          actualScrapQty: 0,
          actualScrapWeightKg: 0,
          actualMachineNames: [],
          actualOperatorNames: [],
          coilNumbers: [],
          contractNumbers: [],
          productionReportCount: 0,
          lastProductionReportAt: undefined,
        };
        grouped.set(key, item);
        seenReports = new Set<string>();
        seenReportIdsByGroup.set(key, seenReports);
      }

      item.actualIssuedMaterialKg += Math.abs(Number(tx.weightKgSigned));
      const coilNumber = tx.physicalCoil?.coilId || tx.materialLot?.lotNumber;
      if (coilNumber && !item.coilNumbers.includes(coilNumber)) item.coilNumbers.push(coilNumber);
      if (tx.contractNumber && !item.contractNumbers.includes(tx.contractNumber)) item.contractNumbers.push(tx.contractNumber);

      for (const report of operationReports) {
        if (seenReports!.has(report.id)) continue;
        seenReports!.add(report.id);
        item.actualProducedGoodQty += Number(report.goodQuantity);
        item.actualScrapQty += Number(report.scrapQuantity);
        item.actualScrapWeightKg += report.scraps.reduce((sum: number, scrap: any) => sum + Number(scrap.weightKg), 0);
        const machineName = report.machine ? `${report.machine.code} - ${report.machine.name}` : '';
        const operatorName = report.operatorUser?.fullName || '';
        if (machineName && !item.actualMachineNames.includes(machineName)) item.actualMachineNames.push(machineName);
        if (operatorName && !item.actualOperatorNames.includes(operatorName)) item.actualOperatorNames.push(operatorName);
        item.productionReportCount += 1;
        const reportAt = report.reportDate.toISOString();
        if (!item.lastProductionReportAt || reportAt > item.lastProductionReportAt) item.lastProductionReportAt = reportAt;
      }
    }

    const data = [...grouped.values()].map(item => ({
      ...item,
      actualIssuedMaterialKg: Math.round(item.actualIssuedMaterialKg * 1000) / 1000,
      actualProducedGoodQty: Math.round(item.actualProducedGoodQty * 1000) / 1000,
      actualScrapQty: Math.round(item.actualScrapQty * 1000) / 1000,
      actualScrapWeightKg: Math.round(item.actualScrapWeightKg * 1000) / 1000,
    })).sort((a, b) => a.moNumber.localeCompare(b.moNumber) || a.operationStep - b.operationStep || a.materialCode.localeCompare(b.materialCode));

    if (data.length === 0) {
      const report = getFallbackMaterialConsumptionActual(filters, {
        parts: partsStore,
        inventoryDocs: inventoryDocsStore,
        physicalCoils: physicalCoilsStore,
      });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }

    return res.json({
      success: true,
      source: 'POSTGRESQL_POSTED_INVENTORY_LEDGER_AND_ACTUAL_PRODUCTION_REPORTS',
      meta: {
        reportTitle: 'گزارش مصرف واقعی مواد به تفکیک دستور ساخت، عملیات و عملکرد واقعی خط',
        generatedAt: new Date().toISOString(),
        generatedBy: 'سیستم',
        appliedFilters: Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => [key, String(value)])),
        totalRecordsCount: data.length,
      },
      summary: {
        inventoryIssueTransactions: transactions.length,
        productionReports: productionReports.length,
        reportRows: data.length,
      },
      data,
      limitations: [
        'مصرف واقعی از تراکنش‌های خروج قطعی کاردکس محاسبه می‌شود؛ برگشت ته‌کلاف به‌عنوان مصرف منفی دوباره‌شماری نمی‌شود.',
        'ماشین و اپراتور از گزارش عملکرد واقعی تولید خوانده می‌شوند، نه از ماشین برنامه‌ریزی‌شده عملیات.',
        'اگر برای یک عملیات گزارش عملکرد ثبت نشده باشد، مقادیر تولید، ضایعات، ماشین و اپراتور صفر/خالی می‌مانند.',
        'مقایسه با BOM تا اتصال نسخه تأییدشده BOM به مصرف واقعی غیرفعال است.',
      ],
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش مصرف واقعی مواد' });
  }
});

// 19.7 SAPCO Material Account
apiRouter.get('/reports/sapco-material-account', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackSapcoMaterialAccount(filters, {
        contracts: contractsStore,
        parts: partsStore,
        inventoryDocs: inventoryDocsStore,
        reservations: reservationsStore,
        qcHolds: serverQcHoldStore,
      });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const prisma = getPrismaClient();
    const contracts = await prisma.materialContract.findMany({
      where: {
        ...(filters.status && filters.status !== 'ALL' ? { status: filters.status as any } : {}),
        ...(filters.partId ? { OR: [{ materialId: filters.partId }, { material: { is: { code: filters.partId } } }, { material: { is: { grade: filters.partId } } }] } : {}),
      },
      include: {
        material: { select: { code: true, grade: true, name: true } },
        supplierCustomer: { select: { name: true, code: true } },
        transactions: { orderBy: { receiptDate: 'asc' } },
      },
      orderBy: [{ endDate: 'asc' }, { contractNumber: 'asc' }],
    });
    const contractIds = contracts.map((row: any) => row.id);
    const [inventoryTransactions, balances] = contractIds.length
      ? await Promise.all([
          prisma.inventoryTransaction.findMany({
            where: {
              contractId: { in: contractIds },
              postingStatus: 'POSTED',
              productionReportId: null,
            },
            select: { contractId: true, weightKg: true, weightKgSigned: true, transactionDate: true, transactionType: true, document: { select: { documentType: true } } },
          }),
          prisma.stockBalance.findMany({
            where: { contractId: { in: contractIds } },
            select: { contractId: true, weightKgOnHand: true },
          }),
        ])
      : [[], []];

    const data = contracts.map((contract: any) => {
      const contractTx = contract.transactions;
      const isReceipt = (tx: any) => tx.transactionType === 'RECEIPT';
      const isReturn = (tx: any) => tx.transactionType === 'RETURN';
      const inRange = (date: Date) => {
        const time = date.getTime();
        return (!filters.startDate || time >= new Date(filters.startDate).getTime()) &&
          (!filters.endDate || time <= new Date(filters.endDate + 'T23:59:59.999Z').getTime());
      };
      const beforeStart = (date: Date) => Boolean(filters.startDate && date < new Date(filters.startDate));
      const issuedRows = inventoryTransactions.filter((tx: any) => tx.contractId === contract.id);
      const receiptLedgerTotal = contractTx.filter(isReceipt).reduce((sum: number, tx: any) => sum + Number(tx.weightKg), 0);
      const ledgerCompleteness = Math.abs(receiptLedgerTotal - Number(contract.receivedWeightKg)) <= 0.001 ? 'COMPLETE' : 'PARTIAL_HISTORY';
      const openingReceipts = contractTx.filter((tx: any) => isReceipt(tx) && beforeStart(tx.receiptDate)).reduce((sum: number, tx: any) => sum + Number(tx.weightKg), 0);
      const openingSupplierReturns = contractTx.filter((tx: any) => isReturn(tx) && beforeStart(tx.receiptDate)).reduce((sum: number, tx: any) => sum + Number(tx.weightKg), 0);
      const isContractBookMovement = (tx: any) =>
        tx.transactionType === 'OUTBOUND' ||
        tx.transactionType === 'ADJUSTMENT_POS' ||
        tx.transactionType === 'ADJUSTMENT_NEG' ||
        (tx.transactionType === 'INBOUND' && tx.document?.documentType === 'RETURN');
      const movementDelta = (rows: any[]) => rows.filter(isContractBookMovement)
        .reduce((sum: number, tx: any) => sum + Number(tx.weightKgSigned), 0);
      const openingInventoryMovement = movementDelta(issuedRows.filter((tx: any) => beforeStart(tx.transactionDate)));
      const openingBalanceKg = ledgerCompleteness === 'COMPLETE'
        ? openingReceipts - openingSupplierReturns + openingInventoryMovement
        : (filters.startDate ? Number(contract.receivedWeightKg) + openingInventoryMovement : 0);
      const receivedInRange = contractTx.filter((tx: any) => isReceipt(tx) && inRange(tx.receiptDate)).reduce((sum: number, tx: any) => sum + Number(tx.weightKg), 0);
      const supplierReturns = contractTx.filter((tx: any) => isReturn(tx) && inRange(tx.receiptDate)).reduce((sum: number, tx: any) => sum + Number(tx.weightKg), 0);
      const issued = issuedRows.filter((tx: any) => tx.transactionType === 'OUTBOUND' && inRange(tx.transactionDate)).reduce((sum: number, tx: any) => sum + Number(tx.weightKg), 0);
      const periodInventoryMovement = movementDelta(issuedRows.filter((tx: any) => inRange(tx.transactionDate)));
      const totalReceivedKg = ledgerCompleteness === 'COMPLETE'
        ? receivedInRange
        : filters.startDate || filters.endDate ? 0 : Number(contract.receivedWeightKg);
      const closingBookBalanceKg = openingBalanceKg + totalReceivedKg - supplierReturns + periodInventoryMovement;
      const physicalStockInPlantKg = balances.filter((row: any) => row.contractId === contract.id).reduce((sum: number, row: any) => sum + Number(row.weightKgOnHand), 0);
      return {
        contractId: contract.id,
        contractNumber: contract.contractNumber,
        title: contract.title,
        materialGrade: contract.material.grade,
        allocatedQuotaKg: Number(contract.totalAllocatedWeightKg),
        openingBalanceKg: Number(openingBalanceKg.toFixed(3)),
        totalReceivedKg: Number(totalReceivedKg.toFixed(3)),
        totalIssuedKg: Number(issued.toFixed(3)),
        closingBookBalanceKg: Number(closingBookBalanceKg.toFixed(3)),
        physicalStockInPlantKg: Number(physicalStockInPlantKg.toFixed(3)),
        discrepancyKg: Number((physicalStockInPlantKg - closingBookBalanceKg).toFixed(3)),
        status: contract.status,
        supplier: contract.supplierCustomer.name,
        ledgerCompleteness,
        physicalStockAsOf: new Date().toISOString(),
      };
    });
    if (balances.length === 0) {
      const report = getFallbackSapcoMaterialAccount(filters, {
        contracts: contractsStore,
        parts: partsStore,
        inventoryDocs: inventoryDocsStore,
        reservations: reservationsStore,
        qcHolds: serverQcHoldStore,
      });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    res.json({
      success: true,
      source: 'POSTGRESQL_MATERIAL_CONTRACT_TRANSACTIONS_INVENTORY_LEDGER_AND_STOCK_BALANCES',
      meta: {
        reportTitle: 'حساب مواد ساپکو بر اساس قرارداد، رسید، حواله و مانده فیزیکی',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: filters,
        note: 'مانده فیزیکی، موجودی لحظه‌ای فعلی است؛ مانده دفتری بر اساس بازه تاریخی انتخاب‌شده محاسبه می‌شود. برای قراردادهای فاقد تاریخچه رسید، دقت مانده تاریخی محدود است.',
      },
      data,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش حساب ساپکو' });
  }
});

// 19.8 Inventory Valuation Quantities
apiRouter.get('/reports/inventory-valuation-quantities', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackInventoryValuationQuantities(filters, {
        parts: partsStore,
        inventoryDocs: inventoryDocsStore,
        reservations: reservationsStore,
        qcHolds: serverQcHoldStore,
      });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const prisma = getPrismaClient();
    const balances = await prisma.stockBalance.findMany({
      where: {
        ...(filters.partId ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] } : {}),
      },
      include: {
        part: { include: { unit: true } },
      },
      orderBy: [{ part: { partNumber: 'asc' } }, { updatedAt: 'desc' }],
    });
    if (balances.length === 0) {
      const report = getFallbackInventoryValuationQuantities(filters, {
        parts: partsStore,
        inventoryDocs: inventoryDocsStore,
        reservations: reservationsStore,
        qcHolds: serverQcHoldStore,
      });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    const grouped = new Map<string, any>();
    for (const balance of balances) {
      const key = balance.partId;
      if (!grouped.has(key)) {
        const category = balance.part.category === 'FINISHED_GOOD'
          ? 'FINISHED_GOODS'
          : balance.part.category === 'WIP_PART'
            ? 'WIP_PARTS'
            : 'RAW_SHEET_METAL';
        grouped.set(key, {
          category,
          partOrMaterialCode: balance.part.partNumber,
          description: balance.part.name,
          unit: balance.part.unit.code,
          physicalQuantity: 0,
          companyOwnedQuantity: 0,
          sapcoConsignmentQuantity: 0,
          qualityBlockedQuantity: 0,
          reservedQuantity: 0,
          availableFreeQuantity: 0,
          totalPhysicalWeightKg: 0,
        });
      }
      const row = grouped.get(key);
      const onHand = Number(balance.quantityOnHand);
      row.physicalQuantity += onHand;
      row.reservedQuantity += Number(balance.quantityReserved);
      row.totalPhysicalWeightKg += Number(balance.weightKgOnHand);
      if (balance.ownership === 'SAPCO_SUPPLIER_OWNED') row.sapcoConsignmentQuantity += onHand;
      else row.companyOwnedQuantity += onHand;
      if (balance.qualityStatus !== 'AVAILABLE') row.qualityBlockedQuantity += onHand;
      else row.availableFreeQuantity += Number(balance.quantityAvailable);
    }
    const data = [...grouped.values()].map(row => ({
      ...row,
      physicalQuantity: Number(row.physicalQuantity.toFixed(3)),
      companyOwnedQuantity: Number(row.companyOwnedQuantity.toFixed(3)),
      sapcoConsignmentQuantity: Number(row.sapcoConsignmentQuantity.toFixed(3)),
      qualityBlockedQuantity: Number(row.qualityBlockedQuantity.toFixed(3)),
      reservedQuantity: Number(row.reservedQuantity.toFixed(3)),
      availableFreeQuantity: Number(row.availableFreeQuantity.toFixed(3)),
      totalPhysicalWeightKg: Number(row.totalPhysicalWeightKg.toFixed(3)),
    }));
    res.json({
      success: true,
      source: 'POSTGRESQL_STOCK_BALANCES',
      meta: {
        reportTitle: 'گزارش تفکیک مقداری موجودی بر اساس مالکیت و وضعیت کیفی',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: { partId: filters.partId },
        note: 'این گزارش مانده جاری را نشان می‌دهد؛ فیلتر تاریخ برای موجودی لحظه‌ای اعمال نمی‌شود.',
      },
      data,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش تفکیک مقداری موجودی' });
  }
});

// 19.9 Scrap by Part & Operation
apiRouter.get('/reports/scrap-by-part-operation', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getScrapByPartAndOperationReport(filters);
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const prisma = getPrismaClient();
    const reports = await prisma.productionReport.findMany({
      where: {
        postingStatus: 'POSTED',
        ...(filters.startDate || filters.endDate ? {
          reportDate: {
            ...(filters.startDate ? { gte: new Date(filters.startDate) } : {}),
            ...(filters.endDate ? { lte: new Date(filters.endDate + 'T23:59:59.999Z') } : {}),
          },
        } : {}),
        ...(filters.partId ? { manufacturingOrder: { is: { part: { is: { OR: [{ id: filters.partId }, { partNumber: filters.partId }] } } } } } : {}),
        ...(filters.machineId ? { machineId: filters.machineId } : {}),
        ...(filters.processType ? { productionOperation: { is: { operation: { is: { processType: filters.processType } } } } } : {}),
      },
      include: {
        manufacturingOrder: { include: { part: true } },
        productionOperation: { include: { operation: true } },
        machine: { select: { code: true, name: true } },
        scraps: true,
      },
      orderBy: { reportDate: 'desc' },
    });
    const grouped = new Map<string, any>();
    for (const report of reports) {
      const part = report.manufacturingOrder.part;
      const operation = report.productionOperation;
      const key = [part.id, operation.id, report.machineId].join('|');
      if (!grouped.has(key)) {
        grouped.set(key, {
          partCode: part.partNumber,
          partName: part.name,
          stepNumber: operation.stepNumber,
          stepName: operation.operation.name,
          processType: operation.operation.processType,
          machineCode: report.machine.code,
          machineName: report.machine.name,
          totalInputQty: 0,
          scrapPieces: 0,
          scrapWeightKg: 0,
          scrapNormPercent: part.scrapNormPercent == null ? 0 : Number(part.scrapNormPercent),
          normConfigured: part.scrapNormPercent != null,
          reasons: new Map<string, number>(),
        });
      }
      const row = grouped.get(key);
      const detailedScrapPieces = report.scraps.reduce((sum: number, scrap: any) => sum + Number(scrap.quantity), 0);
      const detailedScrapWeight = report.scraps.reduce((sum: number, scrap: any) => sum + Number(scrap.weightKg), 0);
      row.totalInputQty += Number(report.goodQuantity) + Number(report.scrapQuantity);
      row.scrapPieces += Math.max(detailedScrapPieces, Number(report.scrapQuantity));
      row.scrapWeightKg += detailedScrapWeight;
      for (const scrap of report.scraps) {
        const reason = String(scrap.scrapReason);
        row.reasons.set(reason, (row.reasons.get(reason) || 0) + Number(scrap.quantity));
      }
    }
    const data = [...grouped.values()].map(row => {
      const actualScrapPercent = row.totalInputQty > 0 ? row.scrapPieces / row.totalInputQty * 100 : 0;
      const commonReason = [...row.reasons.entries()].sort((a: any, b: any) => b[1] - a[1])[0]?.[0];
      return {
        partCode: row.partCode,
        partName: row.partName,
        stepNumber: row.stepNumber,
        stepName: row.stepName,
        processType: row.processType,
        machineCode: row.machineCode,
        machineName: row.machineName,
        totalInputQty: Number(row.totalInputQty.toFixed(3)),
        scrapPieces: Number(row.scrapPieces.toFixed(3)),
        scrapWeightKg: Number(row.scrapWeightKg.toFixed(3)),
        scrapNormPercent: Number(row.scrapNormPercent.toFixed(2)),
        actualScrapPercent: Number(actualScrapPercent.toFixed(2)),
        isAboveNorm: row.normConfigured && actualScrapPercent > row.scrapNormPercent,
        normConfigured: row.normConfigured,
        commonScrapDefectType: commonReason || 'DETAIL_NOT_RECORDED',
      };
    });
    if (data.length === 0) {
      const report = getScrapByPartAndOperationReport(filters);
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    res.json({
      success: true,
      source: 'POSTGRESQL_PRODUCTION_REPORTS_AND_SCRAP_DETAILS',
      meta: {
        reportTitle: 'گزارش ضایعات به تفکیک قطعه، عملیات و ماشین',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: filters,
        note: 'مقایسه با حد مجاز فقط برای قطعاتی انجام می‌شود که scrapNormPercent در اطلاعات پایه آن‌ها تعریف شده باشد؛ وزن ضایعات فقط از رکوردهای تفصیلی ضایعات محاسبه می‌شود.',
      },
      data,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش ضایعات تولید' });
  }
});

// 19.10 Machine Workload & Available Capacity
apiRouter.get('/reports/machine-workload-capacity', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackMachineWorkloadCapacity(filters, { machines: machinesStore });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const startDate = filters.startDate ? new Date(filters.startDate) : new Date(new Date().setHours(0, 0, 0, 0));
    const endDate = filters.endDate ? new Date(filters.endDate + 'T23:59:59.999Z') : new Date(startDate.getTime() + 6 * 24 * 3600 * 1000);
    if (endDate < startDate) return res.status(400).json({ success: false, error: 'تاریخ پایان باید بعد از تاریخ شروع باشد.' });
    const periodDays = Math.max(1, Math.floor((endDate.getTime() - startDate.getTime()) / (24 * 3600 * 1000)) + 1);
    const prisma = getPrismaClient();
    const machines = await prisma.machine.findMany({
      where: {
        active: true,
        ...(filters.machineId ? { OR: [{ id: filters.machineId }, { code: filters.machineId }] } : {}),
      },
      include: {
        machineAssignments: {
          where: {
            assignedDate: { gte: startDate, lte: endDate },
            status: { in: ['SCHEDULED', 'ACTIVE'] },
          },
          include: { shift: { select: { productiveHours: true } } },
        },
      },
      orderBy: [{ code: 'asc' }],
    });
    if (machines.length === 0) {
      const report = getFallbackMachineWorkloadCapacity(filters, { machines: machinesStore });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    const processTypeMap: Record<string, string> = {
      PRESS: 'PRESS',
      SPOT_WELDING: 'WELDING',
      CO2_WELDING: 'WELDING',
      WELDING: 'WELDING',
      PAINTING: 'PAINT',
      CUTTING: 'CUTTING',
      BENDING: 'BENDING',
      PUNCHING: 'FORMING',
      FORMING: 'FORMING',
    };
    const nominalDailyCapacityHours = 15;
    const data = machines.map((machine: any) => {
      const scheduledWorkloadHours = machine.machineAssignments.reduce((sum: number, assignment: any) => sum + Number(assignment.shift.productiveHours), 0);
      const nominalCapacity = nominalDailyCapacityHours * periodDays;
      const availableCapacityHours = Math.max(0, nominalCapacity - scheduledWorkloadHours);
      const utilizationRatePercent = nominalCapacity > 0 ? scheduledWorkloadHours / nominalCapacity * 100 : 0;
      const workloadCategory = utilizationRatePercent >= 100
        ? 'OVERLOADED'
        : utilizationRatePercent >= 80
          ? 'HIGH_LOAD'
          : utilizationRatePercent >= 40
            ? 'OPTIMAL'
            : 'UNDER_UTILIZED';
      return {
        machineId: machine.id,
        machineCode: machine.code,
        machineName: machine.name,
        hall: machine.hallLocation,
        processType: processTypeMap[machine.machineType] || 'OTHER',
        tonnage: machine.tonnageCapacity == null ? undefined : Number(machine.tonnageCapacity),
        nominalDailyCapacityHours,
        scheduledWorkloadHours: Number(scheduledWorkloadHours.toFixed(2)),
        availableCapacityHours: Number(availableCapacityHours.toFixed(2)),
        utilizationRatePercent: Number(utilizationRatePercent.toFixed(1)),
        isReliableCapacityData: false,
        workloadCategory,
        machineStatus: machine.status === 'ACTIVE' ? 'ACTIVE' : machine.status === 'MAINTENANCE' ? 'MAINTENANCE' : 'IDLE',
      };
    });
    res.json({
      success: true,
      source: 'POSTGRESQL_MACHINE_ASSIGNMENTS_AND_SHIFT_CALENDARS',
      meta: {
        reportTitle: 'بارکاری زمان‌بندی‌شده و ظرفیت اسمی ماشین‌آلات',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: { ...filters, startDate: startDate.toISOString(), endDate: endDate.toISOString() },
        note: 'بارکاری از شیفت‌های تخصیص‌یافته محاسبه شده است؛ ظرفیت ۱۵ ساعت در روز، فرض برنامه‌ریزی دوشیفته است و تا زمان ثبت تقویم واقعی، توقفات و زمان تنظیم، داده ظرفیت قابل اتکای قطعی نیست.',
      },
      data,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش بارکاری ماشین‌آلات' });
  }
});

// 19.11 Production Delays — overdue records from confirmed PostgreSQL orders and open MOs.
apiRouter.get('/reports/production-delays', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getProductionDelaysReport(filters);
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }

    const filters = extractReportFilters(req);
    const now = new Date();
    const startDate = filters.startDate ? new Date(filters.startDate) : undefined;
    const endDate = filters.endDate ? new Date(filters.endDate + 'T23:59:59.999Z') : undefined;
    if ((startDate && Number.isNaN(startDate.getTime())) || (endDate && Number.isNaN(endDate.getTime()))) {
      return res.status(400).json({ success: false, error: 'بازه تاریخ گزارش معتبر نیست.' });
    }
    if (startDate && endDate && endDate < startDate) {
      return res.status(400).json({ success: false, error: 'تاریخ پایان باید بعد از تاریخ شروع باشد.' });
    }

    const dueDateFilter: any = { lt: now };
    if (startDate) dueDateFilter.gte = startDate;
    if (endDate) dueDateFilter.lte = endDate;
    const partFilter = filters.partId
      ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] }
      : {};
    const prisma = getPrismaClient();

    const overdueOrderLines = await prisma.customerOrderLine.findMany({
      where: {
        requestedDate: dueDateFilter,
        status: { not: 'CANCELLED' },
        order: { documentStatus: 'CONFIRMED', ...(filters.customerName ? { customer: { is: { name: { contains: filters.customerName, mode: 'insensitive' } } } } : {}) },
        ...partFilter,
      },
      include: {
        part: { select: { partNumber: true, name: true } },
        order: { include: { customer: { select: { name: true } } } },
      },
      orderBy: [{ requestedDate: 'asc' }, { order: { orderNumber: 'asc' } }],
      take: 5000,
    });

    const openMos = await prisma.manufacturingOrder.findMany({
      where: {
        scheduledEndDate: dueDateFilter,
        status: { notIn: ['COMPLETED', 'CLOSED', 'CANCELLED'] },
        ...partFilter,
      },
      include: {
        part: { select: { partNumber: true, name: true } },
        planLine: { include: { customerOrderLine: { include: { order: { include: { customer: { select: { name: true } } } } } } } },
      },
      orderBy: [{ scheduledEndDate: 'asc' }, { moNumber: 'asc' }],
      take: 5000,
    });

    const dayMs = 86_400_000;
    const urgency = (days: number): 'CRITICAL' | 'HIGH' | 'MEDIUM' =>
      days > 7 ? 'CRITICAL' : days > 3 ? 'HIGH' : 'MEDIUM';
    const data = [
      ...overdueOrderLines.flatMap((line: any) => {
        const remaining = Math.max(0, Number(line.orderedQty) - Number(line.deliveredQty));
        if (remaining <= 0) return [];
        const due = line.requestedDate as Date;
        const days = Math.max(1, Math.ceil((now.getTime() - due.getTime()) / dayMs));
        return [{
          section: 'CUSTOMER_ORDER',
          sectionLabelFa: 'ردیف سفارش مشتری معوق',
          documentType: 'CUSTOMER_ORDER',
          referenceNumber: line.order.orderNumber,
          customerOrPlan: line.order.customer?.name || '—',
          partCode: line.part?.partNumber || line.partId,
          partName: line.part?.name || '',
          quantity: remaining,
          plannedDueDate: due.toISOString(),
          estimatedCompletionDate: '',
          delayDays: days,
          primaryDelayCause: 'UNASSESSED',
          delayDescription: 'علت تأخیر در داده‌های ثبت‌شده مشخص نشده است.',
          isEstimate: false,
          urgencyLevel: urgency(days),
        }];
      }),
      ...openMos.flatMap((mo: any) => {
        const remaining = Math.max(0, Number(mo.targetQty) - Number(mo.completedQty) - Number(mo.scrapQty));
        if (remaining <= 0) return [];
        const due = mo.scheduledEndDate as Date;
        const days = Math.max(1, Math.ceil((now.getTime() - due.getTime()) / dayMs));
        const customer = mo.planLine?.customerOrderLine?.order?.customer?.name;
        return [{
          section: 'OPEN_MO',
          sectionLabelFa: 'دستور ساخت باز و معوق',
          documentType: 'MANUFACTURING_ORDER',
          referenceNumber: mo.moNumber,
          customerOrPlan: customer || mo.planId || '—',
          partCode: mo.part?.partNumber || mo.partId,
          partName: mo.part?.name || '',
          quantity: remaining,
          plannedDueDate: due.toISOString(),
          estimatedCompletionDate: '',
          delayDays: days,
          primaryDelayCause: 'UNASSESSED',
          delayDescription: 'علت تأخیر در داده‌های ثبت‌شده مشخص نشده است.',
          isEstimate: false,
          urgencyLevel: urgency(days),
        }];
      }),
    ].sort((a, b) => a.plannedDueDate.localeCompare(b.plannedDueDate));

    if (data.length === 0) {
      const report = getProductionDelaysReport(filters);
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    res.json({
      success: true,
      source: 'POSTGRESQL_CONFIRMED_CUSTOMER_ORDER_LINES_AND_OPEN_MANUFACTURING_ORDERS',
      meta: {
        reportTitle: 'گزارش سفارش‌ها و دستورساخت‌های معوق',
        generatedAt: now.toISOString(),
        generatedBy: 'سیستم',
        appliedFilters: Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])),
        totalRecordsCount: data.length,
        note: 'گزارش فقط موارد باز با موعد گذشته را نمایش می‌دهد. علت تأخیر، تاریخ تکمیل تخمینی و ریسک جریمه تا زمان ثبت داده معتبر، تعیین نمی‌شوند.',
      },
      data,
      truncated: overdueOrderLines.length === 5000 || openMos.length === 5000,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش تأخیرات تولید' });
  }
});

apiRouter.get('/reports/production-delays/analytics', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const data = getProductionDelayAnalytics(filters);
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', data });
    }

    const filters = extractReportFilters(req);
    const now = new Date();
    const startDate = filters.startDate ? new Date(filters.startDate) : undefined;
    const endDate = filters.endDate ? new Date(filters.endDate + 'T23:59:59.999Z') : undefined;
    if ((startDate && Number.isNaN(startDate.getTime())) || (endDate && Number.isNaN(endDate.getTime()))) {
      return res.status(400).json({ success: false, error: 'بازه تاریخ گزارش معتبر نیست.' });
    }
    if (startDate && endDate && endDate < startDate) {
      return res.status(400).json({ success: false, error: 'تاریخ پایان باید بعد از تاریخ شروع باشد.' });
    }

    const dueDateFilter: any = { lt: now };
    if (startDate) dueDateFilter.gte = startDate;
    if (endDate) dueDateFilter.lte = endDate;
    const partFilter = filters.partId
      ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] }
      : {};
    const prisma = getPrismaClient();

    const [orderLines, openMos, completedLateMoRows] = await Promise.all([
      prisma.customerOrderLine.findMany({
        where: {
          requestedDate: dueDateFilter,
          status: { not: 'CANCELLED' },
          order: { documentStatus: 'CONFIRMED', ...(filters.customerName ? { customer: { is: { name: { contains: filters.customerName, mode: 'insensitive' } } } } : {}) },
          ...partFilter,
        },
        include: { part: { select: { partNumber: true, name: true } } },
        take: 5000,
      }),
      prisma.manufacturingOrder.findMany({
        where: {
          scheduledEndDate: dueDateFilter,
          status: { notIn: ['COMPLETED', 'CLOSED', 'CANCELLED'] },
          ...partFilter,
        },
        include: { part: { select: { partNumber: true, name: true } } },
        take: 5000,
      }),
      prisma.manufacturingOrder.findMany({
        where: { status: 'COMPLETED', actualEndDate: { not: null }, scheduledEndDate: dueDateFilter, ...partFilter },
        select: { scheduledEndDate: true, actualEndDate: true },
        take: 5000,
      }),
    ]);

    if (orderLines.length === 0 && openMos.length === 0) {
      const data = getProductionDelayAnalytics(filters);
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', data });
    }

    const completedLateMosCount = completedLateMoRows.filter((mo: any) => mo.actualEndDate && mo.actualEndDate > mo.scheduledEndDate).length;

    const delayed = [
      ...orderLines.flatMap((line: any) => {
        const qty = Math.max(0, Number(line.orderedQty) - Number(line.deliveredQty));
        if (!qty) return [];
        const days = Math.max(1, Math.ceil((now.getTime() - line.requestedDate.getTime()) / 86400000));
        return [{ partCode: line.part?.partNumber || line.partId, partName: line.part?.name || '', quantity: qty, days, section: 'CUSTOMER_ORDER' }];
      }),
      ...openMos.flatMap((mo: any) => {
        const qty = Math.max(0, Number(mo.targetQty) - Number(mo.completedQty) - Number(mo.scrapQty));
        if (!qty) return [];
        const days = Math.max(1, Math.ceil((now.getTime() - mo.scheduledEndDate.getTime()) / 86400000));
        return [{ partCode: mo.part?.partNumber || mo.partId, partName: mo.part?.name || '', quantity: qty, days, section: 'OPEN_MO' }];
      }),
    ];

    const totalDelayedItemsCount = delayed.length;
    const totalDays = delayed.reduce((sum, item) => sum + item.days, 0);
    const maxDelayDays = delayed.reduce((max, item) => Math.max(max, item.days), 0);
    const partGroups = new Map<string, { partCode: string; partName: string; delayedCount: number; maxDelayDays: number; openDelayedQty: number }>();
    delayed.forEach(item => {
      const row = partGroups.get(item.partCode) || { partCode: item.partCode, partName: item.partName, delayedCount: 0, maxDelayDays: 0, openDelayedQty: 0 };
      row.delayedCount += 1;
      row.maxDelayDays = Math.max(row.maxDelayDays, item.days);
      row.openDelayedQty += item.quantity;
      partGroups.set(item.partCode, row);
    });
    const causeItems = delayed.filter(item => true).length;
    const analytics = {
      totalDelayedItemsCount,
      averageDelayDays: totalDelayedItemsCount ? Math.round((totalDays / totalDelayedItemsCount) * 10) / 10 : 0,
      maxDelayDays,
      onTimeDeliveryRatePercent: null,
      customerOrdersDelayedCount: delayed.filter(item => item.section === 'CUSTOMER_ORDER').length,
      openMosDelayedCount: delayed.filter(item => item.section === 'OPEN_MO').length,
      completedLateMosCount,
      lateOperationsCount: null,
      criticalUrgencyCount: delayed.filter(item => item.days > 7).length,
      estimatedPenaltyRiskRials: null,
      causesBreakdown: [{
        causeKey: 'UNASSESSED',
        causeLabelFa: 'علت تأخیر ثبت نشده',
        itemsCount: causeItems,
        percentage: totalDelayedItemsCount ? 100 : 0,
        totalDelayedPieces: delayed.reduce((sum, item) => sum + item.quantity, 0),
        recommendedAction: 'بررسی میدانی و ثبت علت واقعی تأخیر در دستور ساخت یا سفارش',
        badgeColor: 'bg-slate-500/10 text-slate-400 border-slate-500/20',
      }],
      topDelayedParts: Array.from(partGroups.values()).sort((a, b) => b.maxDelayDays - a.maxDelayDays).slice(0, 5).map(row => ({ ...row, primaryCause: 'علت تأخیر ثبت نشده' })),
      notes: [
        'آمار از سفارش‌های تأییدشده و دستورساخت‌های ثبت‌شده در PostgreSQL استخراج شده است.',
        'نرخ تحویل به‌موقع محاسبه نشده؛ مدل فعلی تاریخ واقعی تحویل هر ردیف سفارش را نگهداری نمی‌کند.',
        'ریسک جریمه محاسبه نشده؛ نرخ و قواعد جریمه قرارداد در داده‌های قابل اتکا موجود نیست.',
        'علت تأخیر و تأخیر عملیات فقط پس از ثبت داده‌های علت و زمان‌بندی واقعی عملیات قابل تحلیل است.',
      ],
    };

    res.json({ success: true, source: 'POSTGRESQL_DELAY_ANALYTICS', data: analytics });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در تحلیل شاخص‌های تأخیر تولید' });
  }
});
// 19.12 Inventory Movements
apiRouter.get('/reports/inventory-movements', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackInventoryMovements(filters, { inventoryDocs: inventoryDocsStore });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const where: any = { postingStatus: 'POSTED' };
    if (filters.startDate || filters.endDate) {
      where.transactionDate = {};
      if (filters.startDate) where.transactionDate.gte = new Date(filters.startDate);
      if (filters.endDate) where.transactionDate.lte = new Date(filters.endDate + 'T23:59:59.999Z');
    }
    if (filters.partId) where.partId = filters.partId;
    const prisma = getPrismaClient();
    const rows = await prisma.inventoryTransaction.findMany({
      where,
      include: {
        part: { select: { partNumber: true, name: true } },
        unit: { select: { code: true, symbol: true } },
        warehouse: { select: { code: true, name: true } },
        location: { select: { code: true } },
        document: { include: { targetWarehouse: { select: { code: true, name: true } } } },
        createdByUser: { select: { fullName: true, username: true } },
      },
      orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
      take: 5000,
    });
    if (rows.length === 0) {
      const report = getFallbackInventoryMovements(filters, { inventoryDocs: inventoryDocsStore });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    const data = rows.map((tx: any) => ({
      transactionId: tx.id,
      documentNumber: tx.document?.documentNumber || tx.transactionNumber,
      transactionDate: tx.transactionDate.toISOString(),
      documentType: tx.document?.documentType || tx.transactionType,
      partCode: tx.part?.partNumber || tx.partId,
      partName: tx.part?.name || '',
      quantity: Number(tx.quantitySigned ?? tx.quantity ?? 0),
      unit: tx.unit?.code || tx.unit?.symbol || '—',
      sourceLocation: [tx.warehouse?.name || tx.warehouseId, tx.location?.code].filter(Boolean).join(' / '),
      targetLocation: tx.document?.targetWarehouse?.name || tx.document?.targetWarehouse?.code || tx.document?.referenceNumber || '—',
      ownership: tx.ownership === 'SAPCO_SUPPLIER_OWNED' ? 'امانی ساپکو' : 'ملکی کارخانه',
      operatorOrUser: tx.createdByUser?.fullName || tx.createdByUser?.username || tx.createdByUserId,
      isReversed: Boolean(tx.isReversal || tx.document?.isReversed),
    }));
    res.json({
      success: true,
      meta: {
        reportTitle: 'گزارش تحلیلی گردش اسناد و کاردکس جابجایی موجودی‌ها',
        generatedAt: new Date().toISOString(),
        generatedBy: 'سیستم',
        appliedFilters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])),
        totalRecordsCount: data.length,
      },
      data,
      source: 'POSTGRESQL_INVENTORY_TRANSACTION_LEDGER',
      truncated: rows.length === 5000,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش گردش اسناد انبار' });
  }
});

apiRouter.get('/reports/inventory-reconciliation', (req: Request, res: Response) => {
  try {
    const filters = extractReportFilters(req);
    const report = getFallbackInventoryReconciliation(filters, {
      parts: partsStore,
      inventoryDocs: inventoryDocsStore,
      reservations: reservationsStore,
    });
    res.json({ success: true, ...report });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش انبارگردانی' });
  }
});

// 19.14 Coil & Sheet Stock Inventory
apiRouter.get('/reports/coil-inventory', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackCoilInventory(filters, {
        physicalCoils: physicalCoilsStore,
        contracts: contractsStore,
      });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const where: any = {};
    if (filters.startDate || filters.endDate) {
      where.receiptDate = {};
      if (filters.startDate) where.receiptDate.gte = new Date(filters.startDate);
      if (filters.endDate) where.receiptDate.lte = new Date(filters.endDate + 'T23:59:59.999Z');
    }
    if (filters.partId) where.partId = filters.partId;
    const prisma = getPrismaClient();
    const coils = await prisma.physicalCoil.findMany({
      where,
      include: {
        material: { select: { code: true, grade: true } },
        warehouse: { select: { name: true } },
        warehouseLocation: { select: { code: true } },
        contractAllocations: { include: { contract: { select: { contractNumber: true } } } },
      },
      orderBy: [{ receiptDate: 'desc' }, { createdAt: 'desc' }],
      take: 5000,
    });
    if (coils.length === 0) {
      const report = getFallbackCoilInventory(filters, {
        physicalCoils: physicalCoilsStore,
        contracts: contractsStore,
      });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    const data = coils.map((coil: any) => {
      const received = Number(coil.originalWeightKg || 0);
      const remaining = Number(coil.remainingWeightKg || 0);
      const consumed = Math.max(0, received - remaining);
      const status = coil.qualityStatus === 'QUARANTINE' || coil.qualityStatus === 'QUALITY_BLOCKED' || coil.physicalStatus === 'BLOCKED'
        ? 'BLOCKED'
        : remaining <= 0 ? 'CONSUMED' : remaining < received ? 'PARTIAL' : 'FULL';
      return {
        coilId: coil.id,
        coilNumber: coil.coilId,
        materialCode: coil.material?.code || coil.partId || '—',
        materialGrade: coil.material?.grade || '—',
        thicknessMm: Number(coil.thicknessMm || 0),
        widthMm: Number(coil.widthMm || 0),
        receivedWeightKg: received,
        consumedWeightKg: consumed,
        remainingWeightKg: remaining,
        warehouseLocation: [coil.warehouse?.name, coil.warehouseLocation?.code].filter(Boolean).join(' / '),
        ownership: coil.ownership === 'SAPCO_SUPPLIER_OWNED' ? 'SAPCO_CONSIGNMENT' : 'FACTORY_OWNED',
        contractNumber: coil.contractAllocations?.map((a: any) => a.contract?.contractNumber).filter(Boolean).join(', ') || '—',
        heatNumber: coil.heatNumber || '—',
        packingNumber: coil.coilPackNumber,
        status,
        receiptDate: coil.receiptDate.toISOString(),
      };
    }).filter((row: any) => !filters.status || filters.status === 'ALL' || row.status === filters.status);
    res.json({
      success: true,
      meta: {
        reportTitle: 'موجودی رول‌ها و کویل‌های ماده اولیه',
        generatedAt: new Date().toISOString(),
        generatedBy: 'سیستم',
        appliedFilters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])),
        totalRecordsCount: data.length,
      },
      data,
      source: 'POSTGRESQL_PHYSICAL_COILS',
      truncated: coils.length === 5000,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش رول‌ها و کویل‌ها' });
  }
});

apiRouter.get('/reports/lot-consumption', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackLotConsumption(filters, {
        coilIssueRecords: coilIssueRecordsStore,
        inventoryDocs: inventoryDocsStore,
        physicalCoils: physicalCoilsStore,
        parts: partsStore,
      });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }
    const filters = extractReportFilters(req);
    const where: any = { issuedWeightKg: { gt: 0 } };
    if (filters.startDate || filters.endDate) {
      where.issuedAt = {};
      if (filters.startDate) where.issuedAt.gte = new Date(filters.startDate);
      if (filters.endDate) where.issuedAt.lte = new Date(filters.endDate + 'T23:59:59.999Z');
    }
    const prisma = getPrismaClient();
    const records = await prisma.coilIssueReturnRecord.findMany({
      where,
      include: {
        coil: {
          include: { material: { select: { grade: true } } },
        },
        productionOperation: {
          include: {
            operation: { select: { code: true, name: true } },
            plannedMachine: { select: { code: true, name: true } },
          },
        },
      },
      orderBy: [{ issuedAt: 'desc' }],
      take: 5000,
    });
    if (records.length === 0) {
      const report = getFallbackLotConsumption(filters, {
        coilIssueRecords: coilIssueRecordsStore,
        inventoryDocs: inventoryDocsStore,
        physicalCoils: physicalCoilsStore,
        parts: partsStore,
      });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }
    const moIds = [...new Set(records.map((r: any) => r.manufacturingOrderId).filter((id: any) => Boolean(id)))];
    const opIds = [...new Set(records.map((r: any) => r.productionOperationId).filter((id: any) => Boolean(id)))];
    const [mos, opReports] = await Promise.all([
      moIds.length
        ? prisma.manufacturingOrder.findMany({ where: { id: { in: moIds } }, include: { part: { select: { partNumber: true, name: true } } } })
        : Promise.resolve([]),
      opIds.length || moIds.length
        ? prisma.productionReport.findMany({
            where: {
              postingStatus: 'POSTED',
              OR: [
                ...(opIds.length ? [{ productionOperationId: { in: opIds } }] : []),
                ...(moIds.length ? [{ manufacturingOrderId: { in: moIds } }] : []),
              ],
            },
            include: {
              machine: { select: { code: true, name: true } },
              operatorUser: { select: { fullName: true } },
            },
            orderBy: [{ reportDate: 'asc' }],
            take: 10000,
          })
        : Promise.resolve([]),
    ]);
    const moMap = new Map(mos.map((mo: any) => [mo.id, mo]));
    const reportsByOpId = new Map<string, any[]>();
    const totalWeightByOpId = new Map<string, number>();
    for (const rep of opReports) {
      const list = reportsByOpId.get(rep.productionOperationId) || [];
      list.push(rep);
      reportsByOpId.set(rep.productionOperationId, list);
    }
    for (const r of records) {
      if (!r.productionOperationId) continue;
      totalWeightByOpId.set(
        r.productionOperationId,
        (totalWeightByOpId.get(r.productionOperationId) || 0) + Number(r.issuedWeightKg || 0),
      );
    }
    const data = records.map((record: any) => {
      const mo: any = moMap.get(record.manufacturingOrderId);
      const consumed = Number(record.consumedWeightKg || 0);
      const scrap = Number(record.varianceWeightKg || 0);
      const opReportsList = record.productionOperationId ? reportsByOpId.get(record.productionOperationId) || [] : [];
      const opTotalGood = opReportsList.reduce((sum: number, rep: any) => sum + Number(rep.goodQuantity || 0), 0);
      const opTotalIssued = record.productionOperationId ? totalWeightByOpId.get(record.productionOperationId) || 0 : 0;
      const shareRatio = opTotalIssued > 0 ? Number(record.issuedWeightKg || 0) / opTotalIssued : 1;
      const piecesProduced = Math.round(opTotalGood * shareRatio * 1000) / 1000;
      const machineNames = [
        ...new Set(
          opReportsList
            .map((rep: any) => (rep.machine ? `${rep.machine.code} - ${rep.machine.name}` : ''))
            .filter(Boolean),
        ),
      ];
      const operatorNames = [
        ...new Set(opReportsList.map((rep: any) => rep.operatorUser?.fullName || '').filter(Boolean)),
      ];
      const destinationMachine =
        machineNames.length > 0
          ? machineNames.join(' / ')
          : record.productionOperation?.plannedMachine
            ? `${record.productionOperation.plannedMachine.code} - ${record.productionOperation.plannedMachine.name}`
            : 'ثبت نشده';
      return {
        issueDocumentNumber: record.documentNumber,
        issueDate: record.issuedAt.toISOString(),
        coilNumber: record.coil?.coilId || record.coilId,
        heatNumber: record.coil?.heatNumber || '—',
        materialGrade: record.coil?.material?.grade || '—',
        thicknessMm: Number(record.coil?.thicknessMm || 0),
        consumedKg: consumed,
        destinationMachine,
        operationStep: record.productionOperation?.stepNumber || null,
        operationName: record.productionOperation?.operation?.name || 'ثبت نشده',
        targetMoNumber: mo?.moNumber || record.manufacturingOrderId || '—',
        targetPartCode: mo?.part?.partNumber || '—',
        targetPartName: mo?.part?.name || '—',
        piecesProduced,
        scrapKg: scrap,
        scrapPercent: consumed + scrap > 0 ? Math.round((scrap / (consumed + scrap)) * 10000) / 100 : 0,
        operatorName: operatorNames.length > 0 ? operatorNames.join(' / ') : 'ثبت نشده',
      };
    }).filter((row: any) => !filters.partId || row.targetPartCode === filters.partId || row.targetMoNumber === filters.partId);
    res.json({
      success: true,
      meta: {
        reportTitle: 'ردیابی مصرف رول/لوت پای پرس‌ها',
        generatedAt: new Date().toISOString(),
        generatedBy: 'سیستم',
        appliedFilters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])),
        totalRecordsCount: data.length,
      },
      data,
      source: 'POSTGRESQL_COIL_ISSUE_RETURN_RECORDS',
      truncated: records.length === 5000,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش مصرف لوت و کویل' });
  }
});

// 19.16 Supplier Material Matrix — contract lots and posted inventory ledger only.
apiRouter.get('/reports/supplier-matrix', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      const filters = extractReportFilters(req);
      const report = getFallbackSupplierMatrix(filters, { physicalCoils: physicalCoilsStore });
      return res.json({ success: true, source: 'IN_MEMORY_RELATIONAL_PARITY', ...report });
    }

    const filters = extractReportFilters(req);
    const startDate = filters.startDate ? new Date(filters.startDate) : undefined;
    const endDate = filters.endDate ? new Date(filters.endDate + 'T23:59:59.999Z') : new Date();
    if ((startDate && Number.isNaN(startDate.getTime())) || Number.isNaN(endDate.getTime())) {
      return res.status(400).json({ success: false, error: 'بازه تاریخ گزارش معتبر نیست.' });
    }
    if (startDate && endDate < startDate) {
      return res.status(400).json({ success: false, error: 'تاریخ پایان باید بعد از تاریخ شروع باشد.' });
    }

    const prisma = getPrismaClient();
    const lots = await prisma.materialLot.findMany({
      where: {
        supplierContractId: { not: null },
        ...(filters.partId ? {
          OR: [
            { partId: filters.partId },
            { part: { is: { partNumber: filters.partId } } },
          ],
        } : {}),
      },
      include: {
        material: { select: { grade: true } },
        transactions: {
          where: { postingStatus: 'POSTED', transactionDate: { lte: endDate } },
          select: {
            transactionDate: true,
            transactionType: true,
            ownership: true,
            weightKgSigned: true,
          },
          orderBy: { transactionDate: 'asc' },
        },
      },
      orderBy: [{ receivedDate: 'asc' }, { lotNumber: 'asc' }],
    });

    if (lots.length === 0) {
      const report = getFallbackSupplierMatrix(filters, { physicalCoils: physicalCoilsStore });
      return res.json({ success: true, source: 'POSTGRESQL_SNAPSHOT_PARITY', ...report });
    }

    const grouped = new Map<string, {
      grade: string;
      thicknessMm: number;
      openingBalanceKg: number;
      financialReceivedKg: number;
      consignmentReceivedKg: number;
      totalConsumptionKg: number;
      otherMovementKg: number;
      closingBalanceKg: number;
      lotIds: Set<string>;
    }>();

    for (const lot of lots as any[]) {
      const grade = lot.material?.grade;
      if (!grade) continue;
      const thicknessMm = Number(lot.thicknessMm);
      const key = `${grade}|${thicknessMm}`;
      const row = grouped.get(key) || {
        grade,
        thicknessMm,
        openingBalanceKg: 0,
        financialReceivedKg: 0,
        consignmentReceivedKg: 0,
        totalConsumptionKg: 0,
        otherMovementKg: 0,
        closingBalanceKg: 0,
        lotIds: new Set<string>(),
      };
      row.lotIds.add(lot.id);

      for (const tx of lot.transactions) {
        const signedKg = Number(tx.weightKgSigned || 0);
        const beforePeriod = Boolean(startDate && tx.transactionDate < startDate);
        const inPeriod = (!startDate || tx.transactionDate >= startDate) && tx.transactionDate <= endDate;

        if (beforePeriod) {
          row.openingBalanceKg += signedKg;
          row.closingBalanceKg += signedKg;
          continue;
        }
        if (!inPeriod) continue;

        if (tx.transactionType === 'INBOUND' && signedKg > 0) {
          if (tx.ownership === 'SAPCO_SUPPLIER_OWNED') row.consignmentReceivedKg += signedKg;
          else if (tx.ownership === 'COMPANY_OWNED') row.financialReceivedKg += signedKg;
          else row.otherMovementKg += signedKg;
        } else if (signedKg < 0 && tx.transactionType === 'OUTBOUND') {
          row.totalConsumptionKg += Math.abs(signedKg);
        } else {
          // Transfers, adjustments, and non-company/non-SAPCO receipts are not financial receipts or consumption.
          row.otherMovementKg += signedKg;
        }
        row.closingBalanceKg += signedKg;
      }

      grouped.set(key, row);
    }

    const data = [...grouped.values()].map(row => {
      const openingBalanceKg = Number(row.openingBalanceKg.toFixed(3));
      const financialReceivedKg = Number(row.financialReceivedKg.toFixed(3));
      const consignmentReceivedKg = Number(row.consignmentReceivedKg.toFixed(3));
      const totalConsumptionKg = Number(row.totalConsumptionKg.toFixed(3));
      const otherMovementKg = Number(row.otherMovementKg.toFixed(3));
      const closingBalanceKg = Number(row.closingBalanceKg.toFixed(3));
      const expectedClosing = openingBalanceKg + financialReceivedKg + consignmentReceivedKg - totalConsumptionKg + otherMovementKg;
      const variance = closingBalanceKg - expectedClosing;
      return {
        grade: row.grade,
        thicknessMm: row.thicknessMm,
        openingBalanceKg,
        financialReceivedKg,
        consignmentReceivedKg,
        totalConsumptionKg,
        otherMovementKg,
        closingBalanceKg,
        totalCoilsCount: row.lotIds.size,
        status: Math.abs(variance) <= 0.01 ? 'BALANCED' : variance < 0 ? 'DEFICIT' : 'SURPLUS',
      };
    }).sort((a, b) => a.grade.localeCompare(b.grade) || a.thicknessMm - b.thicknessMm);

    res.json({
      success: true,
      source: 'POSTGRESQL_MATERIAL_LOTS_AND_POSTED_INVENTORY_TRANSACTIONS',
      meta: {
        reportTitle: 'ماتریس حساب مواد تأمین‌کننده (گرید × ضخامت)',
        generatedAt: new Date().toISOString(),
        totalRecordsCount: data.length,
        appliedFilters: filters,
        period: { startDate: startDate?.toISOString() || null, endDate: endDate.toISOString() },
        note: 'مانده افتتاحیه و گردش دوره از کاردکس قطعی اقلام دارای قرارداد محاسبه می‌شود. مصرف فقط خروجی مستقیم OUTBOUND است؛ انتقال و تعدیلات در سایر گردش‌ها ثبت می‌شوند و مصرف محسوب نمی‌شوند. وضعیت کسری/مازاد پس از لحاظ تمام گردش‌های ثبت‌شده محاسبه می‌شود.',
      },
      data,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در گزارش ماتریس مواد تأمین‌کننده' });
  }
});

// =========================================================================
// 19.17 UNIVERSAL GLOBAL SEARCH (Search across all modules & entities)
// =========================================================================
apiRouter.get('/search', (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || '');
    const limit = Number(req.query.limit) || 6;
    const result = executeGlobalSearch(q, limit);
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در جستجوی سراسری' });
  }
});

// =========================================================================
// 20. FACTORY AI COMMAND ASSISTANT (LOCAL NLP / GEMINI)
// =========================================================================

apiRouter.post('/ai/command', async (req: Request, res: Response) => {
  try {
    const { prompt, settings } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ success: false, error: 'متن دستور هوش مصنوعی الزامی است.' });
    }

    const currentParts = partsStore.length > 0 ? partsStore : INITIAL_PARTS;
    const aiResult = await executeAiCommand(prompt, settings || { provider: 'LOCAL_NLP' }, currentParts, WAREHOUSES_LIST);

    return res.json({ success: true, data: aiResult });
  } catch (error) {
    console.error('Error executing AI command:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای دستور هوش مصنوعی',
    });
  }
});

apiRouter.post('/ai/ping', async (_req: Request, res: Response) => {
  return res.json({ success: true, message: 'موتور پردازشگر هوشمند کارخانه آماده است.' });
});

// =========================================================================
// 20. MATERIAL REQUIREMENTS PLANNING (MRP) & PREDICTIVE STOCK NETTING
// =========================================================================

// 20.1 Run full MRP calculation (Read-only explosion over open demand)
async function resolveMrpRuntimeSnapshot() {
  if (!isDatabaseUrlConfigured()) return undefined;
  return loadMrpRuntimeSnapshotFromDb(getPrismaClient(), {
    mapDbDocumentToInventoryDocument,
    fallbackParts: partsStore,
    fallbackRoutings: routingsStore,
    fallbackCoils: coilsStore,
    fallbackBoms: getAllBoms(),
  });
}

function formatSafeMrpErrorMessage(error: unknown, fallbackMessage: string): string {
  if (error instanceof MrpValidationError) {
    return error.message;
  }
  const rawMessage = error instanceof Error ? error.message : String(error || '');
  if (
    isMissingRelationError(error) ||
    /does not exist in the current database/i.test(rawMessage)
  ) {
    console.error('[KPIMS MRP Schema Error]', error);
    return 'ساختار برخی جداول پایگاه داده MRP هنوز به‌روزرسانی نشده است. لطفاً وضعیت پایگاه داده را بررسی کنید.';
  }
  if (/Invalid\s+`?prisma\.|\/app\/|\n/i.test(rawMessage)) {
    console.error('[KPIMS MRP Internal Error]', error);
    return fallbackMessage;
  }
  return rawMessage || fallbackMessage;
}

apiRouter.get('/mrp/run', async (req: Request, res: Response) => {
  try {
    const horizonDays = parseStrictHorizonDays(req.query.horizonDays);
    const rawGrowth =
      req.query.demandGrowthPercent !== undefined
        ? req.query.demandGrowthPercent
        : req.query.growth;
    const demandGrowthPercent = parseStrictDemandGrowthPercent(rawGrowth, { defaultValue: 0 });
    const referenceDate = parseStrictReferenceDate(req.query.referenceDate);
    const includeWip = req.query.includeWip !== 'false';
    const includeConsignment = req.query.includeConsignment !== 'false';
    const partIds =
      typeof req.query.partIds === 'string' && req.query.partIds.trim() !== ''
        ? req.query.partIds.split(',').map(s => s.trim()).filter(Boolean)
        : undefined;

    const runtimeSnapshot = await resolveMrpRuntimeSnapshot();
    const result = runFullMrp({
      partIds,
      horizonDays,
      demandGrowthPercent,
      includeWip,
      includeConsignment,
      referenceDate,
      runtimeSnapshot,
    });

    res.json({ success: true, data: result });
  } catch (error) {
    const status = error instanceof MrpValidationError ? error.statusCode : 500;
    const msg = formatSafeMrpErrorMessage(error, 'خطا در اجرای محاسبات MRP');
    res.status(status).json({ success: false, error: msg });
  }
});

apiRouter.post('/mrp/run', async (req: Request, res: Response) => {
  try {
    const { horizonDays, demandGrowthPercent, includeWip, includeConsignment, partIds, referenceDate } =
      req.body || {};
    const validatedHorizon = parseStrictHorizonDays(horizonDays);
    const validatedGrowth = parseStrictDemandGrowthPercent(demandGrowthPercent, { defaultValue: 0 });
    const validatedRefDate = parseStrictReferenceDate(referenceDate);

    const runtimeSnapshot = await resolveMrpRuntimeSnapshot();
    const result = runFullMrp({
      partIds: Array.isArray(partIds) ? partIds : undefined,
      horizonDays: validatedHorizon,
      demandGrowthPercent: validatedGrowth,
      includeWip,
      includeConsignment,
      referenceDate: validatedRefDate,
      runtimeSnapshot,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    const status = error instanceof MrpValidationError ? error.statusCode : 500;
    const msg = formatSafeMrpErrorMessage(error, 'خطا در محاسبه MRP');
    res.status(status).json({ success: false, error: msg });
  }
});

// 20.2 What-If MRP Simulation
apiRouter.post('/mrp/simulate', async (req: Request, res: Response) => {
  try {
    const { demandGrowthPercent, horizonDays, includeWip, includeConsignment, referenceDate } =
      req.body || {};
    const validatedHorizon = parseStrictHorizonDays(horizonDays, { defaultValue: 30 }) ?? 30;
    const validatedGrowth = parseStrictDemandGrowthPercent(demandGrowthPercent, { defaultValue: 0 });
    const validatedRefDate = parseStrictReferenceDate(referenceDate);

    const runtimeSnapshot = await resolveMrpRuntimeSnapshot();
    const result = runFullMrp({
      demandGrowthPercent: validatedGrowth,
      horizonDays: validatedHorizon,
      includeWip: includeWip ?? true,
      includeConsignment: includeConsignment ?? true,
      referenceDate: validatedRefDate,
      runtimeSnapshot,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    const status = error instanceof MrpValidationError ? error.statusCode : 500;
    const msg = formatSafeMrpErrorMessage(error, 'خطا در شبیه‌سازی سناریوی تقاضا');
    res.status(status).json({ success: false, error: msg });
  }
});

// 20.3 List open Manufacturing Orders for Pre-Issue Check
apiRouter.get('/mrp/mos', async (_req: Request, res: Response) => {
  try {
    const sourceMos = isDatabaseUrlConfigured() ? await listManufacturingOrdersDb() : manufacturingOrdersStore;
    const mos = sourceMos.map(m => ({
      id: m.id,
      moNumber: m.moNumber,
      partId: m.partId,
      partCode: m.partCode,
      partName: m.partName,
      targetQuantity: m.targetQuantity,
      completedQuantity: m.completedQuantity,
      status: m.status,
      dueDate: m.dueDate,
    }));
    res.json({ success: true, count: mos.length, data: mos });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: formatSafeMrpErrorMessage(error, 'خطا در دریافت لیست دستور کارها'),
    });
  }
});

// 20.4 Pre-Issue Check for a single MO
apiRouter.get('/mrp/mos/:id/check', async (req: Request, res: Response) => {
  try {
    const runtimeSnapshot = await resolveMrpRuntimeSnapshot();
    const check = checkMoMaterialAvailability(req.params.id, runtimeSnapshot);
    if (!check) {
      return res.status(404).json({ success: false, error: 'دستور کار مورد نظر یافت نشد' });
    }
    res.json({ success: true, data: check });
  } catch (error) {
    const status = error instanceof MrpValidationError ? error.statusCode : 500;
    res.status(status).json({
      success: false,
      error: formatSafeMrpErrorMessage(error, 'خطا در بررسی مواد دستور کار'),
    });
  }
});

// 20.5 Auto-Reserve materials for an MO from ATP
apiRouter.post('/mrp/mos/:id/reserve', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const outcome = await autoReserveMoMaterialsInDbTransaction(getPrismaClient(), req.params.id, {
        fallbackBoms: getAllBoms(),
        user: {
          uid: typeof req.body?.createdByUserId === 'string' ? req.body.createdByUserId : 'MRP-AUTO-RESERVE',
          displayName: 'رزرو خودکار MRP',
        },
      });
      if (!outcome.success) {
        return res.status(outcome.statusCode || 409).json({
          success: false,
          errorCode: outcome.errorCode,
          error: outcome.error,
        });
      }
      return res.json({
        success: true,
        source: 'POSTGRESQL_MRP_RESERVATIONS',
        message: 'رزرو خودکار مواد در پایگاه داده با موفقیت انجام شد.',
        data: outcome.data,
      });
    }

    const result = autoReserveMoMaterials(req.params.id);
    await persistInventoryAppState();
    res.json({ success: true, message: 'رزرو خودکار مواد با موفقیت انجام شد.', data: result });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: formatSafeMrpErrorMessage(error, 'خطا در رزرو خودکار مواد'),
    });
  }
});

// 20.6 MRP Purchase Requisitions (PR) — PostgreSQL Relational Endpoints + Offline Fallback
function extractPrActorContext(req: Request): PrActorContext {
  const roleHeader = req.header('x-kpims-role') || req.body?.userRole || req.body?.user?.role || null;
  const userIdHeader = req.header('x-kpims-user-id') || req.body?.user?.uid || req.body?.requestedByUserId || null;
  const userNameHeader =
    req.header('x-kpims-user-name') ||
    req.body?.user?.displayName ||
    req.body?.requestedByName ||
    req.body?.requestedBy ||
    null;
  return {
    role: roleHeader ? String(roleHeader).trim().toUpperCase() : null,
    userId: userIdHeader ? String(userIdHeader).trim() : null,
    userName: userNameHeader ? String(userNameHeader).trim() : null,
    ipAddress: req.ip || null,
    userAgent: req.header('user-agent') || null,
  };
}

function sendPrServiceError(res: Response, error: unknown, fallbackMessage: string) {
  if (error instanceof PurchaseRequisitionError) {
    return res.status(error.statusCode).json({
      ok: false,
      success: false,
      errorCode: error.code,
      error: error.message,
      ...(error.details ? { details: error.details } : {}),
    });
  }
  return res.status(500).json({
    ok: false,
    success: false,
    errorCode: isMissingRelationError(error) ? 'PR_SCHEMA_PENDING' : 'PR_INTERNAL_ERROR',
    error: formatSafeMrpErrorMessage(error, fallbackMessage),
  });
}

apiRouter.get('/mrp/purchase-requisitions', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const actor = extractPrActorContext(req);
      const statusRaw = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : undefined;
      const partIdRaw = typeof req.query.partId === 'string' ? req.query.partId.trim() : undefined;
      const mrpRunRefRaw = typeof req.query.mrpRunRef === 'string' ? req.query.mrpRunRef.trim() : undefined;
      const limitRaw = typeof req.query.limit === 'string' && req.query.limit.trim() ? Number(req.query.limit) : undefined;
      const offsetRaw = typeof req.query.offset === 'string' && req.query.offset.trim() ? Number(req.query.offset) : undefined;

      const rows = await listPurchaseRequisitions(
        {
          status: statusRaw as PurchaseRequisitionStatus | undefined,
          partId: partIdRaw,
          mrpRunRef: mrpRunRefRaw,
          limit: limitRaw,
          offset: offsetRaw,
        },
        actor
      );
      return res.json({
        ok: true,
        success: true,
        count: rows.length,
        data: rows,
      });
    }

    return res.json({
      ok: true,
      success: true,
      count: mrpPurchaseRequisitionsStore.length,
      data: mrpPurchaseRequisitionsStore,
    });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در دریافت فهرست درخواست‌های خرید (PR)');
  }
});

apiRouter.get('/mrp/purchase-requisitions/:id', async (req: Request, res: Response) => {
  try {
    const key = decodeURIComponent(req.params.id);
    if (isDatabaseUrlConfigured()) {
      const actor = extractPrActorContext(req);
      const pr = await getPurchaseRequisitionByIdOrNumber(key, actor);
      if (!pr) {
        return res.status(404).json({
          ok: false,
          success: false,
          errorCode: 'PR_NOT_FOUND',
          error: `درخواست خرید «${key}» یافت نشد.`,
        });
      }
      return res.json({
        ok: true,
        success: true,
        data: pr,
      });
    }

    const found = mrpPurchaseRequisitionsStore.find(p => p.id === key || p.prNumber === key);
    if (!found) {
      return res.status(404).json({
        ok: false,
        success: false,
        errorCode: 'PR_NOT_FOUND',
        error: 'درخواست خرید یافت نشد.',
      });
    }
    return res.json({ ok: true, success: true, data: found });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در مشاهده جزئیات درخواست خرید (PR)');
  }
});

apiRouter.get('/mrp/purchase-requisitions/:id/receipts', async (req: Request, res: Response) => {
  try {
    const key = decodeURIComponent(req.params.id);
    if (isDatabaseUrlConfigured()) {
      const actor = extractPrActorContext(req);
      const pr = await getPurchaseRequisitionByIdOrNumber(key, actor);
      if (!pr) {
        return res.status(404).json({
          ok: false,
          success: false,
          errorCode: 'PR_NOT_FOUND',
          error: `درخواست خرید «${key}» یافت نشد.`,
        });
      }
      return res.json({
        ok: true,
        success: true,
        data: {
          requisitionId: pr.id,
          prNumber: pr.prNumber,
          status: pr.status,
          version: pr.version,
          lines: pr.lines.map(l => ({
            lineId: l.id,
            lineNumber: l.lineNumber,
            partId: l.partId,
            partCode: l.partCode,
            partName: l.partName,
            unitCode: l.unitCode,
            requestedQty: l.requestedQty,
            receivedQty: l.receivedQty,
            activeReceivedQty: l.activeReceivedQty,
            acceptedQty: l.acceptedQty,
            quarantinedQty: l.quarantinedQty,
            rejectedQty: l.rejectedQty,
            scrapQty: l.scrapQty,
            reversedOrReturnedQty: l.reversedOrReturnedQty,
            remainingSupplyNeedQty: l.remainingSupplyNeedQty,
            effectiveQualityStatus: l.effectiveQualityStatus,
            receiptLinks: l.receiptLinks || [],
          })),
        },
      });
    }

    const found = mrpPurchaseRequisitionsStore.find(p => p.id === key || p.prNumber === key);
    if (!found) {
      return res.status(404).json({ ok: false, success: false, errorCode: 'PR_NOT_FOUND', error: 'درخواست خرید یافت نشد.' });
    }
    return res.json({ ok: true, success: true, data: { requisitionId: found.id, prNumber: found.prNumber, status: found.status, lines: [] } });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در دریافت وضعیت رسیدهای درخواست خرید');
  }
});

apiRouter.post('/mrp/purchase-requisitions', async (req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      const actor = extractPrActorContext(req);
      const idempotencyKey =
        String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;
      const body = { ...(req.body || {}) };
      if (idempotencyKey && !body.idempotencyKey) {
        body.idempotencyKey = idempotencyKey;
      }

      // If caller submitted flat legacy shape { materialCode, quantity, unit }, resolve Part+Unit strictly in DB
      if (!Array.isArray(body.lines) && body.materialCode && body.quantity !== undefined) {
        const prisma = getPrismaClient();
        const code = String(body.materialCode).trim();
        const part = await prisma.part.findFirst({
          where: { OR: [{ partNumber: code }, { id: code }], active: true },
          include: { unit: true },
        });
        if (!part) {
          return res.status(404).json({
            ok: false,
            success: false,
            errorCode: 'PR_PART_NOT_FOUND',
            error: `قطعه یا ماده اولیه «${code}» در اطلاعات پایه یافت نشد.`,
          });
        }
        const unitCodeInput = body.unit ? String(body.unit).trim() : part.unit?.code;
        const unitRow = unitCodeInput
          ? await prisma.unitOfMeasure.findFirst({
              where: { OR: [{ code: unitCodeInput }, { id: unitCodeInput }], active: true },
            })
          : part.unit;
        if (!unitRow) {
          return res.status(400).json({
            ok: false,
            success: false,
            errorCode: 'PR_UNIT_NOT_FOUND',
            error: `واحد سنجش معتبر برای قطعه «${code}» یافت نشد.`,
          });
        }
        body.lines = [
          {
            partId: part.id,
            unitId: unitRow.id,
            requestedQty: String(body.quantity),
            requiredDate: body.requiredDate || new Date().toISOString(),
            supplySource: body.supplySource || 'MARKET_PURCHASE',
            materialContractId: body.materialContractId || null,
            notes: body.notes || null,
          },
        ];
        delete body.materialCode;
        delete body.materialName;
        delete body.materialGrade;
        delete body.quantity;
        delete body.unit;
        delete body.requestedBy;
      }

      const result = await createPurchaseRequisition(body, actor);
      return res.status(result.idempotentReplay ? 200 : 201).json({
        ok: true,
        success: true,
        idempotentReplay: result.idempotentReplay,
        message: result.idempotentReplay
          ? `درخواست تکراری برای درخواست خرید «${result.requisition.prNumber}» به صورت ایمن بازپخش شد.`
          : `درخواست خرید «${result.requisition.prNumber}» با موفقیت در PostgreSQL ثبت شد.`,
        data: result.requisition,
      });
    }

    const { prNumber, materialCode, materialName, materialGrade, quantity, unit, notes, requestedBy } = req.body || {};
    const numQty = Number(quantity) || 0;
    if (!materialCode || !materialName || numQty <= 0) {
      return res.status(400).json({
        success: false,
        error: 'کد ماده، عنوان ماده و مقدار مثبت برای صدور درخواست خرید (PR) الزامی هستند.',
      });
    }

    const finalPrNumber =
      (prNumber && String(prNumber).trim()) ||
      `PR-1404-${Math.floor(1000 + Math.random() * 8999)}`;

    const existing = mrpPurchaseRequisitionsStore.find(
      p => p.prNumber === finalPrNumber || (p.materialCode === materialCode && p.status === 'OPEN')
    );

    const nowIso = new Date().toISOString();
    const record: MrpPurchaseRequisition = existing
      ? {
          ...existing,
          quantity: numQty,
          unit: unit || existing.unit,
          materialGrade: materialGrade || existing.materialGrade,
          notes: notes || existing.notes,
        }
      : {
          id: `PR-${Date.now()}`,
          prNumber: finalPrNumber,
          materialCode: String(materialCode),
          materialName: String(materialName),
          materialGrade: materialGrade ? String(materialGrade) : undefined,
          quantity: numQty,
          unit: unit || 'KG',
          status: 'OPEN',
          requestedBy: requestedBy || 'برنامه‌ریز تولید و MRP',
          createdAt: nowIso,
          createdAtFa: formatToJalali(new Date()),
          notes: notes || 'صادره از موازنه کسری مواد (MRP)',
        };

    if (!existing) {
      mrpPurchaseRequisitionsStore.unshift(record);
    } else {
      Object.assign(existing, record);
    }

    auditLogsStore.unshift({
      id: `AUD-PR-${Date.now()}`,
      action: 'ISSUE_PR',
      entityName: 'PURCHASE_REQUISITION',
      entityId: record.id,
      user: { uid: 'USR-ADMIN', displayName: record.requestedBy },
      details: `صدور درخواست خرید ${record.prNumber} برای ${record.materialCode} به مقدار ${record.quantity} ${record.unit}`,
      timestamp: nowIso,
    });

    await persistInventoryAppState();
    return res.status(201).json({
      success: true,
      message: `درخواست خرید ${record.prNumber} با موفقیت ثبت و ذخیره شد.`,
      data: record,
    });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در صدور درخواست خرید (PR)');
  }
});

apiRouter.patch('/mrp/purchase-requisitions/:id', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      return res.status(503).json({
        ok: false,
        success: false,
        errorCode: 'PR_DATABASE_UNAVAILABLE',
        error: 'ویرایش درخواست خرید فقط در حالت پایگاه داده PostgreSQL پشتیبانی می‌شود.',
      });
    }
    const actor = extractPrActorContext(req);
    const key = decodeURIComponent(req.params.id);
    const updatedPr = await updatePurchaseRequisition(key, req.body || {}, actor);
    return res.json({
      ok: true,
      success: true,
      message: `درخواست خرید «${updatedPr.prNumber}» با موفقیت به‌روزرسانی شد.`,
      data: updatedPr,
    });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در ویرایش درخواست خرید (PR)');
  }
});

apiRouter.post('/mrp/purchase-requisitions/:id/approve', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      return res.status(503).json({
        ok: false,
        success: false,
        errorCode: 'PR_DATABASE_UNAVAILABLE',
        error: 'تأیید درخواست خرید فقط در حالت پایگاه داده PostgreSQL پشتیبانی می‌شود.',
      });
    }
    const actor = extractPrActorContext(req);
    const key = decodeURIComponent(req.params.id);
    const updatedPr = await approvePurchaseRequisition(key, req.body || {}, actor);
    return res.json({
      ok: true,
      success: true,
      message: `درخواست خرید «${updatedPr.prNumber}» با موفقیت تأیید شد.`,
      data: updatedPr,
    });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در تأیید درخواست خرید (PR)');
  }
});

apiRouter.post('/mrp/purchase-requisitions/:id/order', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      return res.status(503).json({
        ok: false,
        success: false,
        errorCode: 'PR_DATABASE_UNAVAILABLE',
        error: 'سفارش‌گذاری درخواست خرید فقط در حالت پایگاه داده PostgreSQL پشتیبانی می‌شود.',
      });
    }
    const actor = extractPrActorContext(req);
    const key = decodeURIComponent(req.params.id);
    const updatedPr = await markPurchaseRequisitionOrdered(key, req.body || {}, actor);
    return res.json({
      ok: true,
      success: true,
      message: `درخواست خرید «${updatedPr.prNumber}» به وضعیت سفارش‌گذاری‌شده تغییر یافت.`,
      data: updatedPr,
    });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در ثبت سفارش درخواست خرید (PR)');
  }
});

apiRouter.post('/mrp/purchase-requisitions/:id/cancel', async (req: Request, res: Response) => {
  try {
    const key = decodeURIComponent(req.params.id);
    if (isDatabaseUrlConfigured()) {
      const actor = extractPrActorContext(req);
      const updatedPr = await cancelPurchaseRequisition(key, req.body || {}, actor);
      return res.json({
        ok: true,
        success: true,
        message: `درخواست خرید «${updatedPr.prNumber}» با موفقیت ابطال شد.`,
        data: updatedPr,
      });
    }
    return res.status(503).json({
      ok: false,
      success: false,
      errorCode: 'PR_DATABASE_UNAVAILABLE',
      error: 'لطفاً در حالت آفلاین از مسیر /reverse استفاده کنید.',
    });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در ابطال درخواست خرید (PR)');
  }
});

apiRouter.post('/mrp/purchase-requisitions/:prNumber/reverse', async (req: Request, res: Response) => {
  try {
    const key = decodeURIComponent(req.params.prNumber);
    if (isDatabaseUrlConfigured()) {
      const actor = extractPrActorContext(req);
      const updatedPr = await cancelPurchaseRequisition(
        key,
        {
          reason: String(
            req.body?.cancellationReason || req.body?.reason || 'ابطال درخواست خرید از طریق کارتابل MRP'
          ).trim(),
          expectedVersion: req.body?.expectedVersion,
          ...(req.body?.forceCancelOrdered !== undefined
            ? { forceCancelOrdered: Boolean(req.body.forceCancelOrdered) }
            : {}),
        },
        actor
      );
      return res.json({
        ok: true,
        success: true,
        message: `درخواست خرید «${updatedPr.prNumber}» با ثبت تاریخچه ممیزی ابطال شد.`,
        data: updatedPr,
      });
    }

    if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'ابطال درخواست خرید MRP')) {
      return;
    }
    const reason = String(req.body?.reason || 'ابطال درخواست خرید از طریق کارتابل MRP').trim();
    const record = mrpPurchaseRequisitionsStore.find(
      p => p.prNumber === key || p.id === key || p.materialCode === key
    );
    if (!record) {
      return res.status(404).json({ success: false, error: 'درخواست خرید یافت نشد.' });
    }
    if (record.status === 'CANCELLED') {
      return res.status(409).json({ success: false, error: `درخواست خرید ${record.prNumber} قبلاً ابطال شده است.` });
    }
    record.status = 'CANCELLED';
    record.notes = `${record.notes ? record.notes + ' | ' : ''}[ابطال‌شده]: ${reason}`;
    auditLogsStore.unshift({
      id: `AUD-PR-REV-${Date.now()}`,
      action: 'REVERSE_PR',
      entityName: 'PURCHASE_REQUISITION',
      entityId: record.prNumber,
      user: { uid: 'USR-ADMIN', displayName: req.body?.user?.displayName || 'برنامه‌ریز تولید و MRP' },
      details: `ابطال غیرتخریبی درخواست خرید ${record.prNumber} (${record.materialCode}). علت: ${reason}`,
      timestamp: new Date().toISOString(),
    });
    await persistInventoryAppState();
    return res.json({ success: true, message: `درخواست خرید ${record.prNumber} با ثبت تاریخچه ممیزی ابطال شد.`, data: record });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در ابطال درخواست خرید');
  }
});

apiRouter.post('/mrp/purchase-requisitions/:id/receipts/:linkId/return', async (req: Request, res: Response) => {
  try {
    if (!isDatabaseUrlConfigured()) {
      return res.status(503).json({
        ok: false,
        success: false,
        errorCode: 'PR_DATABASE_UNAVAILABLE',
        error: 'ثبت برگشت از رسید درخواست خرید فقط در حالت پایگاه داده PostgreSQL پشتیبانی می‌شود.',
      });
    }
    const actor = extractPrActorContext(req);
    const idOrPrNumber = decodeURIComponent(req.params.id);
    const receiptLinkId = decodeURIComponent(req.params.linkId);
    const idempotencyKey =
      String(req.header('idempotency-key') || req.body?.idempotencyKey || '').trim() || undefined;
    const body = { ...(req.body || {}) };
    if (idempotencyKey && !body.idempotencyKey) {
      body.idempotencyKey = idempotencyKey;
    }

    const result = await returnPurchaseRequisitionReceipt(idOrPrNumber, receiptLinkId, body, actor);
    return res.status(result.idempotentReplay ? 200 : 201).json({
      ok: true,
      success: true,
      idempotentReplay: result.idempotentReplay,
      returnDocumentId: result.returnDocumentId ?? null,
      returnDocumentNumber: result.returnDocumentNumber ?? null,
      message: result.idempotentReplay
        ? `درخواست تکراری برگشت از رسید درخواست خرید «${result.requisition.prNumber}» به صورت ایمن بازپخش شد.`
        : `سند برگشت خرید «${result.returnDocumentNumber || ''}» برای درخواست خرید «${result.requisition.prNumber}» با موفقیت ثبت شد.`,
      data: result.requisition,
    });
  } catch (error) {
    return sendPrServiceError(res, error, 'خطا در ثبت برگشت از رسید درخواست خرید');
  }
});

apiRouter.delete('/mrp/purchase-requisitions/:prNumber', async (_req: Request, res: Response) => {
  try {
    if (isDatabaseUrlConfigured()) {
      deletePurchaseRequisition(decodeURIComponent(_req.params.prNumber));
    }
    return res.status(405).json({
      ok: false,
      success: false,
      errorCode: 'PR_PHYSICAL_DELETE_FORBIDDEN',
      error: 'حذف مستقیم درخواست خرید مجاز نیست؛ از ابطال غیرتخریبی (CANCEL/Reversal) استفاده کنید.',
    });
  } catch (error) {
    return sendPrServiceError(res, error, 'حذف مستقیم درخواست خرید مجاز نیست.');
  }
});

// =========================================================================
// 21. KPIMS P4: OEE, MACHINE PERFORMANCE, PRODUCTION ANALYTICS & CONSUMABLES
// =========================================================================

async function loadUnifiedOeeAnalytics(filters: OeeAnalyticsFilters) {
  if (isDatabaseUrlConfigured()) {
    return getRelationalOeeAnalytics(filters);
  }
  return getFallbackOeeAnalytics(machinesStore, filters);
}

function parseOeeAnalyticsFilters(query: Request['query']): OeeAnalyticsFilters {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() && v.trim() !== 'ALL' ? v.trim() : undefined);
  return {
    startDate: str(query.startDate),
    endDate: str(query.endDate),
    machineId: str(query.machineId),
    shiftId: str(query.shiftId) || str(query.shift),
    operationId: str(query.operationId),
    moId: str(query.moId),
    hall: str(query.hall),
  };
}

// 21.0 Unified OEE, Machine Performance & Production Analytics (Single Source of Truth)
apiRouter.get('/oee/analytics', async (req: Request, res: Response) => {
  try {
    const filters = parseOeeAnalyticsFilters(req.query);
    const data = await loadUnifiedOeeAnalytics(filters);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه تحلیل‌های OEE و عملکرد تولید',
    });
  }
});

// 21.0b Unified OEE Analytics CSV Export (100% consistent with dashboard/API formulas)
apiRouter.get('/oee/analytics/export', async (req: Request, res: Response) => {
  try {
    const filters = parseOeeAnalyticsFilters(req.query);
    const rawDataset = typeof req.query.dataset === 'string' ? req.query.dataset.trim().toLowerCase() : 'machines';
    const validDatasets = new Set(['machines', 'shifts', 'operations', 'daily', 'reports', 'downtimes']);
    const dataset = (validDatasets.has(rawDataset) ? rawDataset : 'machines') as
      | 'machines'
      | 'shifts'
      | 'operations'
      | 'daily'
      | 'reports'
      | 'downtimes';

    const analytics = await loadUnifiedOeeAnalytics(filters);
    const { filename, csv } = buildOeeAnalyticsCsv(analytics, dataset);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تولید خروجی CSV گزارش OEE',
    });
  }
});

// 21.1 Machine Utilization Detailed Report (Projected from Unified OEE Analytics Engine)
apiRouter.get('/machines/utilization-report', async (req: Request, res: Response) => {
  try {
    const shift = (req.query.shift as ShiftFilterKey) || 'ALL';
    const processType = typeof req.query.processType === 'string' && req.query.processType !== 'ALL' ? req.query.processType : undefined;
    const filters = parseOeeAnalyticsFilters(req.query);
    const analytics = await loadUnifiedOeeAnalytics(filters);
    const data = projectOeeAnalyticsToLegacyUtilization(analytics, shift);
    if (processType) {
      data.machines = data.machines.filter(m => String(m.processType) === processType);
      data.totalMachinesCount = data.machines.length;
    }
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در دریافت گزارش بهره‌وری ماشین‌آلات',
    });
  }
});

// 21.2 Legacy Log Machine Downtime or Production Runtime (Preserved for non-OEE legacy callers)
apiRouter.post('/machines/log-downtime', async (req: Request, res: Response) => {
  try {
    const { machineId, eventType, durationMinutes, strokesExecuted, scrapCount, reasonTitleFa } = req.body || {};
    if (!machineId) {
      return res.status(400).json({ success: false, error: 'انتخاب ماشین الزامی است.' });
    }
    const updated = logMachineDowntimeOrRuntime({
      machineId,
      eventType: eventType || 'UNPLANNED_DOWNTIME',
      durationMinutes: Number(durationMinutes) || 30,
      strokesExecuted: Number(strokesExecuted) || 0,
      scrapCount: Number(scrapCount) || 0,
      reasonTitleFa,
    });
    await persistInventoryAppState();
    res.json({
      success: true,
      message: 'رویداد کارکرد / توقف دستگاه ثبت شد و شاخص‌های بهره‌وری و OEE به‌روزرسانی گردیدند.',
      data: updated,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت رویداد دستگاه',
    });
  }
});

// 21.3 OEE Dashboard Summary (Projected from Unified OEE Analytics Engine - Single Source of Truth)
apiRouter.get('/oee/dashboard', async (req: Request, res: Response) => {
  try {
    const filters = parseOeeAnalyticsFilters(req.query);
    const analytics = await loadUnifiedOeeAnalytics(filters);
    const data = projectOeeAnalyticsToLegacyDashboard(analytics);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه شاخص OEE تجهیزات',
    });
  }
});

// 21.4 Legacy Log Shift OEE Event (Preserved for non-OEE legacy callers; returns unified dashboard projection)
apiRouter.post('/oee/log-shift', async (req: Request, res: Response) => {
  try {
    const { machineId, eventType, durationMinutes, strokesExecuted, scrapCount, reasonTitleFa } = req.body || {};
    if (!machineId) {
      return res.status(400).json({ success: false, error: 'انتخاب ماشین الزامی است.' });
    }
    logMachineDowntimeOrRuntime({
      machineId,
      eventType: eventType || 'PRODUCTION_RUN',
      durationMinutes: Number(durationMinutes) || 0,
      strokesExecuted: Number(strokesExecuted) || 0,
      scrapCount: Number(scrapCount) || 0,
      reasonTitleFa,
    });
    await persistInventoryAppState();
    const analytics = await loadUnifiedOeeAnalytics({});
    const updatedOee = projectOeeAnalyticsToLegacyDashboard(analytics);
    res.json({
      success: true,
      message: 'آمار شیفت ثبت گردید و شاخص OEE کارخانه بازمحاسبه شد.',
      data: updatedOee,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت آمار OEE شیفت',
    });
  }
});

// 21.5 Consumables & Shop-Floor Supplies Forecasting
apiRouter.get('/consumables/forecast', (req: Request, res: Response) => {
  try {
    const horizonDays = parseStrictHorizonDays(req.query.horizonDays, { defaultValue: 30 }) ?? 30;
    const rawGrowth =
      req.query.demandGrowthPercent !== undefined
        ? req.query.demandGrowthPercent
        : req.query.growth;
    const demandGrowthPercent = parseStrictDemandGrowthPercent(rawGrowth, { defaultValue: 0 });
    const category = req.query.category as string | undefined;
    const data = getConsumablesForecastReport({ horizonDays, demandGrowthPercent, category });
    res.json({ success: true, data });
  } catch (error) {
    const status = error instanceof MrpValidationError ? error.statusCode : 500;
    res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در پیش‌بینی مواد مصرفی کارگاه',
    });
  }
});

// 21.6 Create Purchase Requisition for Consumables
apiRouter.post('/consumables/requisition', async (req: Request, res: Response) => {
  try {
    const { itemCodes, requestedBy, urgency, notes } = req.body || {};
    const pr = createConsumablesPurchaseRequisition({ itemCodes, requestedBy, urgency, notes });
    await persistInventoryAppState();
    res.status(201).json({
      success: true,
      message: `درخواست خرید تدارکات شماره ${pr.prNumber} با موفقیت صادر و ثبت گردید.`,
      data: pr,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در صدور درخواست خرید تدارکات',
    });
  }
});

// 21.7 Update Consumable Stock or Standard Rate
apiRouter.post('/consumables/update-stock', async (req: Request, res: Response) => {
  try {
    const { code, newStock, newStandardRate, newMinSafetyStock } = req.body || {};
    if (!code) {
      return res.status(400).json({ success: false, error: 'کد کالای مصرفی الزامی است.' });
    }
    const ok = updateConsumableStockOrRate({ code, newStock, newStandardRate, newMinSafetyStock });
    if (!ok) {
      return res.status(404).json({ success: false, error: 'کالای مصرفی مورد نظر یافت نشد.' });
    }
    await persistInventoryAppState();
    const data = getConsumablesForecastReport();
    res.json({
      success: true,
      message: 'موجودی و ضریب مصرف کالای مصرفی با موفقیت به‌روزرسانی شد.',
      data,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در بروزرسانی کالای مصرفی',
    });
  }
});

// =========================================================================
// 23. PLANT MAINTENANCE & TPM MODULE (Odoo Maintenance & ERPNext Maintenance)
// =========================================================================
let maintenanceRequestsStore: any[] = [
  {
    id: 'MR-01',
    requestCode: 'MR-1404-0101',
    title: 'افت فشار مدار هیدرولیک و نشت سیلندر بالشتک پرس ۸۰۰ تن',
    machineId: 'MCH-01',
    machineCode: 'PRS-800T-G1',
    machineName: 'پرس هیدرولیک کشش عمیق ۸۰۰ تن',
    dieMoldId: 'DIE-01',
    dieMoldName: 'قالب کشش عمیق کاسه سرکمک ۲۰۶',
    type: 'CORRECTIVE',
    priority: 'HIGH',
    stage: 'IN_PROGRESS',
    failureCategory: 'HYDRAULIC',
    description: 'در حین کشش مرحله اول کاسه سرکمک، فشار مدار به زیر ۱۱۰ بار افت کرده و روغن هیدرولیک از پکینگ جک بالشتک نشتی دارد.',
    reportedBy: 'مهندس رضایی (سرپرست شیفت پرس سنگین)',
    assignedTechnician: 'تکنیسین اکبری',
    team: 'تیم هیدرولیک و مکانیک',
    requestedDate: '۱۴۰۴/۰۲/۲۰ - ۰۹:۳۰',
    startedDate: '۱۴۰۴/۰۲/۲۰ - ۱۰:۰۰',
    downtimeMinutes: 45,
    sparePartsUsed: [
      { partId: 'SP-01', partCode: 'SEAL-HYD-800', partName: 'کیت پکینگ جک بالشتک هیدرولیک', quantity: 1, unitCost: 32000000 },
    ],
    rootCauseNotes: 'فرسودگی کاسه‌نمد حرارتی به دلیل گرمای بیش از حد روغن و کارکرد مداوم در شیفت شب',
    preventiveActionNotes: 'بررسی رادیاتور خنک‌کن روغن هیدرولیک و تعویض فیلتر خط برگشت',
    costEstimate: 45000000,
  },
  {
    id: 'MR-02',
    requestCode: 'MR-1404-0102',
    title: 'شکست فنر نیتروژنی (Gas Spring) قالب فرم رام رادیاتور',
    machineId: 'MCH-02',
    machineCode: 'PRS-400T-G2',
    machineName: 'پرس مکانیکی فرم‌دهی ۴۰۰ تن',
    dieMoldId: 'DIE-02',
    dieMoldName: 'قالب فرم کانالی رام رادیاتور سمند',
    type: 'CORRECTIVE',
    priority: 'CRITICAL',
    stage: 'WAITING_SPARES',
    failureCategory: 'DIE_MOLD',
    description: 'سنبه قالب در مرحله برگشت گیرپاژ کرده و یکی از فنرهای گازی نیتروژن کالیبره خالی کرده است.',
    reportedBy: 'مهدی کریمی (اپراتور ارشد پرس)',
    assignedTechnician: 'استاد احمدی',
    team: 'تیم قالب‌سازی و نگهداری قالب',
    requestedDate: '۱۴۰۴/۰۲/۱۹ - ۱۴:۱۵',
    startedDate: '۱۴۰۴/۰۲/۱۹ - ۱۵:۰۰',
    downtimeMinutes: 70,
    sparePartsUsed: [
      { partId: 'SP-02', partCode: 'GAS-SPR-FIBRO-50', partName: 'فنر گازی نیتروژنی فیبرو سایز ۵۰', quantity: 2, unitCost: 18500000 },
    ],
    rootCauseNotes: 'تخلیه گاز نیتروژن پس از ۱۸۰,۰۰۰ ضرب کارکرد متوالی',
    preventiveActionNotes: 'افزودن تست فشار گاز فنرهای قالب در چک‌لیست سرویس ۵۰ هزار ضرب قالب',
    costEstimate: 37000000,
  },
  {
    id: 'MR-03',
    requestCode: 'MR-1404-0103',
    title: 'خطای اینترلاک و پرده نوری ایمنی اپراتور قیچی گیوتین ۶ متری',
    machineId: 'MCH-03',
    machineCode: 'SHR-GUI-01',
    machineName: 'قیچی گیوتین هیدرولیک ۶ متری',
    type: 'CORRECTIVE',
    priority: 'MEDIUM',
    stage: 'REPAIRED',
    failureCategory: 'ELECTRICAL',
    description: 'فرستنده پرده نوری سمت راست به علت لرزش ناشی از برش ورق ۴ میل از کالیبراسیون خارج شده بود.',
    reportedBy: 'حسینی (اپراتور سالن برش)',
    assignedTechnician: 'مهندس نجفی',
    team: 'تیم برق و اتوماسیون صنعتی',
    requestedDate: '۱۴۰۴/۰۲/۱۸ - ۱۱:۰۰',
    startedDate: '۱۴۰۴/۰۲/۱۸ - ۱۱:۱۵',
    completedDate: '۱۴۰۴/۰۲/۱۸ - ۱۱:۴۵',
    downtimeMinutes: 30,
    rootCauseNotes: 'شل شدن براکت نگهدارنده سنسور نوری ناشی از ارتعاشات شاسی گیوتین',
    preventiveActionNotes: 'استفاده از پیچ‌های آلن قفل‌کننده فنری و چسب قفل رزوه Loctite',
    costEstimate: 2000000,
  },
  {
    id: 'MR-04',
    requestCode: 'MR-1404-0104',
    title: 'سایش لنت ترمز کلاچ پنوماتیک پرس ۱۶۰ تن ضربه‌ای',
    machineId: 'MCH-04',
    machineCode: 'PRS-160T-01',
    machineName: 'پرس ضربه‌ای ۱۶۰ تن شماره ۱',
    type: 'PREVENTIVE',
    priority: 'LOW',
    stage: 'CLOSED',
    failureCategory: 'PNEUMATIC',
    description: 'در بازرسی دوره‌ای ماهانه، ضخامت لنت ترمز به ۲.۱ میلیمتر رسیده بود (حد تعویض ۲ میلیمتر). تعویض لنت با موفقیت انجام شد.',
    reportedBy: 'مهندس کاظمی (مسئول نت پیشگیرانه PM)',
    assignedTechnician: 'تکنیسین محمدی',
    team: 'تیم هیدرولیک و مکانیک',
    requestedDate: '۱۴۰۴/۰۲/۱۵ - ۰۸:۰۰',
    startedDate: '۱۴۰۴/۰۲/۱۵ - ۰۸:۳۰',
    completedDate: '۱۴۰۴/۰۲/۱۵ - ۱۰:۰۰',
    downtimeMinutes: 0, // انجام‌شده در زمان توقف برنامه‌ریزی‌شده
    sparePartsUsed: [
      { partId: 'SP-03', partCode: 'BRK-LINING-160', partName: 'دست کامل لنت ترمز کلاچ ارتوگل', quantity: 1, unitCost: 14000000 },
    ],
    rootCauseNotes: 'استهلاک طبیعی لنت ترمز پس از ۶ ماه کارکرد مداوم',
    preventiveActionNotes: 'ثبت در کارتکس ماشین و بازرسی بعدی در آبان ۱۴۰۴',
    costEstimate: 14000000,
  },
];

let pmPlansStore: any[] = [
  {
    id: 'PM-01',
    planCode: 'PM-W-PRS800',
    machineId: 'MCH-01',
    machineCode: 'PRS-800T-G1',
    machineName: 'پرس هیدرولیک کشش عمیق ۸۰۰ تن',
    title: 'سرویس هفتگی سیستم هیدرولیک و روانکاری اسلاید پرس ۸۰۰ تن',
    frequency: 'WEEKLY',
    estimatedDurationMinutes: 60,
    assignedTeam: 'تیم مکانیک و هیدرولیک',
    lastPerformedDate: '۱۴۰۴/۰۲/۱۴',
    nextDueDate: '۱۴۰۴/۰۲/۲۱',
    status: 'SCHEDULED',
    checklistItems: [
      { id: 'CHK-01', taskDescription: 'بررسی سطح روغن مخزن اصلی هیدرولیک و درجه شفافیت', checkType: 'VISUAL', standardValue: 'نشانگر بالای گیج (سطح ماکزیمم)' },
      { id: 'CHK-02', taskDescription: 'اندازه‌گیری فشار کاری پمپ پیستونی دبی متغیر', checkType: 'MEASURE', standardValue: '۲۵۰ الی ۲۸۰ بار در کورس کشش' },
      { id: 'CHK-03', taskDescription: 'گریس‌کاری نقاط ۴ گانه گایدهای برنز و اسلاید رام پرس', checkType: 'LUBRICATE', standardValue: 'گریس نسوز صابون لیتیوم EP2' },
      { id: 'CHK-04', taskDescription: 'تست عملکرد کلید قارچی توقف اضطراری (E-Stop) و سنسورهای نوری', checkType: 'VISUAL', standardValue: 'توقف آنی در زیر ۰.۱۵ ثانیه' },
    ],
  },
  {
    id: 'PM-02',
    planCode: 'PM-M-PRS400',
    machineId: 'MCH-02',
    machineCode: 'PRS-400T-G2',
    machineName: 'پرس مکانیکی فرم‌دهی ۴۰۰ تن',
    title: 'سرویس ماهانه کلاچ پنوماتیک، شاتون و لقی میل‌لنگ پرس ۴۰۰ تن',
    frequency: 'MONTHLY',
    estimatedDurationMinutes: 90,
    assignedTeam: 'تیم مکانیک پرس سنگین',
    lastPerformedDate: '۱۴۰۴/۰۱/۲۵',
    nextDueDate: '۱۴۰۴/۰۲/۲۵',
    status: 'DUE',
    checklistItems: [
      { id: 'CHK-05', taskDescription: 'بررسی میزان لقی یاتاقان‌های شاتون و میل‌لنگ با ساعت اندیکاتور', checkType: 'MEASURE', standardValue: 'کمتر از ۰.۰۸ میلیمتر' },
      { id: 'CHK-06', taskDescription: 'چک کردن فشار هوای رگلاتور کلاچ/ترمز پنوماتیک', checkType: 'MEASURE', standardValue: '۵.۵ الی ۶.۲ بار' },
      { id: 'CHK-07', taskDescription: 'شستشو و تخلیه رطوبت‌گیر فیلتر هوای فستو', checkType: 'CLEAN', standardValue: 'بدون قطرات آب و ذرات روغن سوخته' },
      { id: 'CHK-08', taskDescription: 'آچارکشی پیچ‌های میز پرس و پیچ‌های فونداسیون', checkType: 'TIGHTEN', standardValue: 'گشتاور ۴۲۰ نیوتن‌متر' },
    ],
  },
  {
    id: 'PM-03',
    planCode: 'PM-STRK-DIE-ECU',
    machineId: 'MCH-04',
    machineCode: 'PRS-160T-01',
    machineName: 'پرس ۱۶۰ تن ضربه‌ای',
    title: 'سرویس و پولیش دوره‌ای قالب بلنکینگ براکت ECU (هر ۵۰ هزار ضرب)',
    frequency: 'STROKE_BASED',
    strokeInterval: 50000,
    currentStrokeCounter: 47850,
    estimatedDurationMinutes: 45,
    assignedTeam: 'تیم قالب‌سازی',
    lastPerformedDate: '۱۴۰۴/۰۱/۱۸',
    nextDueDate: 'پس از ۲,۱۵۰ ضرب دیگر',
    status: 'IN_PROGRESS',
    checklistItems: [
      { id: 'CHK-09', taskDescription: 'بازرسی چشمی لبه برنده سنبه و ماتریس از نظر پلیسه و لب‌پریدگی', checkType: 'VISUAL', standardValue: 'لبه تیز بدون پریدگی بالای ۰.۰۵ میلیمتر' },
      { id: 'CHK-10', taskDescription: 'روان‌کاری بوش‌ها و لیدرهای راهنمای قالب (Guide Pillars)', checkType: 'LUBRICATE', standardValue: 'روغن هیدرولیک مخصوص قالب HLP-46' },
      { id: 'CHK-11', taskDescription: 'بررسی صحت عملکرد پین‌های پران و فنرهای کششی', checkType: 'VISUAL', standardValue: 'برگشت کامل بدون تاخیر' },
    ],
  },
  {
    id: 'PM-04',
    planCode: 'PM-D-SHR6M',
    machineId: 'MCH-03',
    machineCode: 'SHR-GUI-01',
    machineName: 'قیچی گیوتین ۶ متری',
    title: 'چک‌لیست روزانه اپراتوری و فیلرگیری تیغه‌های گیوتین',
    frequency: 'DAILY',
    estimatedDurationMinutes: 15,
    assignedTeam: 'اپراتور شیفت / تکنسین کشیک',
    lastPerformedDate: '۱۴۰۴/۰۲/۱۹',
    nextDueDate: '۱۴۰۴/۰۲/۲۰ (امروز)',
    status: 'SCHEDULED',
    checklistItems: [
      { id: 'CHK-12', taskDescription: 'تمیزکاری خط‌کش دیجیتال گِیج عقب و پاکسازی پلیسه‌های ورق', checkType: 'CLEAN', standardValue: 'سطح سنسور تمیز و عاری از براده' },
      { id: 'CHK-13', taskDescription: 'بررسی فاصله فیلر بین تیغه بالا و پایین بر اساس ضخامت ورق روز', checkType: 'MEASURE', standardValue: '۰.۱۵ تا ۰.۲۵ میلیمتر برای ورق ۲ میل' },
    ],
  },
];

let sparePartsStore: any[] = [
  {
    id: 'SP-01',
    code: 'SEAL-HYD-800',
    name: 'کیت پکینگ و سیلندر جک بالشتک پرس ۸۰۰ تن',
    category: 'SEALS',
    currentStock: 4,
    minStockAlert: 2,
    unit: 'دست',
    compatibleMachines: ['PRS-800T-G1'],
    storageLocation: 'قفسه B-01 انبار قطعات یدکی نت',
    unitPrice: 32000000,
  },
  {
    id: 'SP-02',
    code: 'GAS-SPR-FIBRO-50',
    name: 'فنر گازی نیتروژنی فیبرو سایز ۵۰ (Fibro Gas Spring)',
    category: 'MECHANICAL',
    currentStock: 3,
    minStockAlert: 4,
    unit: 'عدد',
    compatibleMachines: ['PRS-800T-G1', 'PRS-400T-G2', 'PRS-250T-01'],
    storageLocation: 'قفسه A-04 انبار قالب و سنبه',
    unitPrice: 18500000,
  },
  {
    id: 'SP-03',
    code: 'BRK-LINING-160',
    name: 'دست کامل لنت ترمز کلاچ پنوماتیک پرس ۱۶۰ تن',
    category: 'PNEUMATIC',
    currentStock: 2,
    minStockAlert: 2,
    unit: 'دست',
    compatibleMachines: ['PRS-160T-01', 'PRS-160T-02'],
    storageLocation: 'قفسه C-02 انبار فنی نت',
    unitPrice: 14000000,
  },
  {
    id: 'SP-04',
    code: 'OIL-HYD-VG68',
    name: 'روغن هیدرولیک صنعتی بهران هیدرولیک H-68 (بشکه ۲۰۸ لیتر)',
    category: 'LUBRICANT',
    currentStock: 5,
    minStockAlert: 3,
    unit: 'بشکه',
    compatibleMachines: ['PRS-800T-G1', 'SHR-GUI-01', 'PRS-250T-01'],
    storageLocation: 'انبار روغن و روانکارهای خط پرسکاری',
    unitPrice: 22000000,
  },
  {
    id: 'SP-05',
    code: 'SENS-LIGHT-SICK',
    name: 'فرستنده و گیرنده پرده نوری ایمنی SICK مدل deTec4',
    category: 'ELECTRICAL',
    currentStock: 1,
    minStockAlert: 2,
    unit: 'جفت',
    compatibleMachines: ['SHR-GUI-01', 'PRS-250T-01', 'PRS-160T-01'],
    storageLocation: 'کمد ابزاردقیق انبار برق',
    unitPrice: 48000000,
  },
  {
    id: 'SP-06',
    code: 'VALV-PROP-REX',
    name: 'شیر برقی پروپورشنال کنترل جهت و دبی رکسروت Rexroth',
    category: 'HYDRAULIC',
    currentStock: 2,
    minStockAlert: 1,
    unit: 'عدد',
    compatibleMachines: ['PRS-800T-G1'],
    storageLocation: 'قفسه B-03 انبار هیدرولیک',
    unitPrice: 65000000,
  },
];

// Maintenance Requests Endpoints
apiRouter.get('/maintenance/requests', (_req: Request, res: Response) => {
  res.json({ success: true, data: maintenanceRequestsStore });
});

apiRouter.post('/maintenance/requests', async (req: Request, res: Response) => {
  try {
    const payload = req.body || {};
    const newRequest = {
      id: `MR-${Date.now()}`,
      requestCode: payload.requestCode || `MR-1404-${Math.floor(1000 + Math.random() * 9000)}`,
      title: payload.title || 'درخواست تعمیرات تجهیز',
      machineId: payload.machineId || 'MCH-01',
      machineCode: payload.machineCode || 'PRS-800T-G1',
      machineName: payload.machineName || 'پرس هیدرولیک ۸۰۰ تن',
      dieMoldId: payload.dieMoldId,
      dieMoldName: payload.dieMoldName,
      type: payload.type || 'CORRECTIVE',
      priority: payload.priority || 'HIGH',
      stage: payload.stage || 'NEW',
      failureCategory: payload.failureCategory || 'MECHANICAL',
      description: payload.description || '',
      reportedBy: payload.reportedBy || 'سرپرست شیفت',
      assignedTechnician: payload.assignedTechnician || '',
      team: payload.team || 'تیم مکانیک و هیدرولیک',
      requestedDate: payload.requestedDate || '۱۴۰۴/۰۲/۲۰',
      startedDate: payload.startedDate,
      completedDate: payload.completedDate,
      downtimeMinutes: Number(payload.downtimeMinutes) || 0,
      sparePartsUsed: Array.isArray(payload.sparePartsUsed) ? payload.sparePartsUsed : [],
      rootCauseNotes: payload.rootCauseNotes || '',
      preventiveActionNotes: payload.preventiveActionNotes || '',
      costEstimate: Number(payload.costEstimate) || 0,
    };
    maintenanceRequestsStore = [newRequest, ...maintenanceRequestsStore];
    await persistInventoryAppState();
    res.status(201).json({
      success: true,
      message: `درخواست تعمیرات ${newRequest.requestCode} با موفقیت ثبت و به تیم نت ارجاع گردید.`,
      data: newRequest,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در ثبت درخواست تعمیرات' });
  }
});

apiRouter.put('/maintenance/requests/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const payload = req.body || {};
    let found = false;
    maintenanceRequestsStore = maintenanceRequestsStore.map(item => {
      if (item.id === id || item.requestCode === id) {
        found = true;
        return { ...item, ...payload };
      }
      return item;
    });
    if (!found) {
      return res.status(404).json({ success: false, error: 'درخواست تعمیرات یافت نشد.' });
    }
    await persistInventoryAppState();
    res.json({
      success: true,
      message: 'دستور کار تعمیرات با موفقیت بروزرسانی شد.',
      data: maintenanceRequestsStore.find(i => i.id === id || i.requestCode === id),
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در بروزرسانی درخواست نت' });
  }
});

apiRouter.post('/maintenance/requests/:id/cancel', async (req: Request, res: Response) => {
  try {
    if (!assertAuthorizedRole(req, res, ['ADMIN', 'PRODUCTION_MANAGER'], 'ابطال درخواست تعمیرات')) {
      return;
    }
    const { id } = req.params;
    const reason = String(req.body?.reason || 'ابطال درخواست نت').trim();
    const target = maintenanceRequestsStore.find(i => i.id === id || i.requestCode === id);
    if (!target) {
      return res.status(404).json({ success: false, error: 'درخواست تعمیرات یافت نشد.' });
    }
    target.stage = 'CANCELLED';
    target.rootCauseNotes = `${target.rootCauseNotes ? target.rootCauseNotes + ' | ' : ''}[ابطال‌شده]: ${reason}`;
    auditLogsStore.unshift({
      id: `AUD-MR-CAN-${Date.now()}`,
      action: 'CANCEL_MAINTENANCE_REQUEST',
      entityName: 'MaintenanceRequest',
      entityId: target.requestCode,
      user: { uid: 'USR-ADMIN', displayName: req.body?.user?.displayName || 'مدیر تعمیرات و نگهداری' },
      details: `ابطال درخواست نت ${target.requestCode}. علت: ${reason}`,
      timestamp: new Date().toISOString(),
    });
    await persistInventoryAppState();
    res.json({ success: true, message: `درخواست تعمیرات ${target.requestCode} ابطال و در تاریخچه ثبت گردید.`, data: target });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در ابطال درخواست نت' });
  }
});

apiRouter.delete('/maintenance/requests/:id', async (_req: Request, res: Response) => {
  return res.status(405).json({
    success: false,
    error: 'حذف فیزیکی درخواست تعمیرات مجاز نیست؛ وضعیت سند را ابطال کنید.',
  });
});

// Preventive Maintenance (PM) Endpoints
apiRouter.get('/maintenance/pm-plans', (_req: Request, res: Response) => {
  res.json({ success: true, data: pmPlansStore });
});

apiRouter.post('/maintenance/pm-plans', async (req: Request, res: Response) => {
  try {
    const payload = req.body || {};
    const newPlan = {
      id: `PM-${Date.now()}`,
      planCode: payload.planCode || `PM-${Math.floor(1000 + Math.random() * 9000)}`,
      machineId: payload.machineId,
      machineCode: payload.machineCode,
      machineName: payload.machineName,
      title: payload.title,
      frequency: payload.frequency || 'MONTHLY',
      strokeInterval: payload.strokeInterval,
      currentStrokeCounter: payload.currentStrokeCounter || 0,
      estimatedDurationMinutes: Number(payload.estimatedDurationMinutes) || 60,
      assignedTeam: payload.assignedTeam || 'تیم مکانیک',
      lastPerformedDate: payload.lastPerformedDate,
      nextDueDate: payload.nextDueDate || '۱۴۰۴/۰۲/۳۰',
      status: payload.status || 'SCHEDULED',
      checklistItems: Array.isArray(payload.checklistItems) ? payload.checklistItems : [],
    };
    pmPlansStore = [newPlan, ...pmPlansStore];
    await persistInventoryAppState();
    res.status(201).json({
      success: true,
      message: 'برنامه نت پیشگیرانه جدید در تقویم سرویس کارخانه ثبت شد.',
      data: newPlan,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در تعریف برنامه نت پیشگیرانه' });
  }
});

apiRouter.post('/maintenance/pm-plans/:id/complete', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { executionDate, notes, technician } = req.body || {};
    let updatedPlan: any = null;
    pmPlansStore = pmPlansStore.map(plan => {
      if (plan.id === id || plan.planCode === id) {
        updatedPlan = {
          ...plan,
          status: 'COMPLETED',
          lastPerformedDate: executionDate || '۱۴۰۴/۰۲/۲۰',
          nextDueDate: '۱۴۰۴/۰۳/۲۰',
          checklistItems: plan.checklistItems.map((c: any) => ({ ...c, isDone: true })),
        };
        return updatedPlan;
      }
      return plan;
    });
    if (!updatedPlan) {
      return res.status(404).json({ success: false, error: 'برنامه نت پیشگیرانه یافت نشد.' });
    }
    await persistInventoryAppState();
    res.json({
      success: true,
      message: `سرویس دوره‌ای «${updatedPlan.title}» ثبت و موعد بعدی بازتراز گردید.`,
      data: updatedPlan,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در ثبت انجام سرویس نت' });
  }
});

// Spare Parts Endpoints
apiRouter.get('/maintenance/spare-parts', (_req: Request, res: Response) => {
  res.json({ success: true, data: sparePartsStore });
});

apiRouter.post('/maintenance/spare-parts', async (req: Request, res: Response) => {
  try {
    const payload = req.body || {};
    const newSpare = {
      id: `SP-${Date.now()}`,
      code: payload.code || `SP-${Date.now().toString().slice(-4)}`,
      name: payload.name,
      category: payload.category || 'MECHANICAL',
      currentStock: Number(payload.currentStock) || 0,
      minStockAlert: Number(payload.minStockAlert) || 2,
      unit: payload.unit || 'عدد',
      compatibleMachines: Array.isArray(payload.compatibleMachines) ? payload.compatibleMachines : [],
      storageLocation: payload.storageLocation || 'انبار فنی نت',
      unitPrice: Number(payload.unitPrice) || 0,
    };
    sparePartsStore = [newSpare, ...sparePartsStore];
    await persistInventoryAppState();
    res.status(201).json({
      success: true,
      message: 'قطعه یدکی جدید در انبار نت ثبت گردید.',
      data: newSpare,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در ثبت قطعه یدکی' });
  }
});

// TPM Metrics Summary Endpoint
apiRouter.get('/maintenance/tpm-metrics', (_req: Request, res: Response) => {
  try {
    const totalDowntimeMin = maintenanceRequestsStore.reduce((acc, curr) => acc + (Number(curr.downtimeMinutes) || 0), 0);
    const breakdownCount = maintenanceRequestsStore.filter(r => r.type === 'CORRECTIVE').length;
    const completedPmCount = pmPlansStore.filter(p => p.status === 'COMPLETED').length;
    const totalPmCount = pmPlansStore.length;

    const causesMap: Record<string, { count: number; min: number }> = {};
    maintenanceRequestsStore.forEach(r => {
      const cat = r.failureCategory || 'MECHANICAL';
      if (!causesMap[cat]) causesMap[cat] = { count: 0, min: 0 };
      causesMap[cat].count += 1;
      causesMap[cat].min += Number(r.downtimeMinutes) || 0;
    });

    const topFailureCauses = Object.entries(causesMap).map(([cause, val]) => ({
      cause,
      downtimeMinutes: val.min,
      count: val.count,
      percentage: totalDowntimeMin > 0 ? Math.round((val.min / totalDowntimeMin) * 100) : 0,
    })).sort((a, b) => b.downtimeMinutes - a.downtimeMinutes);

    const metrics = {
      mtbfHours: breakdownCount > 0 ? Math.round((480 - totalDowntimeMin / 60) / breakdownCount) : 120,
      mttrHours: breakdownCount > 0 ? Math.round((totalDowntimeMin / 60 / breakdownCount) * 10) / 10 : 1.2,
      availabilityRatePercent: Math.round(((480 - totalDowntimeMin / 60) / 480) * 1000) / 10,
      overallOeePercent: 78.4,
      totalDowntimeHours: Math.round((totalDowntimeMin / 60) * 10) / 10,
      breakdownCount,
      preventiveComplianceRate: totalPmCount > 0 ? Math.round((completedPmCount / totalPmCount) * 100) : 92,
      pmpRatio: Math.round((pmPlansStore.length / Math.max(1, pmPlansStore.length + breakdownCount)) * 100),
      topFailureCauses,
    };

    res.json({ success: true, data: metrics });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در محاسبه شاخص‌های TPM' });
  }
});

// =========================================================================
// ENTERPRISE ZERO-HARDCODING MASTER DATA & DYNAMIC MENUS API
// =========================================================================

const CATEGORY_ALIASES: Record<string, string> = {
  SCRAP_TYPE: 'SCRAP_REASON',
  SCRAP_REASONS: 'SCRAP_REASON',
  DOWNTIME_REASONS: 'DOWNTIME_REASON',
  DOWNTIME: 'DOWNTIME_REASON',
  HOLD_REASONS: 'DOWNTIME_REASON',
  HOLD_REASON: 'DOWNTIME_REASON',
  UNITS: 'UNIT_OF_MEASURE',
  UOM: 'UNIT_OF_MEASURE',
  QUALITY: 'QUALITY_CLASS',
  QUALITY_CLASSES: 'QUALITY_CLASS',
};

const DEFAULT_MASTER_CATEGORIES = [
  {
    code: 'DOWNTIME_REASON',
    name: 'علل توقف خطوط و ماشین‌آلات (Downtime Reasons)',
    description: 'کدهای استاندارد ثبت توقفات پای پرس، عیوب مکانیکی و لجستیک',
    items: [
      { code: 'DIE_BREAKDOWN', value: 'شکستگی یا گیر سنبه و ماتریس قالب (نیاز به قالب‌سازی)', orderIndex: 1 },
      { code: 'COIL_REPLACE', value: 'تعویض کلاف ورق و ستاپ فیدر', orderIndex: 2 },
      { code: 'PRESS_MECHANICAL', value: 'نقص فنی مکانیکی، نشتی روغن هیدرولیک یا افت فشار باد پرس', orderIndex: 3 },
      { code: 'MAINTENANCE_PM', value: 'سرویس دوره‌ای و روان‌کاری برنامه‌ریزی‌شده (PM)', orderIndex: 4 },
      { code: 'NO_MATERIAL', value: 'کسری رول ورق، عدم تطابق ابعاد نوار یا اتمام مهره جوشی', orderIndex: 5 },
      { code: 'QC_DEFECT_STOP', value: 'توقف کیفی توسط بازرس خط (پلیسه بیش از حد / عدم انطباق ابعادی)', orderIndex: 6 },
      { code: 'WAITING_ISIR', value: 'توقف در انتظار تایید قطعه اول توسط آزمایشگاه (ISIR / First Piece)', orderIndex: 7 },
      { code: 'PLANNED_SMED', value: 'توقف برنامه‌ریزی‌شده تعویض قالب و ستاپ فیکسچر (SMED)', orderIndex: 8 },
      { code: 'POWER_FACILITY', value: 'قطعی برق سراسری، افت فشار باد مرکزی کمپرسور یا عیب چیلر', orderIndex: 9 },
    ],
  },
  {
    code: 'SCRAP_REASON',
    name: 'دلایل ایجاد ضایعات فلزی (Scrap Reasons)',
    description: 'علل مهندسی تولید قطعات معیوب در فرآیند پرس‌کاری و برش',
    items: [
      { code: 'TEAR_CRACK', value: 'پارگی و ترک‌خوردگی در کشش عمیق', orderIndex: 1 },
      { code: 'WRINKLING', value: 'چروک‌افتادگی در بلنک یا لبه ورق', orderIndex: 2 },
      { code: 'BURR_HIGH', value: 'پلیسه بیش از حد مجاز برش گیوتین و سنبه', orderIndex: 3 },
      { code: 'SURFACE_DEFECT', value: 'خط و خش، زدگی یا ناخالصی متالورژیکی', orderIndex: 4 },
      { code: 'DIMENSION_OUT', value: 'انحراف ابعادی خارج از تلرانس نقشه مهندسی', orderIndex: 5 },
      { code: 'SETUP_SCRAP', value: 'ضایعات ستاپ و تنظیم قالب در شروع تولید', orderIndex: 6 },
    ],
  },
  {
    code: 'UNIT_OF_MEASURE',
    name: 'واحدهای سنجش و اندازه‌گیری (Units of Measure)',
    description: 'واحدهای مصرف، بسته‌بندی و وزن‌سنجی قطعات و کلاف‌ها',
    items: [
      { code: 'KG', value: 'کیلوگرم (وزن ورق و کویل)', orderIndex: 1 },
      { code: 'PCS', value: 'عدد (قطعه شمارشی)', orderIndex: 2 },
      { code: 'TON', value: 'تن (محموله‌های سنگین)', orderIndex: 3 },
      { code: 'M', value: 'متر (طول نوار ورق)', orderIndex: 4 },
      { code: 'PALLET', value: 'پالت فلزی ساپکو', orderIndex: 5 },
    ],
  },
  {
    code: 'QUALITY_CLASS',
    name: 'کلاس‌های کیفی بازرسی (Quality Classes)',
    description: 'رتبه‌بندی کیفی قطعات تولیدی در ایستگاه‌های کنترل کیفیت',
    items: [
      { code: 'GRADE_A', value: 'تایید کامل استاندارد (کیفیت ممتاز)', orderIndex: 1 },
      { code: 'GRADE_B', value: 'تایید مشروط / نیازمند دوباره‌کاری جزیی', orderIndex: 2 },
      { code: 'REJECTED', value: 'عدم انطباق قطعی (اسقاط و بازیافت)', orderIndex: 3 },
    ],
  },
];

/**
 * 1. GET /api/master-data/:categoryCode
 * Returns all active, sorted MasterItems for the given category code from SQLite/Prisma.
 */
apiRouter.get('/master-data/:categoryCode', async (req: Request, res: Response) => {
  try {
    const rawCode = String(req.params.categoryCode || '').trim().toUpperCase();
    const normalizedCode = CATEGORY_ALIASES[rawCode] || rawCode;
    const prisma = getPrismaClient();

    let category = await prisma.masterCategory.findFirst({
      where: {
        code: normalizedCode,
        isDeleted: false,
      },
      include: {
        items: {
          where: {
            isActive: true,
            isDeleted: false,
          },
          orderBy: {
            orderIndex: 'asc',
          },
        },
      },
    });

    // If category not found in DB, seed it on the fly if a default exists
    if (!category) {
      const defaultTpl = DEFAULT_MASTER_CATEGORIES.find(c => c.code === normalizedCode);
      if (defaultTpl) {
        const createdCat = await prisma.masterCategory.create({
          data: {
            code: defaultTpl.code,
            name: defaultTpl.name,
            description: defaultTpl.description,
            isSystem: true,
          },
        });

        for (const it of defaultTpl.items) {
          await prisma.masterItem.create({
            data: {
              categoryId: createdCat.id,
              code: it.code,
              value: it.value,
              orderIndex: it.orderIndex,
              isActive: true,
            },
          });
        }

        category = await prisma.masterCategory.findFirst({
          where: { id: createdCat.id },
          include: {
            items: {
              where: { isActive: true, isDeleted: false },
              orderBy: { orderIndex: 'asc' },
            },
          },
        });
      }
    }

    if (!category) {
      return res.status(404).json({
        success: false,
        error: `دسته‌بندی اطلاعات پایه با کد «${normalizedCode}» یافت نشد.`,
      });
    }

    res.json({
      success: true,
      category: {
        id: category.id,
        code: category.code,
        name: category.name,
        description: category.description,
      },
      data: category.items.map(item => ({
        id: item.id,
        code: item.code,
        value: item.value,
        orderIndex: item.orderIndex,
        metadata: item.metadata,
      })),
    });
  } catch (error) {
    const rawCode = String(req.params.categoryCode || '').trim().toUpperCase();
    const normalizedCode = CATEGORY_ALIASES[rawCode] || rawCode;
    const defaultTpl = DEFAULT_MASTER_CATEGORIES.find(c => c.code === normalizedCode);
    if (defaultTpl) {
      return res.json({
        success: true,
        category: {
          id: `cat-${defaultTpl.code}`,
          code: defaultTpl.code,
          name: defaultTpl.name,
          description: defaultTpl.description,
        },
        data: defaultTpl.items.map(item => ({
          id: `item-${defaultTpl.code}-${item.code}`,
          code: item.code,
          value: item.value,
          orderIndex: item.orderIndex,
        })),
        isFallback: true,
      });
    }
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در واکشی داده‌های پایه',
    });
  }
});

/**
 * 2. GET /api/master-data
 * Returns all active master categories and their items with graceful fallback.
 */
apiRouter.get('/master-data', async (_req: Request, res: Response) => {
  try {
    const prisma = getPrismaClient();
    const categories = await prisma.masterCategory.findMany({
      where: { isDeleted: false },
      include: {
        items: {
          where: { isActive: true, isDeleted: false },
          orderBy: { orderIndex: 'asc' },
        },
      },
      orderBy: { code: 'asc' },
    });

    res.json({
      success: true,
      count: categories.length,
      data: categories,
    });
  } catch (_error) {
    res.json({
      success: true,
      count: DEFAULT_MASTER_CATEGORIES.length,
      data: DEFAULT_MASTER_CATEGORIES.map(c => ({
        id: `cat-${c.code}`,
        code: c.code,
        name: c.name,
        description: c.description,
        isSystem: true,
        items: c.items.map(it => ({
          id: `item-${c.code}-${it.code}`,
          code: it.code,
          value: it.value,
          orderIndex: it.orderIndex,
          isActive: true,
        })),
      })),
      isFallback: true,
    });
  }
});

/**
 * 3. POST /api/master-data/:categoryCode/items
 * Dynamically adds a new MasterItem to a category with action logging.
 */
apiRouter.post('/master-data/:categoryCode/items', async (req: Request, res: Response) => {
  try {
    const rawCode = String(req.params.categoryCode || '').trim().toUpperCase();
    const normalizedCode = CATEGORY_ALIASES[rawCode] || rawCode;
    const { code, value, orderIndex = 0, metadata } = req.body;

    if (!code || !value) {
      return res.status(400).json({
        success: false,
        error: 'کد و عنوان مقدار پایه الزامی است.',
      });
    }

    const prisma = getPrismaClient();
    const category = await prisma.masterCategory.findFirst({
      where: { code: normalizedCode, isDeleted: false },
    });

    if (!category) {
      return res.status(404).json({
        success: false,
        error: `دسته‌بندی پایه با کد «${normalizedCode}» یافت نشد.`,
      });
    }

    const newItem = await prisma.masterItem.upsert({
      where: {
        categoryId_code: {
          categoryId: category.id,
          code: String(code).trim().toUpperCase(),
        },
      },
      update: {
        value: String(value).trim(),
        orderIndex: Number(orderIndex) || 0,
        metadata: metadata || null,
        isActive: true,
        isDeleted: false,
      },
      create: {
        categoryId: category.id,
        code: String(code).trim().toUpperCase(),
        value: String(value).trim(),
        orderIndex: Number(orderIndex) || 0,
        metadata: metadata || null,
        isActive: true,
      },
    });

    res.status(201).json({
      success: true,
      message: `آیتم «${newItem.value}» با موفقیت در دسته‌بندی ${category.name} ثبت گردید.`,
      data: newItem,
    });
  } catch (error) {
    const rawCode = String(req.params.categoryCode || '').trim().toUpperCase();
    const normalizedCode = CATEGORY_ALIASES[rawCode] || rawCode;
    const { code, value, orderIndex = 0, metadata } = req.body;
    const defaultTpl = DEFAULT_MASTER_CATEGORIES.find(c => c.code === normalizedCode);
    if (defaultTpl && code && value) {
      const normalizedItemCode = String(code).trim().toUpperCase();
      const existingIdx = defaultTpl.items.findIndex(i => i.code === normalizedItemCode);
      const itemRecord = {
        id: `item-${defaultTpl.code}-${normalizedItemCode}`,
        code: normalizedItemCode,
        value: String(value).trim(),
        orderIndex: Number(orderIndex) || defaultTpl.items.length + 1,
        metadata: metadata || null,
        isActive: true,
      };
      if (existingIdx >= 0) {
        defaultTpl.items[existingIdx] = itemRecord;
      } else {
        defaultTpl.items.push(itemRecord);
      }
      await persistInventoryAppState().catch(() => {});
      return res.status(201).json({
        success: true,
        message: `آیتم «${itemRecord.value}» با موفقیت در دسته‌بندی ${defaultTpl.name} ثبت گردید.`,
        data: itemRecord,
      });
    }
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در افزودن آیتم پایه جدید',
    });
  }
});

const DEFAULT_SYSTEM_MENUS = [
  {
    id: 'menu-dashboard',
    title: 'داشبورد و مانیتورینگ کارخانه',
    path: '/dashboard',
    icon: 'LayoutDashboard',
    orderIndex: 1,
    children: [],
  },
  {
    id: 'menu-master-data',
    title: 'مهندسی و اطلاعات پایه (Master Data)',
    path: '/master-data',
    icon: 'Database',
    orderIndex: 2,
    children: [
      { id: 'menu-sub-master-data-items', parentId: 'menu-master-data', title: 'کاتالوگ اقلام و قطعات (Items)', path: '/master-data/items', icon: 'Boxes', orderIndex: 1 },
      { id: 'menu-sub-master-data-work-centers', parentId: 'menu-master-data', title: 'مراکز کاری و ماشین‌آلات (Work Centers)', path: '/master-data/work-centers', icon: 'Factory', orderIndex: 2 },
      { id: 'menu-sub-master-data-categories', parentId: 'menu-master-data', title: 'دسته‌بندی‌های داینامیک پایه', path: '/master-data/categories', icon: 'Sliders', orderIndex: 3 },
    ],
  },
  {
    id: 'menu-production',
    title: 'برنامه‌ریزی و پیشخوان تولید (SAP PP)',
    path: '/production',
    icon: 'Cpu',
    orderIndex: 3,
    children: [
      { id: 'menu-sub-production-matrix', parentId: 'menu-production', title: 'ماتریس مراحل تولید (OP Matrix)', path: '/production/matrix', icon: 'Layers', orderIndex: 1 },
      { id: 'menu-sub-production-wip', parentId: 'menu-production', title: 'موجودی پای‌خط و بین‌ایستگاهی (WIP)', path: '/production/wip', icon: 'GitBranch', orderIndex: 2 },
      { id: 'menu-sub-production-orders', parentId: 'menu-production', title: 'دستور کارهای تولید (Work Orders)', path: '/production/orders', icon: 'FileText', orderIndex: 3 },
      { id: 'menu-sub-production-logs', parentId: 'menu-production', title: 'لاگ ثبت کارکرد و ضایعات شیفت', path: '/production/logs', icon: 'CheckCircle2', orderIndex: 4 },
      { id: 'menu-sub-production-downtime', parentId: 'menu-production', title: 'ثبت و تحلیل توقفات خطوط', path: '/production/downtime', icon: 'AlertTriangle', orderIndex: 5 },
    ],
  },
  {
    id: 'menu-inventory',
    title: 'مدیریت انبار و زنجیره تامین ساپکو',
    path: '/inventory',
    icon: 'Boxes',
    orderIndex: 4,
    children: [],
  },
];

/**
 * 4. GET /api/menus/tree
 * Returns dynamic hierarchical navigation tree from the Menu table with graceful fallback.
 */
apiRouter.get('/menus/tree', async (_req: Request, res: Response) => {
  try {
    const prisma = getPrismaClient();
    const rootMenus = await prisma.menu.findMany({
      where: {
        parentId: null,
        isActive: true,
        isDeleted: false,
      },
      include: {
        children: {
          where: {
            isActive: true,
            isDeleted: false,
          },
          orderBy: {
            orderIndex: 'asc',
          },
        },
      },
      orderBy: {
        orderIndex: 'asc',
      },
    });

    if (rootMenus && rootMenus.length > 0) {
      return res.json({
        success: true,
        count: rootMenus.length,
        data: rootMenus,
      });
    }

    return res.json({
      success: true,
      count: DEFAULT_SYSTEM_MENUS.length,
      data: DEFAULT_SYSTEM_MENUS,
    });
  } catch (_error) {
    res.json({
      success: true,
      count: DEFAULT_SYSTEM_MENUS.length,
      data: DEFAULT_SYSTEM_MENUS,
      isFallback: true,
    });
  }
});

// =========================================================================
// ENTERPRISE SAP PP CORE SERVICES API (MRP, WIP BUFFER, CAPACITY OVERLAPS)
// =========================================================================

/**
 * 1. GET /api/erp-services/work-orders
 * Lists all active WorkOrders from Prisma with their Item and Routing operations with graceful fallback.
 */
apiRouter.get('/erp-services/work-orders', async (_req: Request, res: Response) => {
  try {
    await CapacityPlanningService.detectMachineOverlaps(new Date()).catch(() => {});
    const prisma = getPrismaClient();
    const workOrders = await prisma.workOrder.findMany({
      where: { isDeleted: false },
      include: {
        item: {
          include: {
            routingOperations: {
              where: { isDeleted: false },
              include: { workCenter: true },
              orderBy: { opNumber: 'asc' },
            },
          },
        },
      },
      orderBy: { orderNumber: 'asc' },
    });

    res.json({
      success: true,
      count: workOrders.length,
      data: workOrders,
    });
  } catch (_error) {
    res.json({
      success: true,
      count: 3,
      data: [
        {
          id: 'wo-ecu-asy-01',
          orderNumber: 'WO-1404-1001',
          plannedQuantity: 1500,
          completedQuantity: 600,
          scrapQuantity: 12,
          status: 'IN_PROGRESS',
          startDate: new Date().toISOString(),
          endDate: new Date(Date.now() + 86400000 * 5).toISOString(),
          item: {
            id: 'PRT-FGD-ECU-BRK',
            code: 'SAPCO-ASY-ECU-BRK-01',
            name: 'مجموعه براکت ضدسرقت رایانه موتور (ECU)',
            type: 'FINISHED_GOOD',
            carModel: 'پژو ۲۰۶ / ۲۰۷',
            unit: 'PCS',
            routingOperations: [
              { id: 'op10', opNumber: 10, opCode: 'OP10', opName: 'برش رول و نواربری ورق DC01A', workCenter: { code: 'SLT-1250-01', name: 'خط رول‌بازکن و برش کویل ۱۲۵۰' } },
              { id: 'op20', opNumber: 20, opCode: 'OP20', opName: 'پرس بلنک‌زنی صفحه اصلی و مکمل', workCenter: { code: 'PRS-250-01', name: 'پرس مکانیکی ۲۵۰ تن' } },
              { id: 'op30', opNumber: 30, opCode: 'OP30', opName: 'پرس خم لبه و پانچ سوراخ‌کاری', workCenter: { code: 'PRS-250-01', name: 'پرس مکانیکی ۲۵۰ تن' } },
              { id: 'op40', opNumber: 40, opCode: 'OP40', opName: 'پرس‌جوش مهره M6 و پیچ M6x20 + جوش CO2', workCenter: { code: 'WLD-SPOT-01', name: 'ایستگاه پرس‌جوش و کابین CO2' } },
            ],
          },
        },
        {
          id: 'wo-ecu-main-01',
          orderNumber: 'MO-ECU-MAIN-01',
          plannedQuantity: 1500,
          completedQuantity: 850,
          scrapQuantity: 8,
          status: 'IN_PROGRESS',
          startDate: new Date().toISOString(),
          endDate: new Date(Date.now() + 86400000 * 4).toISOString(),
          item: {
            id: 'PRT-WIP-ECU-MAIN',
            code: 'WIP-ECU-MAIN-BRK',
            name: 'صفحه براکت اصلی ضدسرقت رایانه موتور',
            type: 'SEMI_FINISHED',
            carModel: 'پژو ۲۰۶ / ۲۰۷',
            unit: 'PCS',
            routingOperations: [
              { id: 'mop10', opNumber: 10, opCode: 'OP10', opName: 'برش رول ورق DC01A', workCenter: { code: 'SLT-1250-01', name: 'خط برش کویل ۱۲۵۰' } },
              { id: 'mop20', opNumber: 20, opCode: 'OP20', opName: 'پرس بلنک‌زنی صفحه اصلی', workCenter: { code: 'PRS-250-01', name: 'پرس ۲۵۰ تن' } },
              { id: 'mop30', opNumber: 30, opCode: 'OP30', opName: 'پرس خم لبه استاندارد', workCenter: { code: 'PRS-250-01', name: 'پرس ۲۵۰ تن' } },
              { id: 'mop40', opNumber: 40, opCode: 'OP40', opName: 'پانچ اول و دوم سوراخ‌کاری', workCenter: { code: 'PRS-250-01', name: 'پرس ۲۵۰ تن' } },
              { id: 'mop50', opNumber: 50, opCode: 'OP50', opName: 'پرس‌جوش ۱۵ عدد مهره جوشی M6', workCenter: { code: 'WLD-SPOT-01', name: 'پرس‌جوش ۱۰۰KVA' } },
            ],
          },
        },
        {
          id: 'wo-ecu-comp-01',
          orderNumber: 'MO-ECU-COMP-01',
          plannedQuantity: 1500,
          completedQuantity: 900,
          scrapQuantity: 5,
          status: 'IN_PROGRESS',
          startDate: new Date().toISOString(),
          endDate: new Date(Date.now() + 86400000 * 4).toISOString(),
          item: {
            id: 'PRT-WIP-ECU-COMP',
            code: 'WIP-ECU-COMP-BRK',
            name: 'قطعه مکمل براکت ضدسرقت رایانه موتور',
            type: 'SEMI_FINISHED',
            carModel: 'پژو ۲۰۶ / ۲۰۷',
            unit: 'PCS',
            routingOperations: [
              { id: 'cop10', opNumber: 10, opCode: 'OP10', opName: 'برش ورق از رول DC01A', workCenter: { code: 'SLT-1250-01', name: 'خط برش کویل ۱۲۵۰' } },
              { id: 'cop20', opNumber: 20, opCode: 'OP20', opName: 'پرس بلنک‌زنی قطعه مکمل', workCenter: { code: 'PRS-250-01', name: 'پرس ۲۵۰ تن' } },
              { id: 'cop30', opNumber: 30, opCode: 'OP30', opName: 'خم و پانچ یکپارچه مکمل', workCenter: { code: 'PRS-250-01', name: 'پرس ۲۵۰ تن' } },
              { id: 'cop40', opNumber: 40, opCode: 'OP40', opName: 'پرس‌جوش ۲ عدد پیچ پایه M6x20', workCenter: { code: 'WLD-SPOT-01', name: 'پرس‌جوش ۱۰۰KVA' } },
            ],
          },
        },
      ],
      isFallback: true,
    });
  }
});

/**
 * 2. GET /api/erp-services/mrp/:workOrderId
 * Recursive BOM explosion and Gross Requirement calculation via MrpService.
 */
apiRouter.get('/erp-services/mrp/:workOrderId', async (req: Request, res: Response) => {
  try {
    const { workOrderId } = req.params;
    const result = await MrpService.calculateMaterialRequirements(workOrderId);
    res.json(result);
  } catch (error) {
    console.error('Error in MrpService.calculateMaterialRequirements:', error);
    res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای الگوریتم انفجار BOM (MRP)',
    });
  }
});

/**
 * 3. GET /api/erp-services/wip/:workOrderId/:opId
 * Inter-stage WIP buffer calculation & precedence lock check via WipService.
 */
apiRouter.get('/erp-services/wip/:workOrderId/:opId', async (req: Request, res: Response) => {
  try {
    const { workOrderId, opId } = req.params;
    const result = await WipService.calculateOpBuffer(workOrderId, opId, false);
    if (result.isPrecedenceLocked) {
      return res.status(200).json({
        ...result,
        success: false,
        error: result.errorMessage || 'قفل تقدم: بافر ورودی کافی نیست',
      });
    }
    res.json(result);
  } catch (error) {
    console.error('Error in WipService.calculateOpBuffer:', error);
    res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'قفل تقدم: بافر ورودی کافی نیست',
    });
  }
});

/**
 * 4. GET /api/erp-services/wip-flow/:workOrderId
 * Full work order material flow across all operations for D3.js live visualization.
 */
apiRouter.get('/erp-services/wip-flow/:workOrderId', async (req: Request, res: Response) => {
  try {
    const { workOrderId } = req.params;
    const result = await WipService.getWorkOrderMaterialFlow(workOrderId);
    res.json(result);
  } catch (error) {
    console.error('Error in WipService.getWorkOrderMaterialFlow:', error);
    res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در محاسبه گراف جریان مواد دستور کار',
    });
  }
});

/**
 * 5. POST /api/erp-services/wip-log
 * Allows recording a live ProductionLog in Prisma for an operation to immediately see the D3 Material Flow update!
 */
apiRouter.post('/erp-services/wip-log', async (req: Request, res: Response) => {
  try {
    const { workOrderId, operationId, goodQuantity, scrapQuantity = 0, shiftName = 'شیفت صبح', notes = '' } = req.body;
    const goodNum = Number(goodQuantity);
    const scrapNum = Number(scrapQuantity);
    if (
      !workOrderId ||
      !operationId ||
      !Number.isFinite(goodNum) ||
      goodNum <= 0 ||
      !Number.isFinite(scrapNum) ||
      scrapNum < 0
    ) {
      return res.status(400).json({
        success: false,
        error: 'شناسه دستور کار، مرحله عملیات، تعداد تولید سالم (بزرگتر از صفر) و ضایعات غیرمنفی الزامی و معتبر است.',
      });
    }

    // Check precedence buffer first using WipService!
    const bufferCheck = await WipService.calculateOpBuffer(workOrderId, operationId, false);
    if (bufferCheck.isPrecedenceLocked) {
      return res.status(400).json({
        success: false,
        error: bufferCheck.errorMessage || 'قفل تقدم: بافر ورودی کافی نیست',
        detail: bufferCheck.lockReason,
      });
    }

    const totalAttempt = Number(goodQuantity) + Number(scrapQuantity);
    if (totalAttempt > bufferCheck.wipBufferAvailable) {
      return res.status(400).json({
        success: false,
        error: `تعداد ثبتی (${totalAttempt}) بیشتر از موجودی بافر ورودی آماده (${bufferCheck.wipBufferAvailable} عدد) است.`,
      });
    }

    const prisma = getPrismaClient();
    const createdLog = await prisma.productionLog.create({
      data: {
        workOrderId: bufferCheck.workOrder.id,
        operationId: bufferCheck.currentOperation.id,
        goodQuantity: Number(goodQuantity),
        scrapQuantity: Number(scrapQuantity) || 0,
        operatorId: 'EMP-2045',
        isApproved: true,
        approvedBy: 'مهندس حسینی (تایید مستقیم خط)',
        approvedAt: new Date(),
        shiftName,
        notes: notes || 'ثبت کارکرد زنده از گراف جریان مواد D3',
      },
    });

    const updatedFlow = await WipService.getWorkOrderMaterialFlow(bufferCheck.workOrder.id);
    res.status(201).json({
      success: true,
      message: 'کارکرد تولید با موفقیت ثبت شد و بافر بین‌مرحله‌ای به‌روز گردید.',
      log: createdLog,
      flow: updatedFlow,
    });
  } catch (error) {
    console.error('Error recording WIP log:', error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ثبت کارکرد مرحله',
    });
  }
});

/**
 * 6. GET /api/erp-services/capacity-overlaps
 * Machine overlap detection via CapacityPlanningService.detectMachineOverlaps(date).
 */
apiRouter.get('/erp-services/capacity-overlaps', async (req: Request, res: Response) => {
  try {
    const dateParam = req.query.date ? new Date(String(req.query.date)) : new Date();
    const validDate = isNaN(dateParam.getTime()) ? new Date() : dateParam;
    const result = await CapacityPlanningService.detectMachineOverlaps(validDate);
    res.json(result);
  } catch (error) {
    console.error('Error in CapacityPlanningService.detectMachineOverlaps:', error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در تحلیل تداخل ظرفیت ماشین‌آلات',
    });
  }
});


/**
 * GET /api/wip/diagnostics/stage-balance
 * Diagnostic inspection explaining why an operation's available WIP stage balance is 0,
 * verifying MO -> Production Plan -> OP-1 staging ledger -> 261 issue vouchers.
 */
apiRouter.get('/wip/diagnostics/stage-balance', async (req: Request, res: Response) => {
  try {
    const moId = typeof req.query.moId === 'string' ? req.query.moId.trim() : '';
    const operationId = typeof req.query.operationId === 'string' ? req.query.operationId.trim() : undefined;
    if (!moId) {
      return res.status(400).json({ success: false, error: 'شناسه دستور ساخت (moId) الزامی است.' });
    }

    if (!isDatabaseUrlConfigured()) {
      const mo = manufacturingOrdersStore.find(m => m.id === moId || m.moNumber === moId);
      if (!mo) {
        return res.status(404).json({ success: false, error: 'دستور تولید یافت نشد.' });
      }
      const ops = [...(mo.operations || [])].sort((a, b) => a.stepNumber - b.stepNumber);
      const targetOp = operationId ? ops.find(o => o.id === operationId || o.stepCode === operationId) : ops[0];
      if (!targetOp) {
        return res.status(404).json({ success: false, error: 'مرحله عملیاتی یافت نشد.' });
      }
      const isFirstOp = ops[0]?.id === targetOp.id;
      const availableStationQty = Number(targetOp.waitingInputQty || 0) + Number(targetOp.inProgressQty || 0);
      const issuedDocs = inventoryDocsStore.filter(
        d => d.postingStatus === 'POSTED' && d.documentType === 'ISSUE_RAW_MATERIAL' && (d.referenceNumber === mo.moNumber || d.referenceNumber === mo.id),
      );
      return res.json({
        success: true,
        source: 'IN_MEMORY_FALLBACK',
        data: {
          moId: mo.id,
          moNumber: mo.moNumber,
          moStatus: mo.status,
          targetQty: mo.targetQuantity,
          initialInputQty: mo.initialInputQuantity || 0,
          partId: mo.partId,
          partCode: mo.partCode,
          partName: mo.partName,
          planLink: { linked: Boolean((mo as any).planId), planId: (mo as any).planId || null },
          operation: {
            id: targetOp.id,
            stepNumber: targetOp.stepNumber,
            stepCode: targetOp.stepCode,
            stepName: targetOp.stepName,
            isFirstOp,
            status: targetOp.status,
            waitingInputQty: targetOp.waitingInputQty || 0,
            inProgressQty: targetOp.inProgressQty || 0,
            availableStationQty,
          },
          materialIssues: {
            issuedDocsCount: issuedDocs.length,
            issuedDocumentNumbers: issuedDocs.map(d => d.documentNumber),
            recoverableQty: isFirstOp && availableStationQty <= 0 && issuedDocs.length > 0 ? mo.targetQuantity : 0,
          },
          rootCauseCode: availableStationQty <= 0 ? (issuedDocs.length > 0 ? 'ISSUED_261_NOT_STAGED_TO_OP1' : 'NO_261_MATERIAL_ISSUE_FOR_MO') : 'HEALTHY',
          rootCauseMessageFa:
            availableStationQty <= 0
              ? issuedDocs.length > 0
                ? 'حواله ۲۶۱ ثبت شده اما به موجودی مرحله اول متصل نشده است.'
                : 'هنوز حواله ۲۶۱ برای این دستور تولید ثبت نشده است.'
              : 'موجودی پای ایستگاه آماده ثبت گزارش است.',
          canAutoReconcile: isFirstOp && availableStationQty <= 0 && issuedDocs.length > 0,
          recentLogs: getRecentWipStageDiagnosticLogs({ moId: mo.id, limit: 15 }),
        },
      });
    }

    const diagnostics = await getWipStageBalanceDiagnosticsDb({ moId, operationId });
    return res.json({ success: true, source: 'postgresql', data: diagnostics });
  } catch (error) {
    const status = error instanceof WipServiceError ? error.statusCode : 500;
    return res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در عیب‌یابی موجودی مرحله تولید',
    });
  }
});

/**
 * POST /api/wip/diagnostics/stage-balance/reconcile
 * Safely synchronizes OP-1 stage balance & staging StockBalance from already-posted 261 issues.
 */
apiRouter.post('/wip/diagnostics/stage-balance/reconcile', async (req: Request, res: Response) => {
  try {
    const moId = typeof req.body?.moId === 'string' ? req.body.moId.trim() : '';
    const operationId = typeof req.body?.operationId === 'string' ? req.body.operationId.trim() : undefined;
    const requestedUserId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined;
    if (!moId) {
      return res.status(400).json({ success: false, error: 'شناسه دستور ساخت (moId) الزامی است.' });
    }

    if (!isDatabaseUrlConfigured()) {
      const mo = manufacturingOrdersStore.find(m => m.id === moId || m.moNumber === moId);
      if (!mo) return res.status(404).json({ success: false, error: 'دستور تولید یافت نشد.' });
      const firstOp = [...(mo.operations || [])].sort((a, b) => a.stepNumber - b.stepNumber)[0];
      if (!firstOp) return res.status(400).json({ success: false, error: 'عملیات اول یافت نشد.' });
      const issuedDocs = inventoryDocsStore.filter(
        d => d.postingStatus === 'POSTED' && d.documentType === 'ISSUE_RAW_MATERIAL' && (d.referenceNumber === mo.moNumber || d.referenceNumber === mo.id),
      );
      if (issuedDocs.length === 0) {
        return res.status(409).json({ success: false, error: 'حواله ۲۶۱ ثبت‌شده‌ای برای این دستور یافت نشد.' });
      }
      const addQty = Math.max(0, Number(mo.targetQuantity || 0) - Number(firstOp.waitingInputQty || 0) - Number(firstOp.inProgressQty || 0));
      if (addQty > 0) {
        firstOp.waitingInputQty = Number(firstOp.waitingInputQty || 0) + addQty;
        if (firstOp.status === 'PENDING') firstOp.status = 'READY';
        mo.initialInputQuantity = Number(mo.initialInputQuantity || 0) + addQty;
        if (mo.status === 'PLANNED') mo.status = 'RELEASED';
        await persistProductionWipState().catch(() => undefined);
      }
      return res.json({
        success: true,
        source: 'IN_MEMORY_FALLBACK',
        message: `موجودی مرحله اول به میزان ${addQty} عدد همگام‌سازی شد.`,
        data: { reconciledQty: addQty, mo },
      });
    }

    const result = await reconcileZeroStageBalanceFromIssuedMaterialsDb({ moId, operationId, requestedUserId });
    return res.json({
      success: true,
      source: 'postgresql',
      message: `موجودی مرحله اول (OP-1) از حواله‌های ۲۶۱ ثبت‌شده به میزان ${result.reconciledQty.toLocaleString('fa-IR')} عدد با موفقیت همگام‌سازی شد.`,
      data: result,
    });
  } catch (error) {
    const status = error instanceof WipServiceError ? error.statusCode : 500;
    return res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در همگام‌سازی خودکار موجودی مرحله اول',
    });
  }
});

/**
 * POST /api/wip/identity-links
 * Explicitly maps one snapshot WIP order and all its operations to normalized
 * production records. This endpoint does not post inventory or production quantities.
 */
apiRouter.get('/wip/production-posting-context', async (req: Request, res: Response) => {
  try {
    const wipMoId = typeof req.query.wipMoId === 'string' ? req.query.wipMoId.trim() : '';
    if (!wipMoId) {
      return res.status(400).json({ success: false, error: 'شناسه دستور ساخت (wipMoId) الزامی است.' });
    }

    if (!isDatabaseUrlConfigured()) {
      const wipOrder = manufacturingOrdersStore.find(order => order.id === wipMoId || order.moNumber === wipMoId);
      if (!wipOrder) return res.status(404).json({ success: false, error: 'دستور WIP یافت نشد.' });
      const fallbackCtx = getFallbackWipPostingContext(wipOrder.id, shiftsStore, operatorsStore, machinesStore);
      return res.json({ success: true, data: fallbackCtx });
    }

    const ctx = await getWipPostingContextDb(wipMoId);
    if (!ctx) {
      return res.status(404).json({ success: false, error: 'دستور ساخت در پایگاه داده یافت نشد.' });
    }
    return res.json({ success: true, data: ctx });
  } catch (error) {
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'خطا در دریافت اطلاعات ثبت تولید' });
  }
});

apiRouter.post('/wip/identity-links', async (req: Request, res: Response) => {
  try {
    const { wipManufacturingOrderId, manufacturingOrderId, createdBy, notes } = req.body || {};
    if (
      typeof wipManufacturingOrderId !== 'string' || !wipManufacturingOrderId.trim() ||
      typeof manufacturingOrderId !== 'string' || !manufacturingOrderId.trim()
    ) {
      return res.status(400).json({
        success: false,
        error: 'شناسه دستور ساخت WIP و شناسه دستور ساخت دیتابیس الزامی است.',
      });
    }

    const result = await linkWipManufacturingOrderToRelational(
      wipManufacturingOrderId.trim(),
      manufacturingOrderId.trim(),
      typeof createdBy === 'string' ? createdBy : undefined,
      typeof notes === 'string' ? notes : undefined,
    );
    return res.status(201).json({
      success: true,
      message: 'ارتباط هویتی دستور ساخت و تمام عملیات آن با موفقیت ثبت شد.',
      data: result,
      inventoryPosted: false,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'خطا در ایجاد ارتباط هویتی WIP';
    const status = /not found/i.test(message) ? 404 : 409;
    return res.status(status).json({ success: false, error: message, inventoryPosted: false });
  }
});

/**
 * 7. GET /api/test-erp-flow
 * Executes the End-to-End Integration Test Suite for MrpService, WipService, and CapacityPlanningService.
 */
apiRouter.get('/test-erp-flow', async (_req: Request, res: Response) => {
  try {
    const report = await runErpIntegrationTest();
    res.status(report.success ? 200 : 500).json(report);
  } catch (error) {
    console.error('Error in /api/test-erp-flow:', error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در اجرای تست یکپارچه ERP',
    });
  }
});

// ---------------------------------------------------------------------------
// Workspace Personalization Preferences (Customizable Sidebar + Fiori Launchpad)
// Persisted in PostgreSQL SystemSetting table (key = WORKSPACE_PREFS:<scope>)
// ---------------------------------------------------------------------------
const workspacePreferencesMemoryStore = new Map<string, Record<string, unknown>>();

function normalizeWorkspacePrefScope(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  const cleaned = s.replace(/[^a-zA-Z0-9._:@-]/g, '').slice(0, 80);
  return cleaned || 'GLOBAL';
}

apiRouter.get('/workspace/preferences', async (req: Request, res: Response) => {
  try {
    const scope = normalizeWorkspacePrefScope(req.query.scope);
    const settingKey = `WORKSPACE_PREFS:${scope}`;

    if (isDatabaseUrlConfigured()) {
      try {
        const prisma = getPrismaClient();
        const row = await prisma.systemSetting.findUnique({ where: { key: settingKey } });
        if (row?.value) {
          const parsed = JSON.parse(row.value);
          return res.json({
            success: true,
            scope,
            data: parsed,
            updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
          });
        }
        return res.json({ success: true, scope, data: null, updatedAt: null });
      } catch (dbErr) {
        if (!isMissingRelationError(dbErr)) {
          console.warn('workspace/preferences GET DB fallback:', dbErr);
        }
      }
    }

    const mem = workspacePreferencesMemoryStore.get(settingKey) || null;
    return res.json({ success: true, scope, data: mem, updatedAt: null });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در خواندن تنظیمات شخصی‌سازی محیط کار',
    });
  }
});

apiRouter.put('/workspace/preferences', async (req: Request, res: Response) => {
  try {
    const scope = normalizeWorkspacePrefScope(req.body?.scope ?? req.query.scope);
    const payload = req.body?.preferences ?? req.body?.data ?? req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({
        success: false,
        error: 'ساختار تنظیمات شخصی‌سازی نامعتبر است.',
      });
    }

    const settingKey = `WORKSPACE_PREFS:${scope}`;
    const serialized = JSON.stringify(payload);
    if (serialized.length > 250_000) {
      return res.status(400).json({
        success: false,
        error: 'حجم تنظیمات بیش از حد مجاز است.',
      });
    }

    workspacePreferencesMemoryStore.set(settingKey, payload as Record<string, unknown>);

    if (isDatabaseUrlConfigured()) {
      try {
        const prisma = getPrismaClient();
        const saved = await prisma.systemSetting.upsert({
          where: { key: settingKey },
          create: {
            key: settingKey,
            value: serialized,
            category: 'WORKSPACE_PREFS',
            description: `تنظیمات شخصی‌سازی منو و لانچ‌پد (${scope})`,
          },
          update: {
            value: serialized,
            category: 'WORKSPACE_PREFS',
          },
        });
        invalidateAllApiReadCache();
        return res.json({
          success: true,
          scope,
          data: payload,
          updatedAt: saved.updatedAt ? new Date(saved.updatedAt).toISOString() : new Date().toISOString(),
        });
      } catch (dbErr) {
        if (!isMissingRelationError(dbErr)) {
          console.warn('workspace/preferences PUT DB fallback:', dbErr);
        }
      }
    }

    invalidateAllApiReadCache();
    return res.json({
      success: true,
      scope,
      data: payload,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'خطا در ذخیره تنظیمات شخصی‌سازی محیط کار',
    });
  }
});










