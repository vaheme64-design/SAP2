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

async function loadSnapshotUsingClient(
  tx: any,
  context: LoadMrpSnapshotContext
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

  return {
    parts,
    routings: context.fallbackRoutings || [],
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
    boms: context.fallbackBoms,
    // In PostgreSQL mode, StockBalance rows already carry authoritative qualityStatus per warehouse/lot/coil.
    qcHolds: {},
    productionFgReceipts,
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
  if (typeof prisma?.$transaction === 'function') {
    return prisma.$transaction(
      async (tx: any) => loadSnapshotUsingClient(tx, context),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      }
    );
  }
  return loadSnapshotUsingClient(prisma, context);
}
