/**
 * KPIMS — PostgreSQL-Backed MRP Runtime Read Model (WP-MRP-1C Workstream A)
 *
 * Loads a consistent snapshot of production, inventory, reservations, coils,
 * contracts, customer orders, and direct final-op FG receipt transactions from
 * PostgreSQL so `runFullMrp` and `checkMoMaterialAvailability` never rely on
 * stale in-memory `inventoryDocsStore` when PostgreSQL is active.
 *
 * Design rules:
 * - Reuses existing authoritative DB query helpers (`queryDetailedStockBalancesFromDb`,
 *   `queryInventoryDocumentsFromDb`, `queryReservationsFromDb`,
 *   `queryContractsAndSapcoAccountFromDb`, `mapRelationalMoToWipDto`,
 *   `mapRelationalTransferToDto`) rather than introducing a second balance engine.
 * - Executes inside `prisma.$transaction` when available for read consistency.
 * - Never fabricates missing `dueDate` values on customer order lines.
 * - Captures direct PostgreSQL final-op FG receipts (`InventoryTransaction` with
 *   `manufacturingOrderId != null`, `transactionType = INBOUND`, `FINISHED_GOODS`)
 *   so `postWipProductionDb` completions are reconciled accurately against
 *   `mo.completedQuantity` without double-counting with `WH-FINISHED` stock.
 */

import { Prisma } from '@prisma/client';
import {
  Part,
  Routing,
  SapcoCoilReceipt,
  PhysicalCoil,
  SapcoContract,
  InventoryDocument,
  InventoryReservation,
  DetailedStockBalance,
  ReversalPhysicalDisposition,
} from '../types/inventory';
import { CustomerOrder } from '../types/productionPlanning';
import { ManufacturingOrder, WipTransfer } from '../types/productionWip';
import { AdvancedBomDefinition } from '../types/bomAndParallelFlow';
import {
  mapDbBomToAdvancedBom,
  mapDbPartRouteToRouting,
} from './services/engineeringMasterDataService';
import {
  MrpPurchaseRequisitionLineSnapshot,
  MrpPurchaseRequisitionReceiptLinkSnapshot,
  PurchaseRequisitionLineStatus,
  PurchaseRequisitionStatus,
  PrSupplySource,
} from '../types/mrp';
import {
  MrpProductionFgReceiptRecord,
  MrpRuntimeStoresSnapshot,
} from './mrpEngine';
import {
  queryDetailedStockBalancesFromDb,
  queryInventoryDocumentsFromDb,
  queryReservationsFromDb,
  queryContractsAndSapcoAccountFromDb,
} from './services/inventoryLedgerService';
import {
  mapRelationalMoToWipDto,
  mapRelationalTransferToDto,
} from './services/productionWipService';
import {
  loadPrTrackingContextInTx,
  reconcilePrLinesWithTrackingContext,
  ReconciledPrLineResult,
} from './services/prReceiptReconciliation';

export interface LoadMrpSnapshotContext {
  mapDbDocumentToInventoryDocument: (
    dbDoc: any,
    auditPostedDoc?: Partial<InventoryDocument> | null
  ) => InventoryDocument;
  fallbackParts?: Part[];
  fallbackRoutings?: Routing[];
  fallbackCoils?: SapcoCoilReceipt[];
  fallbackBoms?: AdvancedBomDefinition[];
}

function mapDbPartToErpPart(dbPart: any, fallbackByCode: Map<string, Part>): Part {
  const code = String(dbPart.partNumber || dbPart.code || dbPart.id);
  const existing = fallbackByCode.get(code.trim().toUpperCase());
  const rawCategory = String(dbPart.category || existing?.category || 'FINISHED_GOOD');
  const category = (
    rawCategory === 'RAW_MATERIAL' ||
    rawCategory === 'WIP_PART' ||
    rawCategory === 'FINISHED_GOOD' ||
    rawCategory === 'CONSUMABLE'
      ? rawCategory
      : existing?.category || 'FINISHED_GOOD'
  ) as Part['category'];
  const unitCode = String(dbPart.unit?.code || existing?.unit || 'PCS');
  const unit = (unitCode === 'KG' || unitCode === 'M' ? unitCode : 'PCS') as Part['unit'];
  const rawGrossNum =
    dbPart.weightGrossKg !== null && dbPart.weightGrossKg !== undefined
      ? Number(dbPart.weightGrossKg)
      : undefined;
  const rawNetNum =
    dbPart.weightNetKg !== null && dbPart.weightNetKg !== undefined
      ? Number(dbPart.weightNetKg)
      : undefined;
  const resolvedWeightKg =
    rawGrossNum !== undefined && Number.isFinite(rawGrossNum) && rawGrossNum > 0
      ? rawGrossNum
      : rawNetNum !== undefined && Number.isFinite(rawNetNum) && rawNetNum > 0
        ? rawNetNum
        : rawGrossNum !== undefined && Number.isFinite(rawGrossNum)
          ? rawGrossNum
          : existing?.weightPerUnitKg ?? 0;

  const rawCarModel =
    typeof dbPart.carModel === 'string' && dbPart.carModel.trim() !== ''
      ? dbPart.carModel.trim()
      : undefined;

  return {
    ...(existing || {}),
    id: dbPart.id,
    code,
    name: dbPart.name || existing?.name || code,
    category,
    carModel: rawCarModel || existing?.carModel || 'عمومی',
    unit,
    materialGrade: dbPart.material?.grade || existing?.materialGrade,
    thicknessMm:
      dbPart.thicknessMm !== null && dbPart.thicknessMm !== undefined
        ? Number(dbPart.thicknessMm)
        : existing?.thicknessMm,
    weightPerUnitKg: resolvedWeightKg,
    minStock:
      dbPart.minSafetyStock !== null && dbPart.minSafetyStock !== undefined
        ? Number(dbPart.minSafetyStock)
        : existing?.minStock ?? 0,
    leadTimeDays:
      dbPart.leadTimeDays !== null && dbPart.leadTimeDays !== undefined
        ? Number(dbPart.leadTimeDays)
        : existing?.leadTimeDays,
  };
}

function mapDbPhysicalCoil(row: any): PhysicalCoil {
  return {
    id: row.id,
    coilId: row.coilId,
    coilPackNumber: row.coilPackNumber || row.coilId,
    partId: row.partId,
    partCode: row.part?.partNumber || row.partId,
    partName: row.part?.name || row.part?.partNumber || row.partId,
    materialGrade: row.material?.grade || row.part?.material?.grade || '',
    thicknessMm: Number(row.thicknessMm || 0),
    widthMm: Number(row.widthMm || 0),
    heatNumber: row.heatNumber || '',
    originalWeightKg: Number(row.originalWeightKg || 0),
    remainingWeightKg: Number(row.remainingWeightKg || 0),
    warehouseId: row.warehouse?.code || row.warehouseId,
    warehouseName: row.warehouse?.name || row.warehouse?.code || row.warehouseId,
    warehouseLocationCode: row.warehouseLocation?.code || undefined,
    ownership: (row.ownership || 'COMPANY_OWNED') as PhysicalCoil['ownership'],
    qualityStatus: (row.qualityStatus || 'AVAILABLE') as PhysicalCoil['qualityStatus'],
    physicalStatus: (row.physicalStatus || 'AVAILABLE') as PhysicalCoil['physicalStatus'],
    supplierName: row.supplierName || 'ساپکو',
    receiptDate: row.receiptDate ? new Date(row.receiptDate).toISOString() : new Date().toISOString(),
    allocations: Array.isArray(row.contractAllocations)
      ? row.contractAllocations.map((a: any) => ({
          id: a.id,
          coilId: row.coilId || row.id,
          contractId: a.contractId,
          contractNumber: a.contract?.contractNumber || a.contractId,
          allocatedWeightKg: Number(a.allocatedWeightKg || 0),
          ownership: (a.ownership || row.ownership || 'COMPANY_OWNED') as PhysicalCoil['ownership'],
          sourceDocumentId: a.sourceDocumentId || undefined,
          notes: a.notes || undefined,
          createdAt: a.createdAt
            ? new Date(a.createdAt).toISOString()
            : a.allocatedAt
              ? new Date(a.allocatedAt).toISOString()
              : row.receiptDate
                ? new Date(row.receiptDate).toISOString()
                : undefined,
        }))
      : [],
  };
}

function mapDbCustomerOrderToPlanningOrder(order: any): CustomerOrder {
  const statusMap: Record<string, CustomerOrder['status']> = {
    DRAFT: 'OPEN',
    CONFIRMED: 'OPEN',
    IN_PRODUCTION: 'ACTIVE',
    ACTIVE: 'ACTIVE',
    PARTIALLY_FULFILLED: 'PARTIALLY_FULFILLED',
    COMPLETED: 'FULFILLED',
    FULFILLED: 'FULFILLED',
    SUSPENDED: 'SUSPENDED',
    TERMINATED: 'TERMINATED',
    CANCELLED: 'CANCELLED',
  };
  const rawOrderDue = order.requestedDeliveryDate ?? order.dueDate ?? null;
  const orderDueIso =
    rawOrderDue instanceof Date && !Number.isNaN(rawOrderDue.getTime())
      ? rawOrderDue.toISOString().slice(0, 10)
      : typeof rawOrderDue === 'string'
        ? rawOrderDue.trim()
        : '';

  const lines: CustomerOrder['lines'] = (order.orderLines || []).map((line: any, idx: number) => {
    const orderedQuantity = Number(line.orderedQty ?? line.orderedQuantity ?? 0);
    const deliveredQuantity = Number(line.deliveredQty ?? line.deliveredQuantity ?? 0);
    const remainingQuantity = Math.max(0, orderedQuantity - deliveredQuantity);
    // Preserve missing/null due date honestly — NEVER fabricate a fallback date!
    const rawLineDue = line.requestedDate ?? line.dueDate ?? rawOrderDue ?? null;
    const dueDate =
      rawLineDue instanceof Date && !Number.isNaN(rawLineDue.getTime())
        ? rawLineDue.toISOString().slice(0, 10)
        : typeof rawLineDue === 'string'
          ? rawLineDue.trim()
          : '';
    return {
      id: line.id || `${order.id}-L${idx + 1}`,
      orderId: order.id,
      partId: line.partId,
      partCode: line.part?.partNumber || line.partCode || line.partId,
      partName: line.part?.name || line.partName || line.part?.partNumber || line.partId,
      orderedQuantity,
      deliveredQuantity,
      remainingQuantity,
      dueDate,
    };
  });

  const rawStatus = String(order.documentStatus || order.status || 'CONFIRMED');
  const priorityNum = Number(order.priority ?? 2);
  const priority: CustomerOrder['priority'] =
    priorityNum <= 1 ? 1 : priorityNum >= 3 ? 3 : 2;
  const createdAt =
    order.createdAt instanceof Date
      ? order.createdAt.toISOString()
      : typeof order.createdAt === 'string' && order.createdAt
        ? order.createdAt
        : new Date().toISOString();

  return {
    id: order.id,
    orderNumber: order.orderNumber || order.id,
    customerName: order.customer?.name || order.customerName || 'مشتری',
    contractNumber: order.customerContractNumber || order.contractNumber || '',
    orderDate:
      order.orderDate instanceof Date
        ? order.orderDate.toISOString().slice(0, 10)
        : typeof order.orderDate === 'string'
          ? order.orderDate
          : '',
    dueDate: orderDueIso,
    priority,
    status: statusMap[rawStatus] || 'OPEN',
    lines,
    createdAt,
  };
}

function mapWipDtoToPlanningMo(dto: any): ManufacturingOrder {
  const nowIso = new Date().toISOString();
  return {
    id: dto.id,
    moNumber: dto.moNumber,
    partId: dto.partId,
    partCode: dto.partCode,
    partName: dto.partName,
    targetQuantity: Number(dto.targetQuantity ?? 0),
    initialInputQuantity: Number(dto.initialInputQuantity ?? dto.targetQuantity ?? 0),
    completedQuantity: Number(dto.completedQuantity ?? 0),
    totalScrapQuantity: Number(dto.totalScrapQuantity ?? dto.scrapQuantity ?? 0),
    totalReworkQuantity: Number(dto.totalReworkQuantity ?? 0),
    totalRejectedQuantity: Number(dto.totalRejectedQuantity ?? 0),
    routingId: dto.routingId || '',
    routingVersion: dto.routingVersion || 'V1',
    parentMoId: dto.parentMoId,
    parentMoNumber: dto.parentMoNumber,
    bomId: dto.bomId,
    status: dto.status || 'IN_PROGRESS',
    startDate: dto.startDate || '',
    dueDate: dto.dueDate || '',
    closedAt: dto.closedAt,
    operations: Array.isArray(dto.operations) ? dto.operations : [],
    notes: dto.notes,
    version: dto.version,
    createdBy: dto.createdBy || 'SYSTEM',
    createdAt: dto.createdAt || nowIso,
    updatedAt: dto.updatedAt || nowIso,
  };
}

function mapTransferDtoToPlanningTransfer(dto: any): WipTransfer {
  return {
    id: dto.id,
    transferNumber: dto.transferNumber,
    moId: dto.moId,
    moNumber: dto.moNumber,
    partId: dto.partId,
    partCode: dto.partCode,
    partName: dto.partName,
    fromOperationId: dto.fromOperationId || '',
    fromStepNumber: Number(dto.fromStepNumber || 0),
    fromStepName: dto.fromStepName || '',
    fromLocation: dto.fromLocation || dto.fromWarehouseId || '',
    toOperationId: dto.toOperationId || '',
    toStepNumber: Number(dto.toStepNumber || 0),
    toStepName: dto.toStepName || '',
    toLocation: dto.toLocation || dto.toWarehouseId || '',
    quantity: Number(dto.quantity || 0),
    status: dto.status,
    dispatchedAt: dto.dispatchedAt || '',
    receivedAt: dto.receivedAt,
    dispatchedBy: dto.dispatchedBy || '',
    receivedBy: dto.receivedBy,
    notes: dto.notes,
  };
}

async function safeFindMany(delegate: any, args: any): Promise<any[]> {
  if (!delegate || typeof delegate.findMany !== 'function') return [];
  const rows = await delegate.findMany(args);
  return Array.isArray(rows) ? rows : [];
}

function decimalToExactString(val: unknown, fallback = '0'): string {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object' && val !== null && 'toString' in val) {
    return String((val as { toString: () => string }).toString()).trim() || fallback;
  }
  const s = String(val).trim();
  return s || fallback;
}

function decimalToNullableExactString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'object' && val !== null && 'toString' in val) {
    const s = String((val as { toString: () => string }).toString()).trim();
    return s || null;
  }
  const s = String(val).trim();
  return s || null;
}

function mapDbPrLineToSnapshot(
  row: any,
  reconciled?: ReconciledPrLineResult
): MrpPurchaseRequisitionLineSnapshot {
  const receiptLinks: MrpPurchaseRequisitionReceiptLinkSnapshot[] = Array.isArray(row.receiptLinks)
    ? row.receiptLinks.map((rl: any) => {
        const recLink = reconciled?.links.get(String(rl.id));
        return {
          id: String(rl.id),
          inventoryDocumentId: String(rl.inventoryDocumentId),
          inventoryDocumentNumber: rl.inventoryDocument?.documentNumber || undefined,
          documentStatus: rl.inventoryDocument?.documentStatus || undefined,
          postingStatus: rl.inventoryDocument?.postingStatus || undefined,
          documentIsReversed:
            typeof rl.inventoryDocument?.isReversed === 'boolean'
              ? rl.inventoryDocument.isReversed
              : undefined,
          inventoryDocumentLineId: String(rl.inventoryDocumentLineId),
          lineQuantity:
            rl.inventoryDocumentLine?.quantity !== undefined &&
            rl.inventoryDocumentLine?.quantity !== null
              ? decimalToExactString(rl.inventoryDocumentLine.quantity)
              : undefined,
          lineWeightKg:
            rl.inventoryDocumentLine?.weightKg !== undefined
              ? decimalToNullableExactString(rl.inventoryDocumentLine.weightKg)
              : null,
          lineQualityStatus: rl.inventoryDocumentLine?.qualityStatus || undefined,
          physicalCoilId: rl.inventoryDocumentLine?.physicalCoilId ?? null,
          materialLotId: rl.inventoryDocumentLine?.materialLotId ?? null,
          creditedQty: decimalToExactString(rl.creditedQty, '0'),
          creditedWeightKg: decimalToNullableExactString(rl.creditedWeightKg),
          isReversed: Boolean(rl.isReversed),
          effectiveAcceptedQty: recLink?.breakdown.acceptedQty,
          effectiveQuarantinedQty: recLink?.breakdown.quarantinedQty,
          effectiveRejectedQty: recLink?.breakdown.rejectedQty,
          effectiveScrapQty: recLink?.breakdown.scrapQty,
          effectiveReturnedQty: recLink?.breakdown.returnedQty,
          effectiveQualityStatus: recLink?.effectiveQualityStatus,
        };
      })
    : [];

  let requiredDate: string | null = null;
  if (row.requiredDate instanceof Date && !Number.isNaN(row.requiredDate.getTime())) {
    requiredDate = row.requiredDate.toISOString();
  } else if (typeof row.requiredDate === 'string' && row.requiredDate.trim()) {
    requiredDate = row.requiredDate.trim();
  }

  return {
    id: String(row.id),
    requisitionId: String(row.requisitionId),
    prNumber: String(row.requisition?.prNumber || row.requisitionId),
    requisitionStatus: String(
      row.requisition?.status || row.status || 'OPEN'
    ) as PurchaseRequisitionStatus,
    lineNumber: Number(row.lineNumber ?? 1),
    lineStatus: String(row.status || 'OPEN') as PurchaseRequisitionLineStatus,
    partId: String(row.partId),
    partCode: String(row.part?.partNumber || row.partCode || row.partId),
    partName: String(row.part?.name || row.part?.partNumber || row.partId),
    materialGrade: row.part?.material?.grade || null,
    thicknessMm:
      row.part?.thicknessMm !== null && row.part?.thicknessMm !== undefined
        ? Number(row.part.thicknessMm)
        : null,
    unitId: String(row.unitId),
    unitCode: String(row.unit?.code || row.part?.unit?.code || 'PCS'),
    requestedQty: decimalToExactString(row.requestedQty, '0'),
    requestedWeightKg: decimalToNullableExactString(row.requestedWeightKg),
    receivedQty: decimalToExactString(row.receivedQty, '0'),
    receivedWeightKg: decimalToNullableExactString(row.receivedWeightKg),
    effectiveBreakdown: reconciled?.breakdown,
    requiredDate,
    supplySource: String(row.supplySource || 'MARKET_PURCHASE') as PrSupplySource,
    materialContractId: row.materialContractId ? String(row.materialContractId) : null,
    materialContractNumber: row.materialContract?.contractNumber || null,
    materialContractStatus: row.materialContract?.status || null,
    receiptLinks,
  };
}

interface OptionalMrpTablesAvailability {
  hasPurchaseRequisitionLines: boolean;
  hasPartRoutes: boolean;
  hasBoms: boolean;
}

const DEFAULT_OPTIONAL_MRP_TABLES: OptionalMrpTablesAvailability = {
  hasPurchaseRequisitionLines: true,
  hasPartRoutes: true,
  hasBoms: true,
};

/**
 * Checks whether optional/newly-migrated MRP tables exist in PostgreSQL BEFORE
 * entering a `RepeatableRead` interactive transaction.
 *
 * Why this is critical: in PostgreSQL, querying any missing relation (`42P01` /
 * Prisma `P2021`) inside an interactive transaction immediately aborts the
 * entire transaction (`25P02`), causing concurrent `Promise.all` queries such as
 * `inventoryDocument.findMany` to fail with a misleading table-not-found error.
 */
async function detectOptionalMrpTables(prisma: any): Promise<OptionalMrpTablesAvailability> {
  if (typeof prisma?.$queryRawUnsafe !== 'function') {
    return DEFAULT_OPTIONAL_MRP_TABLES;
  }
  try {
    const rows: any = await prisma.$queryRawUnsafe(
      `SELECT
        to_regclass('public.purchase_requisition_lines')::text AS pr_lines,
        to_regclass('public.purchase_requisition_receipt_links')::text AS pr_links,
        to_regclass('public.part_routes')::text AS part_routes,
        to_regclass('public.boms')::text AS boms`
    );
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row || typeof row !== 'object') {
      return DEFAULT_OPTIONAL_MRP_TABLES;
    }
    const availability: OptionalMrpTablesAvailability = {
      hasPurchaseRequisitionLines: Boolean(row.pr_lines && row.pr_links),
      hasPartRoutes: Boolean(row.part_routes),
      hasBoms: Boolean(row.boms),
    };
    if (!availability.hasPurchaseRequisitionLines) {
      console.warn(
        '[KPIMS MRP] Table public.purchase_requisition_lines (or receipt links) is not present in the active PostgreSQL database; continuing MRP snapshot without PR lines until migration is applied.'
      );
    }
    if (!availability.hasPartRoutes || !availability.hasBoms) {
      console.warn(
        `[KPIMS MRP] Engineering tables partially unavailable (part_routes=${availability.hasPartRoutes}, boms=${availability.hasBoms}); falling back to snapshot engineering context where needed.`
      );
    }
    return availability;
  } catch {
    // Non-PostgreSQL or unit-test mock client without to_regclass support
    return DEFAULT_OPTIONAL_MRP_TABLES;
  }
}

async function loadSnapshotUsingClient(
  tx: any,
  context: LoadMrpSnapshotContext,
  tableCaps: OptionalMrpTablesAvailability = DEFAULT_OPTIONAL_MRP_TABLES
): Promise<MrpRuntimeStoresSnapshot> {
  const [
    balanceResult,
    inventoryDocs,
    reservations,
    contractsResult,
    dbParts,
    dbPhysicalCoils,
    dbMos,
    dbTransfers,
    dbCustomerOrders,
    dbProductionFgTxs,
    dbPurchaseRequisitionLines,
    dbMpsPlanLines,
  ] = await Promise.all([
    queryDetailedStockBalancesFromDb(tx),
    queryInventoryDocumentsFromDb(tx, context.mapDbDocumentToInventoryDocument),
    queryReservationsFromDb(tx),
    queryContractsAndSapcoAccountFromDb(tx),
    safeFindMany(tx.part, {
      where: { active: true },
      include: { unit: true, material: true },
    }),
    safeFindMany(tx.physicalCoil, {
      include: {
        part: { include: { material: true } },
        material: true,
        warehouse: true,
        warehouseLocation: true,
        contractAllocations: { include: { contract: true } },
      },
    }),
    safeFindMany(tx.manufacturingOrder, {
      include: {
        part: { include: { unit: true } },
        route: { select: { id: true, version: true } },
        parentMo: { select: { id: true, moNumber: true } },
        outputWarehouse: true,
        outputLocation: true,
        operations: {
          orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }],
          include: {
            operation: true,
            plannedMachine: true,
            plannedDie: true,
            warehouse: true,
            location: true,
            routeOperation: true,
          },
        },
        transfers: true,
      },
      orderBy: [{ createdAt: 'desc' }],
    }),
    safeFindMany(tx.productionTransfer, {
      include: {
        manufacturingOrder: { select: { id: true, moNumber: true } },
        part: { select: { id: true, partNumber: true, name: true } },
        fromWarehouse: { select: { id: true, code: true, name: true } },
        toWarehouse: { select: { id: true, code: true, name: true } },
        fromLocation: { select: { id: true, code: true } },
        toLocation: { select: { id: true, code: true } },
      },
      orderBy: [{ dispatchedAt: 'desc' }],
      take: 1000,
    }),
    safeFindMany(tx.customerOrder, {
      where: { documentStatus: { notIn: ['CANCELLED'] } },
      include: {
        customer: { select: { id: true, name: true } },
        orderLines: {
          where: { status: { notIn: ['CANCELLED'] } },
          include: { part: { include: { unit: true } } },
          orderBy: [{ lineNumber: 'asc' }],
        },
      },
    }),
    safeFindMany(tx.inventoryTransaction, {
      where: {
        manufacturingOrderId: { not: null },
        postingStatus: 'POSTED',
        warehouse: { type: 'FINISHED_GOODS' },
      },
      include: {
        warehouse: { select: { id: true, code: true, type: true } },
        part: { select: { id: true, partNumber: true } },
        manufacturingOrder: { select: { id: true, moNumber: true } },
      },
    }),
    tableCaps.hasPurchaseRequisitionLines
      ? safeFindMany(tx.purchaseRequisitionLine, {
          include: {
            requisition: {
              select: {
                id: true,
                prNumber: true,
                status: true,
                createdAt: true,
              },
            },
            part: {
              include: {
                unit: true,
                material: true,
              },
            },
            unit: {
              select: {
                id: true,
                code: true,
                name: true,
              },
            },
            materialContract: {
              select: {
                id: true,
                contractNumber: true,
                status: true,
                materialId: true,
              },
            },
            receiptLinks: {
              include: {
                inventoryDocument: {
                  select: {
                    id: true,
                    documentNumber: true,
                    documentStatus: true,
                    postingStatus: true,
                    isReversed: true,
                  },
                },
                inventoryDocumentLine: {
                  select: {
                    id: true,
                    partId: true,
                    physicalCoilId: true,
                    materialLotId: true,
                    quantity: true,
                    weightKg: true,
                    qualityStatus: true,
                  },
                },
              },
            },
          },
          orderBy: [{ createdAt: 'asc' }, { lineNumber: 'asc' }],
        })
      : Promise.resolve([]),
    safeFindMany(tx.productionPlanLine, {
      where: {
        customerOrderLineId: null,
        status: { notIn: ['COMPLETED', 'CANCELLED'] },
        plan: { status: { in: ['DRAFT', 'APPROVED'] } },
      },
      include: {
        plan: { select: { id: true, planNumber: true, title: true, endDate: true } },
        part: { select: { id: true, partNumber: true, name: true } },
        manufacturingOrders: {
          where: { status: { not: 'CANCELLED' } },
          select: { completedQty: true },
        },
      },
    }),
  ]);

  const fallbackParts = context.fallbackParts || [];
  const fallbackPartByCode = new Map<string, Part>(
    fallbackParts.map(p => [String(p.code || '').trim().toUpperCase(), p])
  );
  const parts: Part[] =
    dbParts.length > 0
      ? dbParts.map((p: any) => mapDbPartToErpPart(p, fallbackPartByCode))
      : fallbackParts;

  const physicalCoils: PhysicalCoil[] = dbPhysicalCoils.map(mapDbPhysicalCoil);
  const contracts: SapcoContract[] = Array.isArray(contractsResult?.contracts)
    ? contractsResult.contracts
    : [];

  const nowIso = new Date().toISOString();
  const manufacturingOrders: ManufacturingOrder[] = dbMos.map((row: any): ManufacturingOrder => {
    try {
      return mapWipDtoToPlanningMo(mapRelationalMoToWipDto(row));
    } catch {
      return {
        id: row.id,
        moNumber: row.moNumber,
        partId: row.partId,
        partCode: row.part?.partNumber || row.partId,
        partName: row.part?.name || row.part?.partNumber || row.partId,
        targetQuantity: Number(row.targetQty ?? row.targetQuantity ?? 0),
        initialInputQuantity: Number(row.initialInputQty ?? row.targetQty ?? row.targetQuantity ?? 0),
        completedQuantity: Number(row.completedQty ?? row.completedQuantity ?? 0),
        totalScrapQuantity: Number(row.scrapQty ?? row.scrapQuantity ?? 0),
        totalReworkQuantity: Number(row.totalReworkQty ?? 0),
        totalRejectedQuantity: Number(row.totalRejectedQty ?? 0),
        routingId: row.routeId || '',
        routingVersion: row.route?.version || 'V1',
        parentMoId: row.parentMoId || undefined,
        parentMoNumber: row.parentMo?.moNumber || undefined,
        bomId: row.bomId || undefined,
        status: row.status || 'IN_PROGRESS',
        startDate: row.scheduledStartDate ? new Date(row.scheduledStartDate).toISOString().slice(0, 10) : '',
        dueDate: row.scheduledEndDate ? new Date(row.scheduledEndDate).toISOString().slice(0, 10) : '',
        operations: [],
        createdBy: row.createdByName || 'SYSTEM',
        createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : nowIso,
        updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : nowIso,
      };
    }
  });

  const wipTransfers: WipTransfer[] = dbTransfers.map((row: any): WipTransfer => {
    try {
      return mapTransferDtoToPlanningTransfer(mapRelationalTransferToDto(row));
    } catch {
      return {
        id: row.id,
        transferNumber: row.transferNumber || row.id,
        moId: row.manufacturingOrderId,
        moNumber: row.manufacturingOrder?.moNumber || row.manufacturingOrderId,
        partId: row.partId,
        partCode: row.part?.partNumber || row.partId,
        partName: row.part?.name || row.partId,
        fromOperationId: row.fromStageOperationId || '',
        fromStepNumber: Number(row.fromStepNumber || 0),
        fromStepName: row.fromStepName || '',
        fromLocation: row.fromLocationCode || row.fromLocation?.code || row.fromWarehouse?.code || row.fromWarehouseId || '',
        toOperationId: row.toStageOperationId || '',
        toStepNumber: Number(row.toStepNumber || 0),
        toStepName: row.toStepName || '',
        toLocation: row.toLocationCode || row.toLocation?.code || row.toWarehouse?.code || row.toWarehouseId || '',
        quantity: Number(row.quantity || 0),
        status: row.status,
        dispatchedAt: row.dispatchedAt ? new Date(row.dispatchedAt).toISOString() : '',
        receivedAt: row.receivedAt ? new Date(row.receivedAt).toISOString() : undefined,
        dispatchedBy: row.dispatchedByName || '',
        receivedBy: row.receivedByName || undefined,
        notes: row.notes || undefined,
      };
    }
  });

  const customerOrders: CustomerOrder[] = dbCustomerOrders.map(mapDbCustomerOrderToPlanningOrder);

  // Build reversal index across direct PG FG transactions so reversed transactions are marked accurately.
  const reversedTrxIds = new Set<string>();
  for (const trx of dbProductionFgTxs) {
    if (trx.isReversal && trx.reversalOfTrxId) {
      reversedTrxIds.add(String(trx.reversalOfTrxId));
    }
  }

  // Index reversal dispositions by target document ID from inventoryDocs
  const docDispositionByTargetId = new Map<string, ReversalPhysicalDisposition>();
  for (const doc of inventoryDocs) {
    if (doc.reversalOfDocumentId && doc.reversalDisposition) {
      docDispositionByTargetId.set(doc.reversalOfDocumentId, doc.reversalDisposition);
    }
  }

  const productionFgReceipts: MrpProductionFgReceiptRecord[] = [];
  for (const trx of dbProductionFgTxs) {
    if (trx.isReversal) continue;
    if (trx.transactionType !== 'INBOUND') continue;
    const qty = Number(trx.quantity || 0);
    if (qty <= 0) continue;
    const isReversed = reversedTrxIds.has(String(trx.id));
    productionFgReceipts.push({
      sourceId: String(trx.id),
      sourceType: trx.documentId ? 'INVENTORY_DOCUMENT' : 'PRODUCTION_TRANSACTION',
      documentId: trx.documentId || undefined,
      transactionId: String(trx.id),
      manufacturingOrderId: trx.manufacturingOrderId || undefined,
      moNumber: trx.manufacturingOrder?.moNumber || undefined,
      partId: trx.partId,
      partCode: trx.part?.partNumber || trx.partId,
      warehouseId: trx.warehouse?.code || trx.warehouseId || 'WH-FINISHED',
      quantity: qty,
      qualityStatus: (trx.qualityStatus || 'AVAILABLE') as MrpProductionFgReceiptRecord['qualityStatus'],
      isReversed,
      reversalDisposition:
        trx.documentId ? docDispositionByTargetId.get(trx.documentId) : undefined,
    });
  }

  const stockBalances: DetailedStockBalance[] = Array.isArray(balanceResult?.balances)
    ? balanceResult.balances
    : [];

  let reconciledPrMap = new Map<string, ReconciledPrLineResult>();
  if (dbPurchaseRequisitionLines.length > 0) {
    const hasAnyPrLinks = dbPurchaseRequisitionLines.some(
      (line: any) => Array.isArray(line.receiptLinks) && line.receiptLinks.length > 0
    );
    if (hasAnyPrLinks) {
      const prPartIds = new Set<string>();
      const prCoilIds = new Set<string>();
      const prLotIds = new Set<string>();
      for (const line of dbPurchaseRequisitionLines) {
        if (line.partId) prPartIds.add(String(line.partId));
        for (const rl of line.receiptLinks || []) {
          if (rl.inventoryDocumentLine?.partId) prPartIds.add(String(rl.inventoryDocumentLine.partId));
          if (rl.inventoryDocumentLine?.physicalCoilId) prCoilIds.add(String(rl.inventoryDocumentLine.physicalCoilId));
          if (rl.inventoryDocumentLine?.materialLotId) prLotIds.add(String(rl.inventoryDocumentLine.materialLotId));
        }
      }
      const prTrackingCtx = await loadPrTrackingContextInTx(tx, {
        partIds: [...prPartIds],
        physicalCoilIds: [...prCoilIds],
        materialLotIds: [...prLotIds],
      });
      reconciledPrMap = reconcilePrLinesWithTrackingContext(dbPurchaseRequisitionLines, prTrackingCtx);
    } else {
      reconciledPrMap = reconcilePrLinesWithTrackingContext(dbPurchaseRequisitionLines, null);
    }
  }

  const purchaseRequisitionLines: MrpPurchaseRequisitionLineSnapshot[] =
    dbPurchaseRequisitionLines.map((row: any) =>
      mapDbPrLineToSnapshot(row, reconciledPrMap.get(String(row.id)))
    );

  let routings: Routing[] = context.fallbackRoutings || [];
  let boms: AdvancedBomDefinition[] | undefined = context.fallbackBoms;

  const [dbRoutes, dbBoms] = await Promise.all([
    tableCaps.hasPartRoutes && typeof tx.partRoute?.findMany === 'function'
      ? tx.partRoute.findMany({
          include: {
            part: true,
            operations: {
              include: {
                operation: true,
                machine: true,
                die: true,
              },
              orderBy: { stepNumber: 'asc' },
            },
          },
        })
      : Promise.resolve(null),
    tableCaps.hasBoms && typeof tx.bom?.findMany === 'function'
      ? tx.bom.findMany({
          include: {
            assemblyPart: true,
            items: {
              include: {
                componentPart: true,
              },
              orderBy: [{ level: 'asc' }, { createdAt: 'asc' }],
            },
          },
        })
      : Promise.resolve(null),
  ]);

  if (Array.isArray(dbRoutes) && dbRoutes.length > 0) {
    routings = dbRoutes.map(mapDbPartRouteToRouting);
  }
  if (Array.isArray(dbBoms) && dbBoms.length > 0) {
    boms = dbBoms.map(mapDbBomToAdvancedBom);
  }

  return {
    parts,
    routings,
    coils: context.fallbackCoils || [],
    physicalCoils,
    contracts,
    inventoryDocs,
    reservations,
    coilIssueRecords: [],
    stockBalances,
    customerOrders,
    manufacturingOrders,
    wipTransfers,
    boms,
    // In PostgreSQL mode, StockBalance rows already carry authoritative qualityStatus per warehouse/lot/coil.
    qcHolds: {},
    productionFgReceipts,
    purchaseRequisitionLines,
    mpsPlanLines: (dbMpsPlanLines || [])
      .map((line: any) => {
        const plannedQty = Number(line.plannedQty ?? 0);
        const producedFromMos = Array.isArray(line.manufacturingOrders)
          ? line.manufacturingOrders.reduce((s: number, m: any) => s + Number(m.completedQty ?? 0), 0)
          : 0;
        const producedQty = Math.max(Number(line.producedQty ?? 0), producedFromMos);
        const remainingQuantity = Math.max(0, plannedQty - producedQty);
        const rawDue = line.plannedEndDate ?? line.plan?.endDate ?? null;
        const dueDate =
          rawDue instanceof Date && !Number.isNaN(rawDue.getTime())
            ? rawDue.toISOString().slice(0, 10)
            : typeof rawDue === 'string'
              ? rawDue.slice(0, 10)
              : '';
        return {
          id: String(line.id),
          planId: String(line.planId),
          planNumber: String(line.plan?.planNumber || line.planId),
          planTitle: String(line.plan?.title || 'برنامه تولید MPS'),
          partId: String(line.partId),
          partCode: String(line.part?.partNumber || line.partId),
          partName: String(line.part?.name || line.part?.partNumber || line.partId),
          remainingQuantity,
          dueDate,
        };
      })
      .filter((l: any) => l.remainingQuantity > 0),
    dataSource: 'POSTGRESQL',
  };
}

/**
 * Loads a transactionally consistent MRP runtime snapshot from PostgreSQL.
 * Executes all snapshot queries inside a single Prisma interactive transaction
 * with explicit `RepeatableRead` isolation so PostgreSQL MVCC guarantees one
 * consistent point-in-time snapshot across stock balances, documents,
 * reservations, MOs, WIP transfers, customer orders, and direct FG transactions.
 * Errors propagate directly — never silently falling back to stale in-memory state.
 */
export async function loadMrpRuntimeSnapshotFromDb(
  prisma: any,
  context: LoadMrpSnapshotContext
): Promise<MrpRuntimeStoresSnapshot> {
  const tableCaps = await detectOptionalMrpTables(prisma);
  if (typeof prisma?.$transaction === 'function') {
    return prisma.$transaction(
      async (tx: any) => loadSnapshotUsingClient(tx, context, tableCaps),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 15000,
        timeout: 45000,
      }
    );
  }
  return loadSnapshotUsingClient(prisma, context, tableCaps);
}
